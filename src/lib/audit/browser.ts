import fs from "node:fs";
import net from "node:net";
import { chromium, type Browser, type BrowserContext, type Page } from "playwright-core";
import { config } from "../config";
import { assertPublicHost, BlockedTargetError, isBlockedIp } from "../security/url";
import { OVERLAY_ADD, OVERLAY_REMOVE } from "./pageScripts";

export const DESKTOP_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/129.0.0.0 Safari/537.36";
export const MOBILE_UA =
  "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/129.0.0.0 Mobile Safari/537.36";

export function resolveChromiumPath(): string | undefined {
  if (config.chromiumPath) return config.chromiumPath;
  try {
    const p = chromium.executablePath();
    if (p && fs.existsSync(p)) return p;
  } catch {
    /* fall through */
  }
  return undefined;
}

/** Removes the Browserless token (and any `token=` query value) from a message before it is logged or reported. */
export function redactSecrets(message: string): string {
  let m = message.replace(/([?&]token=)[^&\s"'`]+/gi, "$1[redacted]");
  if (config.browserlessToken) m = m.split(config.browserlessToken).join("[redacted]");
  return m;
}

/**
 * Browserless WebSocket endpoint for Playwright's CDP connection; the token is passed as the `token` query parameter,
 * `timeout` keeps the session open for the whole audit (Browserless's default session limit is shorter than an audit).
 */
export function browserlessEndpoint(): string {
  const u = new URL(config.browserlessUrl);
  u.searchParams.set("token", config.browserlessToken);
  u.searchParams.set("timeout", String(config.browserlessSessionTimeoutMs));
  return u.toString();
}

/**
 * Connects to a remote Chromium on Browserless over CDP. CDP is used (not chromium.connect) because it does not require
 * the Browserless Playwright server to match this project's playwright-core version; routing, the SSRF guard,
 * screenshots and contexts all run through the local Playwright client exactly as with a local browser.
 */
async function connectBrowserless(): Promise<Browser> {
  const browser = await chromium.connectOverCDP(browserlessEndpoint(), { timeout: config.browserlessConnectTimeoutMs });
  const t0 = Date.now();
  console.log(`[audit] Connected to Browserless (${new URL(config.browserlessUrl).host}), Chromium ${browser.version()}`);
  // shows in the server logs when (and after how long) the remote session ended, e.g. a plan's session limit
  browser.on("disconnected", () => console.log(`[audit] Browserless session ended after ${Math.round((Date.now() - t0) / 1000)} s`));
  return browser;
}

/**
 * Returns a browser for the audit. With BROWSERLESS_TOKEN set (e.g. on Vercel), connects to Browserless; if that fails,
 * a local Chromium is tried before giving up. Without the token, Chromium is launched locally (local development).
 */
export async function launchBrowser(): Promise<Browser> {
  if (!config.browserlessToken) return launchLocalBrowser();
  let remoteError: string;
  try {
    return await connectBrowserless();
  } catch (e) {
    remoteError = redactSecrets((e as Error)?.message || String(e)).split("\n")[0].slice(0, 200);
    console.error("[audit] Browserless connection failed:", remoteError);
  }
  try {
    return await launchLocalBrowser();
  } catch {
    throw new Error(`Could not connect to the remote browser service (Browserless): ${remoteError}`);
  }
}

/**
 * Starts headless Chromium. Order: CHROMIUM_EXECUTABLE_PATH / the Chromium build bundled for playwright-core, then a
 * Chromium-based browser installed on the machine (Google Chrome, Microsoft Edge). Without the fallback, a missing or
 * outdated bundled build (e.g. after a playwright-core upgrade without `npm run setup:browser`) silently turned every
 * browser test — Page Speed, UI/UX, Mobile, Tablet, Desktop — into NOT TESTED.
 */
async function launchLocalBrowser(): Promise<Browser> {
  const opts = {
    headless: true,
    chromiumSandbox: config.chromiumSandbox,
    args: ["--disable-dev-shm-usage", "--disable-extensions", "--disable-background-networking", "--no-first-run",
      "--disable-features=Translate,MediaRouter"],
  };
  const executablePath = resolveChromiumPath();
  let launchError = "";
  if (executablePath) {
    try { return await chromium.launch({ ...opts, executablePath }); } catch (e) { launchError = (e as Error).message.split("\n")[0]; console.error("[audit] Chromium launch failed:", launchError); }
  }
  // an explicitly configured executable is not silently replaced by another browser
  if (!config.chromiumPath) {
    for (const channel of ["chrome", "msedge"]) {
      try { return await chromium.launch({ ...opts, channel }); } catch { /* not installed: try the next one */ }
    }
  }
  throw new Error(config.chromiumPath
    ? `the browser set in CHROMIUM_EXECUTABLE_PATH could not be started${/doesn't exist|ENOENT/i.test(launchError) ? " (file not found)" : ""}.`
    : launchError
      ? "Chromium is installed on the test server but could not be started, and no Google Chrome or Microsoft Edge was found."
      : "Chromium is not installed on the test server, and no Google Chrome or Microsoft Edge was found. Run `npm run setup:browser` or set CHROMIUM_EXECUTABLE_PATH.");
}

export interface GuardLog {
  blocked: string[];
  privateResponses: string[];
}

/**
 * Creates a browser context in which every request (page navigation, sub-resources, redirects,
 * WebSockets) is checked so the rendered page cannot reach private/internal addresses (SSRF).
 */
export async function guardedContext(browser: Browser, opts: { width: number; height: number; mobile: boolean }, log: GuardLog): Promise<BrowserContext> {
  const ctx = await browser.newContext({
    viewport: { width: opts.width, height: opts.height },
    deviceScaleFactor: 1,
    isMobile: opts.mobile,
    hasTouch: opts.mobile,
    userAgent: opts.mobile ? MOBILE_UA : DESKTOP_UA,
    acceptDownloads: false,
    serviceWorkers: "block",
    javaScriptEnabled: true,
    locale: "en-US",
    permissions: [],
  });
  await ctx.route("**/*", async (route) => {
    const url = route.request().url();
    let u: URL;
    try {
      u = new URL(url);
    } catch {
      return route.abort("blockedbyclient");
    }
    if (u.protocol === "data:" || u.protocol === "blob:") return route.continue();
    if (u.protocol !== "http:" && u.protocol !== "https:") {
      log.blocked.push(`${url.slice(0, 120)} (unsupported protocol)`);
      return route.abort("blockedbyclient");
    }
    try {
      await assertPublicHost(u.hostname);
    } catch (e) {
      // a domain that does not resolve is a DNS failure, not a request blocked by the SSRF protection
      if (!(e instanceof BlockedTargetError)) return route.abort("namenotresolved");
      log.blocked.push(`${url.slice(0, 120)} (${(e as Error).message})`);
      return route.abort("blockedbyclient");
    }
    return route.continue();
  });
  // WebSockets are not covered by route(); check them separately.
  await ctx.routeWebSocket(/.*/, async (ws) => {
    try {
      const u = new URL(ws.url());
      await assertPublicHost(u.hostname);
      ws.connectToServer();
    } catch (e) {
      log.blocked.push(`${ws.url().slice(0, 120)} (websocket: ${(e as Error).message})`);
      await ws.close();
    }
  });
  ctx.on("response", async (res) => {
    if (config.allowPrivateNetworkForTesting) return;
    try {
      const addr = await res.serverAddr();
      if (addr && net.isIP(addr.ipAddress) && isBlockedIp(addr.ipAddress)) log.privateResponses.push(res.url().slice(0, 120));
    } catch {
      /* ignore */
    }
  });
  return ctx;
}

/**
 * A browser navigation that did not produce a usable page. `responded` = the server sent the page (so the page is
 * reachable and only loaded too slowly); the message is a plain-language reason for the report.
 */
export class NavigationError extends Error {
  constructor(message: string, readonly responded: boolean) { super(message); this.name = "NavigationError"; }
}

/** Playwright / Chromium navigation errors in plain words (no call logs). */
function plainNavError(e: unknown): string {
  const m = (e as Error)?.message || String(e);
  if (/Timeout \d+ms exceeded/i.test(m)) return `The server did not start sending the page within ${Math.round(config.browserResponseTimeoutMs / 1000)} seconds.`;
  if (/ERR_NAME_NOT_RESOLVED/.test(m)) return "The website's address could not be found (DNS lookup failed).";
  if (/ERR_CONNECTION_REFUSED/.test(m)) return "The server refused the connection.";
  if (/ERR_CONNECTION_(RESET|CLOSED|TIMED_OUT)|ERR_EMPTY_RESPONSE|ERR_TIMED_OUT/.test(m)) return "The connection to the server failed.";
  if (/ERR_CERT|SSL/.test(m)) return "The website's security certificate is not valid.";
  if (/ERR_BLOCKED_BY_CLIENT/.test(m)) return "The page address was blocked by the tool's network protection.";
  return m.split("\n")[0].replace(/^page\.goto: /, "").slice(0, 200);
}

/**
 * Opens a page and waits until it is usable, without waiting indefinitely for every file:
 *  1. the server must start sending the page within browserResponseTimeoutMs ("commit"), else the page is unreachable;
 *  2. the page must be ready (DOMContentLoaded) within browserReadyTimeoutMs from the start — on slow sites this is
 *     gated by render-blocking scripts that load one after another through the SSRF guard;
 *  3. then, bounded and never failing: the load event (30 s) and a quiet network (8 s), for late images and scripts.
 * Throws NavigationError with a plain reason and whether the server responded.
 */
export async function gotoAndSettle(page: Page, url: string) {
  const t0 = Date.now();
  let resp;
  try {
    resp = await page.goto(url, { waitUntil: "commit", timeout: config.browserResponseTimeoutMs });
  } catch (e) {
    throw new NavigationError(plainNavError(e), false);
  }
  const ready = config.browserReadyTimeoutMs;
  try {
    await page.waitForLoadState("domcontentloaded", { timeout: Math.max(1000, ready - (Date.now() - t0)) });
  } catch {
    throw new NavigationError(`The page did not finish loading within ${Math.round(ready / 1000)} seconds: its HTML arrived, but the scripts and files it needs before it can be shown were still downloading.`, true);
  }
  await page.waitForLoadState("load", { timeout: 30_000 }).catch(() => {});
  await page.waitForLoadState("networkidle", { timeout: 8_000 }).catch(() => {});
  return resp;
}

export type Rect = { x: number; y: number; w: number; h: number };

/** Evaluates one of the function-source strings from pageScripts.ts in the page with a JSON argument. */
export function run<T = unknown>(page: Page, fnSource: string, arg: unknown = null): Promise<T> {
  return page.evaluate(`(${fnSource})(${JSON.stringify(arg)})`) as Promise<T>;
}

/** Takes a screenshot of the area around the given rects with a red highlight box. */
export async function captureIssue(page: Page, rects: Rect[], filePath: string, mode: "viewport" | "fullpage" = "viewport", scrollY?: number): Promise<boolean> {
  const vp = page.viewportSize() || { width: 1366, height: 768 };
  const vw = vp.width, vh = vp.height;
  const rs = rects.filter((r) => r && r.w > 0 && r.h > 0).slice(0, 6);
  const uy1 = rs.length ? Math.min(...rs.map((r) => r.y)) : 0;
  const ux2 = rs.length ? Math.max(...rs.map((r) => r.x + r.w)) : vw;
  const uy2 = rs.length ? Math.max(...rs.map((r) => r.y + r.h)) : vh;
  try {
    await run(page, OVERLAY_ADD, rs);
    if (mode === "fullpage") {
      await page.evaluate("window.scrollTo(0,0)");
      const [W, H] = (await page.evaluate("[document.documentElement.scrollWidth, document.documentElement.scrollHeight]")) as number[];
      const y = Math.max(0, uy1 - 150);
      const h = Math.max(50, Math.min(Math.max(uy2 - uy1 + 300, 400), 1400, H - y));
      const w = Math.min(W, Math.max(vw, ux2 + 30));
      await page.screenshot({ path: filePath, fullPage: true, clip: { x: 0, y, width: w, height: h } });
    } else {
      let sy = scrollY;
      if (sy === undefined) sy = uy2 - uy1 < vh ? Math.max(0, (uy1 + uy2) / 2 - vh / 2) : Math.max(0, uy1 - 60);
      await page.evaluate(`window.scrollTo(0, ${Math.round(sy)})`);
      await page.waitForTimeout(350);
      const actual = (await page.evaluate("window.scrollY")) as number;
      let top = Math.max(0, uy1 - actual - 160);
      let bottom = Math.min(vh, uy2 - actual + 160);
      if (bottom - top < 360) {
        const pad = (360 - (bottom - top)) / 2;
        top = Math.max(0, top - pad);
        bottom = Math.min(vh, bottom + pad);
        if (bottom - top < 360) { top = Math.max(0, bottom - 360); bottom = Math.min(vh, Math.max(bottom, top + 360)); }
      }
      if (bottom <= top) { top = 0; bottom = vh; }
      await page.screenshot({ path: filePath, clip: { x: 0, y: top, width: vw, height: bottom - top } });
    }
    return true;
  } catch {
    return false;
  } finally {
    await run(page, OVERLAY_REMOVE).catch(() => {});
  }
}
