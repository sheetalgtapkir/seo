import path from "node:path";
import type { Browser, Page, Response } from "playwright-core";
import { safeFetch, type SafeResponse } from "../security/safeFetch";
import { BlockedTargetError } from "../security/url";
import { captureIssue, gotoAndSettle, guardedContext, NavigationError, run, type GuardLog, type Rect } from "./browser";
import * as S from "./pageScripts";
import { trunc } from "./common";
import { find404s, internalLinkTargets, linkPlace, type BrokenLink } from "./links";
import type { Progress, Screenshot, Severity } from "./types";

// ------------------------------------------------------------------ types
export interface DomData {
  url: string; title: string; lang: string;
  headings: { level: number; text: string; visible: boolean; sel: string }[];
  images: {
    src: string; rawSrc: string; hasAlt: boolean; alt: string | null; role: string; ariaHidden: boolean; w: number; h: number;
    nw: number; nh: number; complete: boolean; visible: boolean; loading: string; widthAttr: boolean; heightAttr: boolean;
    aboveFold: boolean; inLink: boolean; linkText: string; sel: string; section: string;
  }[];
  links: { href: string; raw: string; text: string; rel: string; target: string; visible: boolean; section: string; sel: string }[];
  forms: {
    action: string; method: string; visible: boolean; section: string; sel: string; submitTexts: string[];
    fields: { tag: string; type: string; name: string; label: string; ariaLabel: string; placeholder: string; required: boolean; visible: boolean; w: number; h: number; sel: string }[];
  }[];
  textBlocks: { text: string; section: string; tag: string; landmark: "chrome" | "main" }[];
  extraText: { kind: string; text: string; section: string }[];
  buttons: { text: string; sel: string; tag: string; href: string; rawHref: string; bg: string; color: string; radius: string; fontSize: string; weight: string; border: string; aboveFold: boolean; section: string; w: number; h: number; inNav: boolean }[];
  fontFamilies: Record<string, number>;
  paragraphFontSizes: Record<string, number>;
  pseudoHeadings: { text: string; sel: string; fontSize: number; section: string }[];
  dupIds: string[];
  gaps: { from: number; to: number; px: number }[];
  docHeight: number;
  landmarks: Record<string, number>;
  bodyText: string;
}

export interface NetEntry {
  url: string; type: string; status: number; size: number; headers: Record<string, string>; failed?: string; isMain?: boolean;
}

export interface LayoutIssue {
  type: string; desc: string; severity: Severity; element: string; section: string; screenshot?: string;
}

export interface ViewportResult {
  name: string; label: string; w: number; h: number; rendered: boolean; error?: string;
  /** The server sent the page in the browser (false: unreachable / no response). Set when rendering was attempted. */
  responded?: boolean;
  issues: LayoutIssue[];
  passed: string[]; // check types run with no issue
  nav?: { applicable: boolean; domLinks?: number; visLinks?: number; toggles?: number };
  keyVisible?: Record<string, boolean>;
  docHeight?: number;
  /** Page load time at this screen size (see pageLoadMs); null when the browser never reported the page as loaded. */
  loadMs?: number | null;
  /** Submit buttons of the visible forms and their offset from the form's centre (UI/UX: form button alignment). */
  formButtons?: { forms: number; items: FormButton[]; seen?: FormScan };
  /** Galleries / image grids and the displayed size of each image (UI/UX: image size consistency; desktop only). */
  imageGroups?: ImageGroup[];
  /** What the image size consistency check inspected on desktop (evidence only). */
  imageScan?: ImageScan;
}

/** Forms inspected for form button alignment and why each one was not measured (evidence only). */
export interface FormScan {
  total: number; hidden: number; nav: number; noFields: number; narrow: number; noButton: number; inline: number; repeated: number;
}

/** Images inspected for image size consistency and why images were left out (evidence only). */
export interface ImageScan {
  total: number; noSrc: number; chrome: number; hidden: number; small: number; eligible: number; grouped: number;
}

export interface FormButton {
  form: string; button: string; sel: string; section: string; off: number; aligned: boolean;
  btnCenter: number; formCenter: number; bw: number; fw: number; rect: Rect; frect: Rect; screenshot?: string;
}

export interface ImageGroup {
  section: string; container: string; mw: number; mh: number; total: number;
  items: { src: string; w: number; h: number; odd: boolean; rect: Rect }[];
  screenshot?: string;
}


export interface Raw {
  submittedUrl: string;
  jobDir: string;
  fetch?: SafeResponse;
  fetchError?: string;
  blocked?: string;
  html?: string;
  dom?: DomData;
  domError?: string;
  challenge?: string;
  /**
   * The page document exactly as the browser received it from the server (desktop visit): used in place of the HTTP
   * request when that request failed or was refused (e.g. a firewall that blocks non-browser clients) but the browser
   * got the page.
   */
  browserDoc?: { url: string; status: number; headers: Record<string, string>; html?: string; redirects: SafeResponse["redirects"]; ms: number };
  net: NetEntry[];
  consoleErrors: string[];
  consoleWarnings: string[];
  pageErrors: string[];
  viewports: ViewportResult[];
  guard: GuardLog;
  screenshots: Screenshot[];
  /** Internal links whose destination was confirmed to answer HTTP 404 (desktop visit; absent when not checked). */
  brokenLinks?: BrokenLink[];
}

export const VIEWPORTS = [
  { name: "mobile-320", label: "Mobile 320 × 568", w: 320, h: 568, mobile: true },
  { name: "mobile-375", label: "Mobile 375 × 812", w: 375, h: 812, mobile: true },
  { name: "mobile-390", label: "Mobile 390 × 844", w: 390, h: 844, mobile: true },
  { name: "tablet-768", label: "Tablet 768 × 1024", w: 768, h: 1024, mobile: true },
  { name: "desktop-1366", label: "Desktop 1366 × 768", w: 1366, h: 768, mobile: false },
];

// ------------------------------------------------------------------ step: HTTP fetch
export async function collectHttp(raw: Raw, progress: Progress) {
  progress("Fetching the page over HTTP (status code, redirects, headers)…");
  try {
    const r = await safeFetch(raw.submittedUrl, { method: "GET" });
    raw.fetch = r;
    const ct = r.headers["content-type"] || "";
    if (/html|xml/i.test(ct) || !ct) raw.html = r.body.toString("utf8");
  } catch (e) {
    if (e instanceof BlockedTargetError) raw.blocked = e.message;
    raw.fetchError = (e as Error).message;
  }
}

// ------------------------------------------------------------------ helpers
function shotName(raw: Raw, vp: string) {
  const n = raw.screenshots.length + 1;
  return `issue-${String(n).padStart(2, "0")}-${vp}.png`;
}

async function shoot(raw: Raw, page: Page, vpName: string, vpLabel: string, caption: string, rects: Rect[], mode: "viewport" | "fullpage" = "viewport", scrollY?: number) {
  const file = shotName(raw, vpName);
  const ok = await captureIssue(page, rects, path.join(raw.jobDir, file), mode, scrollY);
  if (!ok) return undefined;
  raw.screenshots.push({ file, caption: trunc(caption, 220), viewport: vpLabel });
  return file;
}

/**
 * Page load time: from the start of the navigation until the browser's load event (the page and all its images, styles
 * and scripts have loaded), read from the browser's Navigation Timing entry. Each screen size is a fresh browser session
 * with an empty cache, on the test server's own connection (no network throttling). null when the load event never fired.
 */
async function pageLoadMs(page: Page): Promise<number | null> {
  await page.waitForLoadState("load", { timeout: 30_000 }).catch(() => {});
  const ms = (await page.evaluate("(() => { const n = performance.getEntriesByType('navigation')[0]; return n && n.loadEventEnd > 0 ? Math.round(n.loadEventEnd) : null; })()").catch(() => null)) as number | null;
  return typeof ms === "number" && ms > 0 ? ms : null;
}

async function prepare(page: Page) {
  await run(page, S.AUTOSCROLL).catch(() => {});
  await page.waitForTimeout(1200);
  await page.evaluate("window.scrollTo(0,0)").catch(() => {});
  await page.waitForTimeout(400);
}

// ------------------------------------------------------------------ layout checks (any viewport)
type AnyR = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

export async function layoutChecks(raw: Raw, page: Page, vp: { name: string; label: string; w: number; h: number; mobile: boolean }): Promise<{ issues: LayoutIssue[]; passed: string[]; nav?: AnyR; formButtons: ViewportResult["formButtons"]; imageGroups?: ImageGroup[]; imageScan?: ImageScan }> {
  const issues: LayoutIssue[] = [];
  const passed: string[] = [];
  const add = async (type: string, desc: string, severity: Severity, element: string, section: string, rects: Rect[], mode: "viewport" | "fullpage" = "viewport", scrollY?: number) => {
    const file = await shoot(raw, page, vp.name, vp.label, `${vp.label}: ${desc}`, rects, mode, scrollY);
    issues.push({ type, desc, severity, element, section, screenshot: file });
  };
  const ran = (type: string, before: number) => { if (issues.length === before) passed.push(type); };

  // UI/UX requirements: form buttons centred (every viewport); images of one gallery the same size (desktop)
  const formButtons = (await run(page, S.FORM_BUTTONS)) as NonNullable<ViewportResult["formButtons"]>;
  for (const b of formButtons.items.filter((x) => !x.aligned).slice(0, 3)) {
    b.screenshot = await shoot(raw, page, vp.name, vp.label, `${vp.label}: ${b.button} of ${b.form} is ${Math.abs(b.off)}px ${b.off < 0 ? "left" : "right"} of the form's centre.`, [b.rect, b.frect]);
  }
  let imageGroups: ImageGroup[] | undefined;
  let imageScan: ImageScan | undefined;
  if (!vp.mobile) {
    ({ groups: imageGroups, seen: imageScan } = (await run(page, S.IMAGE_GROUPS)) as { groups: ImageGroup[]; seen: ImageScan });
    for (const g of imageGroups.filter((x) => x.items.some((i) => i.odd)).slice(0, 3)) {
      g.screenshot = await shoot(raw, page, vp.name, vp.label, `${vp.label}: images of one gallery (${g.section}) have different displayed sizes.`, g.items.filter((i) => i.odd).slice(0, 5).map((i) => i.rect));
    }
  }

  let n = issues.length;
  const hs = (await run(page, S.HSCROLL)) as AnyR;
  if (hs.scrollable) {
    const cul = (hs.culprits || []) as AnyR[];
    const els = cul.map((c) => `${c.desc} (+${c.over}px)`).join("; ") || "not identified";
    await add("Horizontal overflow", `Page scrolls horizontally: content is ${hs.sw}px wide in a ${hs.vw}px viewport (${hs.sw - hs.vw}px overflow). Elements extending past the right edge: ${els}.`,
      "High", cul[0]?.sel || "page", cul[0]?.section || "Page", cul.slice(0, 3).map((c) => c.rect), "fullpage");
    const imgs = cul.filter((c) => c.tag === "img");
    if (imgs.length) issues.push({ type: "Images beyond viewport", desc: `Image(s) extend beyond the viewport: ${imgs.map((c) => c.desc).join("; ")}`, severity: "High", element: imgs[0].sel, section: imgs[0].section, screenshot: issues[issues.length - 1].screenshot });
  }
  ran("Horizontal overflow", n);

  n = issues.length;
  if (!hs.scrollable) {
    for (const c of (await run(page, S.CUTOFF)) as AnyR[]) {
      await add(c.tag === "img" ? "Images beyond viewport" : "Content cut off at screen edge",
        `${c.desc} extends ${c.px}px beyond the ${c.side} edge of the screen and is cut off (not reachable by scrolling).`,
        c.interactive ? "High" : "Medium", c.sel, c.section, [c.rect]);
    }
  }
  ran("Content cut off at screen edge", n);

  n = issues.length;
  for (const o of (await run(page, S.TEXT_OVERLAP)) as AnyR[]) {
    await add("Overlapping text", `Text of ${o.descA} overlaps text of ${o.descB}.`, "High", o.sel, o.section, o.rects);
  }
  ran("Overlapping text", n);

  const im = (await run(page, S.IMAGE_RENDER)) as AnyR;
  n = issues.length;
  for (const b of im.broken) await add("Broken image", `Image fails to load/render: ${trunc(b.src, 150)}`, "Medium", b.sel, b.section, [b.rect]);
  ran("Broken image", n);
  n = issues.length;
  for (const o of im.overflow) await add("Image overflows container", `${o.desc} overflows its container by ${o.px}px.`, "Medium", o.sel, o.section, [o.rect, o.prect]);
  ran("Image overflows container", n);

  n = issues.length;
  for (const c of (await run(page, S.TEXT_CLIP)) as AnyR[]) {
    const dims = [c.ox > 3 ? `${c.ox}px horizontally` : "", c.oy > 3 ? `${c.oy}px vertically` : ""].filter(Boolean).join(", ");
    await add("Text clipping", `Text inside ${c.desc} is clipped by its container (${dims} hidden).`, "Medium", c.sel, c.section, [c.rect]);
  }
  ran("Text clipping", n);

  n = issues.length;
  for (const f of (await run(page, S.FORM_WIDTH)) as AnyR[]) {
    await add("Form exceeds viewport", `${f.desc} (${f.w}px wide) extends beyond the ${vp.w}px viewport.`, "Medium", f.sel, f.section, [f.rect]);
  }
  ran("Form exceeds viewport", n);

  let nav: AnyR | undefined;
  if (vp.mobile) {
    n = issues.length;
    const st = (await run(page, S.SMALL_TEXT)) as AnyR;
    if (st.total) {
      const ex = (st.examples as AnyR[]).slice(0, 3).map((e) => `${e.desc} (${Math.round(e.fs)}px)`).join("; ");
      await add("Text readability", `${st.total} text element(s) use a font size below 12px. Examples: ${ex}.`, "Low", st.examples[0].sel, st.examples[0].section, (st.examples as AnyR[]).slice(0, 3).map((e) => e.rect));
    }
    ran("Text readability", n);
    n = issues.length;
    nav = (await run(page, S.NAV_CHECK)) as AnyR;
    if (nav.applicable && nav.visLinks < 2 && nav.toggles === 0) {
      await add("Responsive navigation", "Navigation links are hidden at this viewport and no menu (hamburger) button is visible in the header area.", "High", "nav", "Header", [], "viewport", 0);
    }
    if (nav.applicable) ran("Responsive navigation", n);
  } else {
    nav = (await run(page, S.NAV_CHECK)) as AnyR;
  }

  // elements covered by fixed/sticky bars at page top/bottom, or overlapped by other elements
  n = issues.length;
  const H = (await page.evaluate("document.documentElement.scrollHeight")) as number;
  const maxY = Math.max(0, H - vp.h);
  const step = Math.max(Math.round(vp.h * 0.75), Math.ceil(maxY / 30) + 1);
  const ys: number[] = [];
  for (let y = 0; y < maxY; y += step) ys.push(y);
  ys.push(maxY);
  const seen = new Set<string>();
  const fixed = new Map<string, AnyR>();
  const overlaps: AnyR[] = [];
  for (const y of ys) {
    await page.evaluate(`window.scrollTo(0, ${y})`);
    await page.waitForTimeout(120);
    const ay = (await page.evaluate("window.scrollY")) as number;
    const res = (await run(page, S.COVER_CHECK, { isTop: ay <= 1, isBottom: ay >= maxY - 1 })) as AnyR[];
    for (const r of res) {
      if (seen.has(r.key)) continue;
      seen.add(r.key);
      if (r.type === "fixed") {
        const pos = ay <= 1 ? "top" : "bottom";
        const k = `${r.coverKey}|${pos}`;
        if (!fixed.has(k)) fixed.set(k, { cover: r.cover, crect: r.crect, items: [], y: ay, pos });
        fixed.get(k)!.items.push(r);
      } else overlaps.push({ ...r, y: ay });
    }
  }
  for (const g of fixed.values()) {
    const inter = (g.items as AnyR[]).some((i) => i.kind === "interactive");
    await add("Fixed element covering content",
      `Fixed/sticky element ${g.cover} covers ${g.items.length} element(s) at the ${g.pos} of the page where they cannot be scrolled clear. Covered: ${(g.items as AnyR[]).slice(0, 3).map((i) => i.desc).join("; ")}.`,
      inter ? "High" : "Medium", g.cover, g.items[0].section, [g.crect, ...(g.items as AnyR[]).slice(0, 3).map((i) => i.rect)], "viewport", g.y);
  }
  ran("Fixed element covering content", n);
  n = issues.length;
  for (const o of overlaps.slice(0, 6)) {
    await add("Overlapping elements", `Clickable element ${o.desc} is covered by ${o.cover}; clicks land on the covering element.`, "High", o.sel, o.section, [o.rect, o.crect], "viewport", o.y);
  }
  ran("Overlapping elements", n);
  await page.evaluate("window.scrollTo(0,0)").catch(() => {});
  return { issues, passed, nav, formButtons, imageGroups, imageScan };
}

/** Records the main document response the browser received (status, headers, original HTML, redirect hops). Never throws. */
async function keepBrowserDoc(raw: Raw, resp: Response, ms: number) {
  try {
    const hops: SafeResponse["redirects"] = [];
    for (let req = resp.request().redirectedFrom(); req; req = req.redirectedFrom()) {
      const r = await req.response().catch(() => null);
      hops.unshift({ url: req.url(), status: r?.status() ?? 0, location: (await r?.headerValue("location").catch(() => null)) || "" });
    }
    const headers = await resp.allHeaders().catch(() => ({} as Record<string, string>));
    const ct = headers["content-type"] || "";
    const html = !ct || /html|xml/i.test(ct) ? await resp.text().catch(() => undefined) : undefined;
    raw.browserDoc = { url: resp.url(), status: resp.status(), headers, html, redirects: hops, ms };
  } catch {
    /* the fallback is optional */
  }
}

// ------------------------------------------------------------------ step: desktop render + DOM + network
export async function collectDesktop(raw: Raw, browser: Browser, url: string, progress: Progress): Promise<ViewportResult> {
  const vp = VIEWPORTS[4];
  progress("Rendering the page in Chromium at 1366 × 768 (desktop)…");
  const ctx = await guardedContext(browser, { width: vp.w, height: vp.h, mobile: false }, raw.guard);
  const result: ViewportResult = { name: vp.name, label: vp.label, w: vp.w, h: vp.h, rendered: false, issues: [], passed: [] };
  const pageHost = new URL(url).hostname;
  try {
    const page = await ctx.newPage();
    page.setDefaultTimeout(20_000);
    const t0 = Date.now();
    const resp = await gotoAndSettle(page, url);
    if (!resp) throw new Error("No response from the page");
    await keepBrowserDoc(raw, resp, Date.now() - t0);
    const challenge = (await run(page, S.BLOCK_DETECT)) as string;
    if (challenge) raw.challenge = challenge;
    await prepare(page);
    progress("Collecting rendered content: headings, images, links, forms and visible text…");
    raw.dom = (await run(page, S.COLLECT)) as DomData;
    progress("Checking desktop layout for overlaps, clipping, broken images and covered elements…");
    const lc = await layoutChecks(raw, page, vp);
    result.issues = lc.issues;
    result.passed = lc.passed;
    result.nav = lc.nav as ViewportResult["nav"];
    result.formButtons = lc.formButtons;
    result.imageGroups = lc.imageGroups;
    result.imageScan = lc.imageScan;
    result.keyVisible = (await run(page, S.KEY_ELEMENTS)) as Record<string, boolean>;
    result.docHeight = raw.dom?.docHeight;
    result.rendered = true;
    await checkInternalLinks(raw, page, vp, progress);
  } catch (e) {
    result.error = trunc((e as Error).message, 250);
    // a failure after the navigation (e.g. in a page script) still means the page was reachable
    result.responded = e instanceof NavigationError ? e.responded : true;
    if (!raw.dom) raw.domError = result.error;
  } finally {
    await ctx.close().catch(() => {});
  }
  void pageHost;
  return result;
}

/**
 * SEO: every internal link of the page (header, navigation, content, footer…) is requested; a destination that answers
 * HTTP 404 twice is recorded with a screenshot of the link outlined in red. Never throws: links that could not be
 * verified are simply not reported.
 */
async function checkInternalLinks(raw: Raw, page: Page, vp: (typeof VIEWPORTS)[number], progress: Progress) {
  try {
    const targets = internalLinkTargets(raw.dom?.links || [], raw.dom?.url || page.url());
    if (!targets.length) { raw.brokenLinks = []; return; }
    progress(`Checking ${targets.length} internal link(s) for broken pages (HTTP 404)…`);
    const { broken, unverified } = await find404s(targets);
    if (unverified) progress(`${unverified} internal link(s) could not be verified (timeout, network error or time limit) and are not reported.`);
    await page.evaluate("window.scrollTo(0,0)").catch(() => {});
    for (const b of broken) {
      const at = (await run(page, S.LINK_RECT, { url: b.url }).catch(() => null)) as { rect: Rect; text: string; section: string } | null;
      if (!at) continue;
      b.text = at.text || b.text;
      b.section = at.section || b.section;
      const label = `${linkPlace(b.section)} ${b.text ? `"${b.text}"` : "(no link text)"}`;
      b.screenshot = await shoot(raw, page, vp.name, vp.label, `${vp.label}: ${label} (outlined in red) links to ${b.url}, which returns HTTP 404.`, [at.rect]);
      if (b.screenshot) b.viewport = vp.label;
      await page.evaluate("window.scrollTo(0,0)").catch(() => {});
    }
    raw.brokenLinks = broken;
  } catch {
    /* the link check is optional; nothing is reported when it fails */
  }
}

/**
 * Desktop Speed: a separate fresh visit at desktop size after the other screen sizes. The first desktop visit is the
 * browser's first navigation and carries its start-up time, so it is not used for the load time.
 */
export async function measureDesktopLoad(raw: Raw, browser: Browser, url: string, progress: Progress): Promise<number | null> {
  const vp = VIEWPORTS[4];
  progress(`Measuring the page load time at ${vp.label}…`);
  const ctx = await guardedContext(browser, { width: vp.w, height: vp.h, mobile: false }, raw.guard);
  try {
    const page = await ctx.newPage();
    page.setDefaultTimeout(20_000);
    return (await gotoAndSettle(page, url)) ? await pageLoadMs(page) : null;
  } catch {
    return null;
  } finally {
    await ctx.close().catch(() => {});
  }
}

export async function collectViewport(raw: Raw, browser: Browser, url: string, vp: (typeof VIEWPORTS)[number], progress: Progress): Promise<ViewportResult> {
  progress(`Rendering at ${vp.label} and checking responsive layout…`);
  const result: ViewportResult = { name: vp.name, label: vp.label, w: vp.w, h: vp.h, rendered: false, issues: [], passed: [] };
  const ctx = await guardedContext(browser, { width: vp.w, height: vp.h, mobile: vp.mobile }, raw.guard);
  try {
    const page = await ctx.newPage();
    page.setDefaultTimeout(20_000);
    const resp = await gotoAndSettle(page, url);
    if (!resp) throw new Error("No response");
    result.loadMs = await pageLoadMs(page);
    await prepare(page);
    const lc = await layoutChecks(raw, page, vp);
    result.rendered = true;
    result.issues = lc.issues;
    result.passed = lc.passed;
    result.nav = lc.nav as ViewportResult["nav"];
    result.formButtons = lc.formButtons;
    result.keyVisible = (await run(page, S.KEY_ELEMENTS)) as Record<string, boolean>;
    result.docHeight = (await page.evaluate("document.documentElement.scrollHeight")) as number;
  } catch (e) {
    result.error = trunc((e as Error).message, 250);
    result.responded = e instanceof NavigationError ? e.responded : true;
  } finally {
    await ctx.close().catch(() => {});
  }
  return result;
}

