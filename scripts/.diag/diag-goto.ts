/**
 * Diagnostic (read-only): why does page.goto(waitUntil "domcontentloaded") exceed 45 s?
 * Compares a plain browser context with the tool's guarded context and records request timings.
 *   npx tsx <this file> <url> <plain|guarded> [width] [mobile]
 */
import { launchBrowser, guardedContext, DESKTOP_UA, MOBILE_UA } from "d:/ai-website-qa/ai-website-qa/src/lib/audit/browser";

const url = process.argv[2];
const mode = process.argv[3] || "guarded";
const width = Number(process.argv[4] || 1366);
const mobile = process.argv[5] === "mobile";

async function main() {
  const browser = await launchBrowser();
  const log = { blocked: [] as string[], privateResponses: [] as string[] };
  const ctx = mode === "route"
    ? await (async () => { const c = await browser.newContext({ viewport: { width, height: 800 }, isMobile: mobile, hasTouch: mobile, userAgent: mobile ? MOBILE_UA : DESKTOP_UA, serviceWorkers: "block" }); await c.route("**/*", (r) => r.continue()); return c; })()
    : mode === "plain"
    ? await browser.newContext({ viewport: { width, height: 800 }, isMobile: mobile, hasTouch: mobile, userAgent: mobile ? MOBILE_UA : DESKTOP_UA, serviceWorkers: "block" })
    : await guardedContext(browser, { width, height: 800, mobile }, log);
  const page = await ctx.newPage();
  const t0 = Date.now();
  const reqs = new Map<object, { url: string; type: string; start: number; end?: number; status?: string }>();
  page.on("request", (r) => reqs.set(r, { url: r.url(), type: r.resourceType(), start: Date.now() - t0 }));
  page.on("requestfinished", (r) => { const x = reqs.get(r); if (x) { x.end = Date.now() - t0; x.status = "ok"; } });
  page.on("requestfailed", (r) => { const x = reqs.get(r); if (x) { x.end = Date.now() - t0; x.status = `failed ${r.failure()?.errorText}`; } });
  page.on("domcontentloaded", () => console.log(`DOMContentLoaded at ${Date.now() - t0} ms`));
  page.on("load", () => console.log(`load at ${Date.now() - t0} ms`));
  let err = "";
  try { await page.goto(url, { waitUntil: "domcontentloaded", timeout: 45_000 }); console.log(`goto resolved at ${Date.now() - t0} ms`); }
  catch (e) { err = (e as Error).message.split("\n")[0]; console.log(`goto FAILED at ${Date.now() - t0} ms: ${err}`); }
  const commit = await page.evaluate("document.readyState").catch(() => "n/a");
  console.log(`readyState after goto: ${commit}; html length: ${(await page.content().catch(() => "")).length}`);
  const all = [...reqs.values()];
  console.log(`requests: ${all.length}; blocked by guard: ${log.blocked.length}`);
  const pending = all.filter((r) => r.end === undefined);
  console.log(`pending at end (${pending.length}):`);
  for (const r of pending.slice(0, 15)) console.log(`  [${r.type}] started ${r.start} ms  ${r.url.slice(0, 140)}`);
  const slow = all.filter((r) => r.end !== undefined && r.end - r.start > 3000).sort((a, b) => (b.end! - b.start) - (a.end! - a.start));
  console.log(`slow (>3 s) finished requests (${slow.length}):`);
  for (const r of slow.slice(0, 15)) console.log(`  [${r.type}] ${r.end! - r.start} ms (${r.start}→${r.end}) ${r.status} ${r.url.slice(0, 140)}`);
  const docs = all.filter((r) => r.type === "document" || r.type === "script").slice(0, 12);
  console.log("first documents/scripts:");
  for (const r of docs) console.log(`  [${r.type}] ${r.start}→${r.end ?? "pending"} ${r.status ?? ""} ${r.url.slice(0, 120)}`);
  await browser.close();
}
main();
