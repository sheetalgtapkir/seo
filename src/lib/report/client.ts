/**
 * Client report: the confirmed issues of an audit, in plain words, for the short Word report (no server-only imports).
 *
 * Rules (the client report shows problems only, never passes):
 *  - only FAIL / WARNING checks with recorded evidence (evidence text, a measured value or a screenshot) are issues;
 *    automated guesses (heuristic, AI or estimate) and checks without evidence are left out;
 *  - informational results are never issues (PHP version detection, NOT TESTED, NOT APPLICABLE);
 *  - repeated detections of the SAME problem on the SAME element are one issue: the same layout defect of one element at
 *    several screen sizes, the same form button at several sizes, the three page-speed results, one issue per gallery;
 *    different elements stay different issues even when their description is the same;
 *  - on a website test, the same issue on several pages (same element, same problem) is one issue listing those pages.
 * Nothing is re-tested and no evidence is invented: every field comes from what the test recorded.
 */
import type { AuditReport, Check } from "../audit/types";
import { oneSentence, SPEED_ROWS } from "./simple";

export type Priority = "High" | "Medium" | "Low";
export type Device = "Mobile" | "Tablet" | "Desktop";
export const PRIORITIES: Priority[] = ["High", "Medium", "Low"];

export interface IssueShot {
  /** Screenshot file name inside `dir`. */
  file: string;
  dir?: string;
  device?: Device;
  page: string;
  caption: string;
}

export interface IssueItem {
  /** What is affected: an image file name, a misspelt word, a screen size… */
  label: string;
  detail?: string;
  page: string;
}

export interface ClientIssue {
  key: string;
  /**
   * error = a confirmed FAIL (main report section); warning = a WARNING with evidence; suggestion = an uncertain finding
   * such as a word that may be a name (both under Additional Observations, never counted as issues).
   */
  kind: "error" | "warning" | "suggestion";
  area: "Page access" | "SEO" | "Headings" | "Images" | "Spelling" | "Page speed" | "Layout" | "Forms";
  title: string;
  /** What is wrong, in one or two short sentences. */
  what: string;
  /** What to do, specific to the evidence. */
  fix: string;
  priority: Priority;
  pages: string[];
  devices: Device[];
  /** Where on the page (section / form), in plain words. */
  where: string[];
  items: IssueItem[];
  /** Number of affected elements / words / images when that is more than one. */
  count?: number;
  /** Optional technical evidence (selectors, measurements), shown small. */
  tech: string[];
  shots: IssueShot[];
}

const DEVICES: Device[] = ["Mobile", "Tablet", "Desktop"];
const PRANK: Record<Priority, number> = { High: 0, Medium: 1, Low: 2 };
const fromSeverity = (s?: string): Priority => (s === "Critical" || s === "High" ? "High" : s === "Medium" ? "Medium" : "Low");
const higher = (a: Priority, b: Priority): Priority => (PRANK[a] <= PRANK[b] ? a : b);
const uniq = <T,>(xs: T[]) => [...new Set(xs)];

/** Device of a check from its name ("… — Tablet 768 × 1024") or its evidence. */
function deviceOf(c: Check): Device | undefined {
  const m = `${c.name}\n${c.evidence || ""}`.match(/\b(Mobile|Tablet|Desktop)\b(?: Speed| \d+ × \d+)/);
  return m ? (m[1] as Device) : undefined;
}

export const isProblem = (c: Check) => c.status === "FAIL" || c.status === "WARNING";
/** Recorded evidence: an evidence text, a measured / found value, or a screenshot. */
const hasEvidence = (c: Check) => !!(c.evidence?.trim() || c.actual?.trim() || c.screenshots?.length);
/** Results of automated guesses are not confirmed issues. */
const CONFIRMED_BASIS = new Set(["source", "browser", "network", "measured"]);
const INTERNAL = (c: Check) => c.name === "Category evaluation";

/** "https://x.com/a/b/photo-1.png?x=1" → "photo-1.png"; never a data URI. */
export function fileName(url: string): string {
  if (/^data:|inline data URI/i.test(url)) return "Embedded image (no file name)";
  try {
    const u = new URL(url);
    const last = decodeURIComponent(u.pathname.split("/").filter(Boolean).pop() || u.host);
    return last.length > 60 ? last.slice(0, 57) + "…" : last;
  } catch {
    return url.length > 60 ? url.slice(0, 57) + "…" : url;
  }
}

/** Section names recorded by the browser checks, in plain words: 'Section "Our Services"' → 'the "Our Services" section'. */
function plainWhere(s: string | undefined): string | undefined {
  if (!s) return undefined;
  const t = s.trim();
  const sec = t.match(/^Section (".*")$/);
  if (sec) return `the ${sec[1]} section`;
  const form = t.match(/^Form \(after heading (".*")\)$/);
  if (form) return `the form below the heading ${form[1]}`;
  if (/^Top of page$/i.test(t)) return "the top of the page";
  return t;
}

/** Lines of a layout check's evidence ("Screen size: …", "Where on the page: …", "Details: … [selector]"). */
function layoutParts(c: Check) {
  const ev = c.evidence || "";
  const where = ev.match(/^Where on the page: (.*)$/m)?.[1];
  const details = ev.match(/^Details: (.*)$/m)?.[1] || "";
  const selector = details.match(/\[([^\]]+)\]\s*$/)?.[1] || "";
  return { where, details: details.replace(/\s*\[[^\]]+\]\s*$/, ""), selector };
}

/** What a layout element is, in plain words, from its selector. */
function thing(selector: string, where?: string): string {
  const tag = selector.split(/[#.\s[]/)[0].toLowerCase();
  if (tag === "a") return "link";
  if (tag === "button" || /role=button/.test(selector)) return "button";
  if (["input", "select", "textarea"].includes(tag)) return /^Form/.test(where || "") ? "form field" : "input box";
  if (tag === "img") return "image";
  if (tag === "iframe" || tag === "video") return "embedded item";
  if (tag === "form") return "form";
  return "content";
}

/** Layout problems in client words (see audit/categories/uiux.ts for the detection). */
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
/** n = the affected element as a noun phrase: 'the "Read Now" link' or 'a link'. */
const LAYOUT: Record<string, { title: string; what: (n: string) => string; fix: (n: string) => string }> = {
  "Horizontal overflow": { title: "Page content extends beyond the screen", what: () => "Part of the page is wider than the screen, so visitors have to scroll sideways.", fix: () => "Reduce the width of the wide element shown in the screenshot so it fits inside the screen." },
  "Content cut off at screen edge": { title: "Content is cut off at the screen edge", what: (n) => `${cap(n)} runs past the edge of the screen and part of it cannot be seen.`, fix: (n) => `Reduce the width or side margin of ${the(n)} so it fits inside the screen.` },
  "Images beyond viewport": { title: "Image is wider than the screen", what: () => "An image is wider than the screen and is partly cut off.", fix: () => "Set the image to scale down to the screen width (maximum width 100%)." },
  "Image overflows container": { title: "Image extends outside its container", what: () => "An image sticks out of the box it is placed in.", fix: () => "Adjust the image dimensions or the container size so the image fits inside it." },
  "Overlapping text": { title: "Text is overlapping", what: () => "Two pieces of text are on top of each other and are hard to read.", fix: () => "Increase the spacing between the overlapping texts so they no longer cover each other." },
  "Overlapping elements": { title: "Two elements are overlapping", what: (n) => `Another element covers ${n}, so visitors cannot click it.`, fix: (n) => `Move or resize the covering element so ${the(n)} is fully visible and clickable.` },
  "Text clipping": { title: "Some text is cut off", what: () => "Part of the text is hidden by its box and cannot be read.", fix: () => "Give the text box more height or width, or let the text wrap onto the next line." },
  "Form exceeds viewport": { title: "Form is wider than the screen", what: () => "A form or form field is wider than the screen.", fix: () => "Reduce the width of the form field so the whole form fits inside the screen." },
  "Text readability": { title: "Text is too small to read", what: () => "Some text is too small to read comfortably on this screen.", fix: () => "Increase the font size of the affected text (at least 16 px on mobile)." },
  "Responsive navigation": { title: "Menu cannot be opened on small screens", what: () => "The menu is hidden and there is no menu button to open it.", fix: () => "Add a visible menu button that opens the hidden menu on small screens." },
  "Fixed element covering content": { title: "A fixed bar covers page content", what: () => "A bar that stays on screen while scrolling covers part of the page.", fix: () => "Reduce the height of the fixed bar or add space so it no longer covers the content." },
  "Broken image": { title: "Image does not load", what: () => "An image on the page does not load and shows as broken.", fix: () => "Correct the image address or upload the missing image file again." },
};

/** SEO checks in client words; checks of one group (e.g. the three canonical checks) are separate issues only when they differ. */
const SEO: Record<string, { key: string; title: string; what: string; fix: string; priority: Priority }> = {
  "Page title exists": { key: "title", title: "Page title is missing", what: "The page has no title, so Google results and browser tabs show no name for it.", fix: "Add a clear page title of about 50–60 characters that describes this page.", priority: "Medium" },
  "Page title is not empty": { key: "title", title: "Page title is empty", what: "The page title is empty, so Google results and browser tabs show no name for it.", fix: "Write a clear page title of about 50–60 characters that describes this page.", priority: "Medium" },
  "Meta description exists": { key: "description", title: "Page description is missing", what: "Google has no summary to show under this page in search results.", fix: "Add a meta description of about 150 characters that summarizes this page.", priority: "Medium" },
  "Meta description is not empty": { key: "description", title: "Page description is empty", what: "The page description is empty, so Google has no summary to show for it.", fix: "Write a meta description of about 150 characters that summarizes this page.", priority: "Medium" },
  "Canonical URL exists": { key: "canonical-missing", title: "Main address (canonical link) is not set", what: "The page does not tell Google which address is its main one.", fix: "Add a canonical link that points to this page's own address.", priority: "Low" },
  "Canonical points to this URL": { key: "canonical-other", title: "Canonical link points to a different page", what: "The page tells Google that a different page is the main version, so this page may not appear in search.", fix: "If this page should appear in Google on its own, point its canonical link to this page's address.", priority: "Medium" },
  "Single canonical URL": { key: "canonical-multi", title: "More than one canonical link", what: "The page gives Google more than one main address.", fix: "Keep only one canonical link on the page.", priority: "Medium" },
  Indexability: { key: "noindex", title: "Page is hidden from Google", what: "The page asks Google not to show it in search results (noindex).", fix: "Remove the noindex setting if this page should appear in Google search.", priority: "High" },
  "Structured data": { key: "structured-broken", title: "Information for Google is broken", what: "The page's structured data contains errors, so Google ignores it.", fix: "Correct the structured data error shown in the evidence so the block is valid.", priority: "Low" },
  "Structured data present": { key: "structured-missing", title: "No structured data for Google", what: "The page has no structured data that helps Google understand what it is about.", fix: "Add structured data (schema.org) describing this page, such as Organization, Product or Article.", priority: "Low" },
};

/** SEO priority from the evidence: a canonical link to another website keeps this page out of Google like noindex. */
function seoPriority(m: (typeof SEO)[string], c: Check): Priority {
  if (m.key === "canonical-other") {
    const host = (u?: string) => { try { return new URL(u || "").host.replace(/^www\./, ""); } catch { return ""; } };
    return host(c.actual) && host(c.expected) && host(c.actual) !== host(c.expected) ? "High" : "Medium";
  }
  return m.priority;
}

/** 'a link' → 'the link' (when referring back to it). */
const the = (n: string) => n.replace(/^a /, "the ");

const techLines = (c: Check) => (c.evidence || "").split("\n").map((l) => l.trim())
  .filter((l) => l && !/^No screenshot was captured|^Screen size:|^Where on the page:/.test(l))
  .map((l) => l.replace(/^Details: /, ""));

function shotsOf(c: Check, page: string, dir: string | undefined, caption: string): IssueShot[] {
  return (c.screenshots || []).map((file) => ({ file, dir, device: deviceOf(c), page, caption }));
}

const base = (o: Partial<ClientIssue> & Pick<ClientIssue, "key" | "kind" | "area" | "title" | "what" | "fix" | "priority">, page: string): ClientIssue =>
  ({ pages: [page], devices: [], where: [], items: [], tech: [], shots: [], ...o });

/** A FAIL among the detections makes a confirmed error; WARNINGs only make an observation. */
const kindOf = (cs: Check[]): ClientIssue["kind"] => (cs.some((c) => c.status === "FAIL") ? "error" : "warning");

/** Pixels a layout element is out of place by, from the recorded measurement ("extends 43px beyond…", "by 12px"). */
const pxOf = (details: string) => Number(details.match(/(\d+)px (?:beyond|horizontally|vertically)|by (\d+)px/)?.slice(1).find(Boolean) ?? NaN);

/**
 * Priority from the impact shown by the evidence (not from the issue name alone):
 *  High   - blocks important functionality or users (a link / button / field that cannot be used, a hidden menu),
 *           prevents indexing, or loading is very slow (over 5 seconds measured);
 *  Medium - affects important content, SEO elements, usability or the user experience;
 *  Low    - a minor visual issue with limited impact (a few pixels, alignment, image sizes in a gallery).
 */
function layoutPriority(type: string, t: string, details: string): Priority {
  const interactive = ["link", "button", "form field", "input box"].includes(t);
  const px = pxOf(details);
  switch (type) {
    case "Overlapping elements": return interactive ? "High" : "Medium"; // clicks land on the covering element
    case "Responsive navigation": return "High"; // visitors cannot open the menu
    case "Content cut off at screen edge": return interactive ? "High" : px < 20 ? "Low" : "Medium";
    case "Image overflows container": return px < 20 ? "Low" : "Medium";
    case "Text clipping": return px < 5 ? "Low" : "Medium";
    case "Form exceeds viewport": return "Medium";
    default: return "Medium"; // overlapping / unreadable / cut-off text, page wider than the screen, broken image, covering bar
  }
}

/**
 * Confirmed issues of one audited page. `page` is the URL shown as affected; `dir` the folder of its screenshots
 * (screenshots are only used when it is given).
 */
export function pageIssues(report: AuditReport, page = report.finalUrl || report.submittedUrl, dir?: string): ClientIssue[] {
  const out = new Map<string, ClientIssue>();
  const add = (i: ClientIssue) => {
    const prev = out.get(i.key);
    out.set(i.key, prev ? combine(prev, i) : i);
  };

  // a page that returned an HTTP error cannot be used by visitors at all (the one measured fact of such a page)
  const http = report.access?.httpStatus;
  if (http && http >= 400) {
    add(base({ key: `http-${http}`, kind: "error", area: "Page access", title: `Page cannot be opened (error ${http})`, what: `The page returned error ${http} instead of its content.`,
      fix: httpFix(http), priority: "High", tech: [`HTTP status ${http} received for ${page}`] }, page));
  }

  for (const cat of report.categories) {
    // informational / retired categories never produce issues (a hidden PHP version is not a problem)
    if (cat.id === "php" || cat.id === "content" || cat.id === "technical") continue;
    const problems = cat.checks.filter((c) => isProblem(c) && !INTERNAL(c) && CONFIRMED_BASIS.has(c.basis) && hasEvidence(c));

    if (cat.id === "performance") {
      const speed = problems.filter((c) => SPEED_ROWS.includes(c.name));
      if (!speed.length) continue;
      const worst = speed.reduce((m, c) => Math.max(m, Number(c.actual?.match(/[\d.]+/)?.[0] || c.finding.match(/^([\d.]+)/)?.[1] || 0)), 0);
      add(base({
        key: "speed", kind: kindOf(speed), area: "Page speed", title: "Page loads slowly",
        what: `The page took up to ${worst.toFixed(1)} seconds to fully load. Visitors often leave pages that take more than 3 seconds.`,
        fix: "Optimize large images (compress and resize them) and reduce unnecessary scripts and plugins, then test the speed again.",
        // measured: over 5 s significantly affects loading
        priority: worst > 5 ? "High" : "Medium",
        devices: uniq(speed.map(deviceOf).filter((d): d is Device => !!d)),
        // the measured times of all screen sizes together are the evidence
        items: speed.map((c) => ({ label: c.name.replace(" Speed", ""), detail: `${c.actual || c.finding.split(" — ")[0]} to fully load (measured)`, page })),
      }, page));
      continue;
    }

    if (cat.id === "h1") {
      for (const c of problems) {
        const empty = /all are empty/.test(c.evidence || "");
        const multiple = /H1 tags found on the page/.test(c.finding);
        if (multiple) {
          add(base({ key: "h1", kind: kindOf([c]), area: "Headings", title: c.finding.replace(/\.$/, ""),
            what: c.finding, fix: c.recommendation || "", priority: "Medium", tech: techLines(c) }, page));
          continue;
        }
        add(base({ key: "h1", kind: kindOf([c]), area: "Headings", title: empty ? "Main heading (H1) is empty" : "Main heading (H1) is missing",
          what: "The page has no main heading. A main heading tells visitors and Google what the page is about.",
          fix: "Add one main heading (H1) at the top of the content that describes the page.", priority: "Medium", tech: techLines(c) }, page));
      }
      continue;
    }

    if (cat.id === "images") {
      const c = problems[0];
      if (!c) continue;
      const rows = report.imageRows.filter((r) => r.alt === "(missing)");
      const urls = rows.length ? rows.map((r) => r.url) : (c.evidence || "").split("\n").map((l) => l.trim()).filter(Boolean);
      if (!urls.length) continue;
      const items = urls.map((u, i) => {
        const times = rows[i]?.issue.match(/appears (\d+) times/)?.[1];
        return { label: fileName(u), detail: /^data:|inline data URI/i.test(u) ? "Image built into the page code" : `${u}${times ? ` (used ${times} times)` : ""}`, page };
      });
      // images marked as decorative by the page (role="presentation" / aria-hidden) have limited impact
      const decorativeOnly = rows.length > 0 && rows.every((r) => r.suggested === 'alt=""');
      add(base({ key: "alt", kind: kindOf([c]), area: "Images", title: urls.length === 1 ? "An image is missing a description" : "Images are missing a description",
        what: `${urls.length} image${urls.length === 1 ? " has" : "s have"} no description (alt text), so screen readers and Google cannot tell what ${urls.length === 1 ? "it shows" : "they show"}.`,
        fix: "Add a short description (alt text) to each image listed. Purely decorative images can use an empty description.",
        priority: decorativeOnly ? "Low" : "Medium", items, count: urls.length }, page));
      continue;
    }

    if (cat.id === "spelling") {
      const itemsOf = (list: typeof report.spellingRows) => {
        const words = new Map<string, typeof report.spellingRows>();
        for (const r of list) words.set(r.incorrect.toLowerCase(), [...(words.get(r.incorrect.toLowerCase()) || []), r]);
        return [...words.values()].map((rs) => ({
          label: rs[0].correct && rs[0].correct !== "—" ? `"${rs[0].incorrect}" → "${rs[0].correct}"` : `"${rs[0].incorrect}"`,
          detail: uniq(rs.map((r) => r.location.replace(/^Section (".*?")/, "the $1 section"))).slice(0, 2).join("; "),
          page,
        }));
      };
      // definite misspellings only; uncertain words (e.g. names) are suggestions, listed separately and never counted
      const definite = report.spellingRows.filter((r) => r.kind !== "suggestion");
      if (problems.length && definite.length) {
        const items = itemsOf(definite);
        // a mistake in a heading, title, menu or button is prominent; one in body text or an alt text is minor
        const prominent = definite.some((r) => /heading|title|menu|navigation|button/i.test(r.location.replace(/^Section ".*?"/, "")));
        add(base({ key: "spelling", kind: kindOf(problems), area: "Spelling", title: items.length === 1 ? "Spelling mistake" : "Spelling mistakes",
          what: `${items.length} word${items.length === 1 ? " is" : "s are"} spelt incorrectly on the page.`,
          fix: "Change each word listed above to the suggested spelling.", priority: prominent ? "Medium" : "Low", items, count: items.length }, page));
      }
      const uncertain = report.spellingRows.filter((r) => r.kind === "suggestion");
      if (uncertain.length) {
        const items = itemsOf(uncertain);
        add(base({ key: "spelling-suggestion", kind: "suggestion", area: "Spelling", title: items.length === 1 ? "Word to check" : "Words to check",
          what: `${items.length} word${items.length === 1 ? " is" : "s are"} not in the dictionary. They may be names or brands, so they are not counted as mistakes.`,
          fix: "Check each word; no change is needed if it is a name or brand.", priority: "Low", items, count: items.length }, page));
      }
      continue;
    }

    if (cat.id === "seo") {
      for (const c of problems) {
        const m = SEO[c.name];
        if (!m) { add(generic(c, page, dir, "SEO")); continue; }
        add(base({ key: `seo-${m.key}`, kind: kindOf([c]), area: "SEO", title: m.title, what: m.what, fix: m.fix, priority: seoPriority(m, c), tech: [[...techLines(c), ...(c.actual && c.expected ? [`Found: ${c.actual} · Expected: ${c.expected}`] : [])].join(" ").replace(/:\s*$/, "")].filter(Boolean) }, page));
      }
      continue;
    }

    for (const c of problems) {
      // UI/UX requirement: form buttons centred under the form
      if (/^Form button alignment/.test(c.name)) {
        for (const line of (c.evidence || "").split("\n").filter((l) => l.includes(" · "))) {
          const parts = line.split(" · ");
          const form = parts[1] || "";
          const rest = parts.slice(2).join(" · ");
          const button = rest.match(/: (.*?) is \d+px/)?.[1] || "";
          const text = button.match(/"([^"]+)"/)?.[1] || "Submit";
          const where = plainWhere(form.match(/\((Form .*)\)$/)?.[1]) || "a form";
          const dev = deviceOf({ ...c, evidence: rest });
          const shot = (c.screenshots || []).find((f) => dev && f.includes(dev.toLowerCase())) || c.screenshots?.[0];
          add(base({ key: `button|${form}|${button}`, kind: kindOf([c]), area: "Forms", title: `"${text}" button is not centered`,
            what: `The "${text}" button is not centered under the form fields.`,
            fix: `Center the "${text}" button under the form fields.`, priority: "Low",
            devices: dev ? [dev] : [], where: [where], tech: [rest.replace(/^[^:]*: /, `${dev || ""}: `)],
            shots: shot ? [{ file: shot, dir, device: dev, page, caption: `The "${text}" button (outlined in red) is off-center in ${where}.` }] : [] }, page));
        }
        continue;
      }
      // UI/UX requirement: images of one gallery the same size
      if (c.name === "Image size consistency") {
        const lines = (c.evidence || "").split("\n").map((l) => l.trim()).filter(Boolean);
        let g: ClientIssue | undefined;
        for (const l of lines) {
          const head = l.match(/^\S+ · (.*?) \((.*)\): (\d+) images, most are (\d+×\d+)px/);
          if (head) {
            if (g) add(g);
            const where = plainWhere(head[1]) || "a gallery";
            g = base({ key: `gallery|${head[1]}|${head[2]}`, kind: kindOf([c]), area: "Layout", title: "Images in a gallery have different sizes",
              what: `In ${where}, some images are shown at a different size from the others (most are ${head[4]} px).`,
              fix: `Resize or crop the listed image(s) so they display at ${head[4]} px like the rest of the gallery.`,
              priority: "Low", devices: ["Desktop"], where: [where], tech: [`${head[2]}: ${head[3]} images, most ${head[4]} px`],
              shots: (c.screenshots || []).slice(0, 1).map((file) => ({ file, dir, device: "Desktop" as Device, page, caption: `The odd-sized image(s) in ${where} are outlined in red.` })) }, page);
            continue;
          }
          const img = l.match(/^(.*) — displayed (\d+×\d+)px$/);
          if (g && img) g.items.push({ label: fileName(img[1]), detail: `shown at ${img[2]} px`, page });
        }
        if (g) { g.count = g.items.length || undefined; add(g); }
        else add(generic(c, page, dir, "Layout"));
        continue;
      }
      // layout defects found while rendering at mobile, tablet and desktop size
      const type = c.name.replace(/ — (Mobile|Tablet|Desktop) [\d ×]+$/, "");
      const L = LAYOUT[type];
      if (!L || cat.id !== "mobile") { add(generic(c, page, dir, cat.id === "uiux" ? "Forms" : "Layout")); continue; }
      const { where, details, selector } = layoutParts(c);
      // a field only a few pixels wide is a hidden spam-trap field, not a visible form (results saved before the fix)
      if (type === "Form exceeds viewport" && Number(details.match(/\((\d+)px wide\)/)?.[1] ?? 99) < 8) continue;
      const t = thing(selector, where);
      const label = details.match(/"([^"]{1,60})/)?.[1]?.replace(/…$/, "").trim();
      const n = label ? `the "${label.length > 40 ? label.slice(0, 40) + "…" : label}" ${t}` : `a ${t}`;
      const dev = deviceOf(c);
      const pw = plainWhere(where);
      add(base({ key: `layout|${type}|${selector || details}`, kind: kindOf([c]), area: "Layout", title: L.title, what: L.what(n), fix: L.fix(n),
        priority: layoutPriority(type, t, details), devices: dev ? [dev] : [], where: pw ? [pw] : [], tech: details ? [`${dev ? `${dev}: ` : ""}${details}`] : [],
        shots: shotsOf(c, page, dir, `${dev ? `${dev} view: ` : ""}${the(n)}${pw ? ` in ${pw}` : ""} is outlined in red.`) }, page));
    }
  }
  return sortIssues([...out.values()]);
}

function generic(c: Check, page: string, dir: string | undefined, area: ClientIssue["area"]): ClientIssue {
  const name = c.name.replace(/ — (Mobile|Tablet|Desktop) [\d ×]+$/, "");
  const dev = deviceOf(c);
  return base({ key: `other|${name}|${c.finding}`, kind: kindOf([c]), area, title: name, what: oneSentence(c.finding, 200), fix: oneSentence(c.recommendation || "Review and correct this on the page.", 200),
    priority: fromSeverity(c.severity), devices: dev ? [dev] : [], tech: techLines(c).slice(0, 3), shots: shotsOf(c, page, dir, `${dev ? `${dev} view: ` : ""}the affected area is outlined in red.`) }, page);
}

export function httpFix(status: number) {
  return status === 404 || status === 410 ? "Restore the page, or redirect this address (301) to the correct page and update the links that point to it."
    : status >= 500 ? "Ask your developer or host to fix the server error for this address."
      : "Make the page publicly accessible.";
}

/** One issue from two detections of the same problem: pages, devices, places, items and evidence are combined. */
function combine(a: ClientIssue, b: ClientIssue): ClientIssue {
  const itemKey = (i: IssueItem) => `${i.page}|${i.label}|${i.detail || ""}`;
  const items = [...a.items];
  for (const i of b.items) if (!items.some((x) => itemKey(x) === itemKey(i))) items.push(i);
  const shots = [...a.shots];
  for (const s of b.shots) if (!shots.some((x) => x.file === s.file && x.page === s.page)) shots.push(s);
  return {
    ...a, priority: higher(a.priority, b.priority), kind: a.kind === "error" || b.kind === "error" ? "error" : a.kind === "warning" || b.kind === "warning" ? "warning" : "suggestion",
    pages: uniq([...a.pages, ...b.pages]),
    devices: DEVICES.filter((d) => a.devices.includes(d) || b.devices.includes(d)),
    where: uniq([...a.where, ...b.where]), items, tech: uniq([...a.tech, ...b.tech]), shots,
    count: a.count !== undefined || b.count !== undefined ? items.length || (a.count ?? 0) + (b.count ?? 0) : undefined,
  };
}

/** Most important first: priority, then issues on more pages / devices, then the order found. */
export function sortIssues(list: ClientIssue[]): ClientIssue[] {
  return list.map((x, i) => ({ x, i })).sort((a, b) => PRANK[a.x.priority] - PRANK[b.x.priority] || b.x.pages.length - a.x.pages.length || a.i - b.i).map((e) => e.x);
}

/** Issues of several pages of one website: the same problem on the same element on several pages is one issue. */
export function mergePageIssues(lists: ClientIssue[][]): ClientIssue[] {
  const out = new Map<string, ClientIssue>();
  for (const list of lists) for (const i of list) {
    const prev = out.get(i.key);
    out.set(i.key, prev ? combine(prev, i) : i);
  }
  return sortIssues([...out.values()]);
}

export function priorityCounts(list: ClientIssue[]): Record<Priority, number> {
  return { High: list.filter((i) => i.priority === "High").length, Medium: list.filter((i) => i.priority === "Medium").length, Low: list.filter((i) => i.priority === "Low").length };
}
