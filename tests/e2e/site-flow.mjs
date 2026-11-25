/**
 * End-to-end check of Full Website Testing in a real browser: every discovered page is tested, results appear while
 * testing continues, each page has its own report and downloads, failed pages can be retried, and everything survives
 * a refresh. Run against a server started with ALLOW_PRIVATE_NETWORK_FOR_TESTING=true and the fixture server on :4599:
 *   node tests/e2e/site-flow.mjs http://localhost:3100 [outDir]
 */
import { chromium } from "playwright-core";
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { checkSimpleReport, settle } from "./report-checks.mjs";

const base = process.argv[2] || "http://localhost:3100";
const out = process.argv[3] || "e2e-output";
const fixture = process.env.FIXTURE_URL || "http://127.0.0.1:4599";
fs.mkdirSync(out, { recursive: true });
let checks = 0;
const assert = (c, m) => { if (!c) { console.error("FAIL:", m); process.exit(1); } checks++; console.log("ok -", m); };
const readZip = (buf) => {
  const end = buf.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  const count = buf.readUInt16LE(end + 10);
  let p = buf.readUInt32LE(end + 16);
  const files = [];
  for (let i = 0; i < count; i++) {
    const method = buf.readUInt16LE(p + 10), size = buf.readUInt32LE(p + 20), nameLen = buf.readUInt16LE(p + 28), extra = buf.readUInt16LE(p + 30), comment = buf.readUInt16LE(p + 32), at = buf.readUInt32LE(p + 42);
    const name = buf.subarray(p + 46, p + 46 + nameLen).toString();
    const start = at + 30 + buf.readUInt16LE(at + 26) + buf.readUInt16LE(at + 28);
    const raw = buf.subarray(start, start + size);
    files.push({ name, data: method === 8 ? zlib.inflateRawSync(raw) : raw });
    p += 46 + nameLen + extra + comment;
  }
  return files;
};
async function download(page, click) {
  const [d] = await Promise.all([page.waitForEvent("download", { timeout: 60000 }), click()]);
  const file = path.join(out, d.suggestedFilename());
  await d.saveAs(file);
  return { name: d.suggestedFilename(), buf: fs.readFileSync(file) };
}

await fetch(`${fixture}/shop-control/break`, { method: "POST" });
const browser = await chromium.launch();
const ctx = await browser.newContext({ viewport: { width: 1366, height: 900 }, acceptDownloads: true });
const page = await ctx.newPage();
await page.goto(base);
await page.evaluate(() => localStorage.clear());
await page.reload();
await page.locator("#panel-single").getByRole("tab", { name: "Full Website Testing" }).click();
const site = page.locator("#panel-site");
await page.getByPlaceholder("Enter website URL here...").fill(`${fixture}/shop/`);
await page.getByRole("button", { name: "Start Full Website Testing" }).click();
const t0 = Date.now();

// ---- live progress; finished pages are usable while other pages are still being tested
await site.getByTestId("progress-panel").waitFor({ timeout: 120000 });
assert(await site.getByRole("heading", { name: "Website testing in progress" }).isVisible(), "live progress panel shown while testing");
for (const k of ["Total URLs", "Completed", "Testing", "Pending", "Failed", "Not tested"]) assert(await site.getByTestId("progress-panel").getByText(k, { exact: true }).isVisible(), `progress shows "${k}"`);

// ---- refresh during the running test: re-attaches to the same job (still running, no duplicate job)
const sitePosts = [];
page.on("request", (r) => { if (r.method() === "POST" && /\/api\/site$/.test(r.url())) sitePosts.push(r.url()); });
await page.reload();
await site.getByTestId("progress-panel").waitFor({ timeout: 30000 });
assert(await page.getByRole("tab", { name: "Full Website Testing" }).first().getAttribute("aria-selected") === "true" && await site.getByRole("button", { name: "Cancel Testing" }).isVisible(), "after a refresh mid-test the running website test is shown as running");
assert(sitePosts.length === 0, "no duplicate job started by the refresh");
const slowRow = site.locator("tbody tr", { hasText: "/shop/products" });
await slowRow.getByText("Testing…").waitFor({ timeout: 30000 });
const slowDl = slowRow.locator("td").nth(6).locator("a");
assert(await slowDl.getAttribute("aria-disabled") === "true" && await slowDl.getAttribute("href") === null, `an unfinished page's download is disabled (${await slowDl.evaluate((e) => e.outerHTML)})`);
await page.screenshot({ path: path.join(out, "site-progress.png") });
await site.locator("tbody tr", { has: page.getByText("Completed", { exact: true }) }).first().waitFor({ timeout: 30000 });
const midPhase = await site.getByTestId("phase").innerText();
assert(/in progress/i.test(midPhase), `a page is completed while the website test is still running (phase: ${midPhase})`);
const doneRow = site.locator("tbody tr", { has: page.getByText("Completed", { exact: true }) }).first();
const early = await download(page, () => doneRow.getByRole("link", { name: /^Download Report/ }).click());
assert(early.name.endsWith(".docx") && early.buf.subarray(0, 2).toString() === "PK", `a finished page's report downloads while others are still running (${early.name})`);

// ---- every discovered page reaches a final status
await site.getByTestId("phase").filter({ hasText: /^Completed/ }).waitFor({ timeout: 300000 });
const elapsed = Date.now() - t0;
const options = await page.locator("#page-select option").allInnerTexts();
const n = options.length - 1;
assert(/^All Pages/.test(options[0]), "dropdown starts with All Pages");
assert(n >= 6, `dropdown lists every discovered page (${n}): ${options.slice(1).join(" | ")}`);
for (const t of ["Home", "About Us", "Contact Us", "Products", "Services", "Blog", "Special Offers"]) assert(options.some((o) => o.includes(t) || (t === "Special Offers" && o.includes("/broken"))), `dropdown has "${t}" (real page titles / paths, not hardcoded)`);
const rows = site.locator("tbody tr[data-page-no]");
assert(await rows.count() === n, `page-wise table has one row per page (${n})`);
const statuses = await Promise.all((await rows.all()).map((r) => r.locator("td").nth(1).innerText()));
assert(statuses.every((s) => /Completed|Failed/.test(s)), `every page has a final status: ${statuses.map((s) => s.split("\n")[0]).join(", ")}`);
assert(statuses.filter((s) => /Completed/.test(s)).length === n - 1, "all reachable pages completed");
const failedRow = site.locator("tbody tr", { hasText: "/shop/broken" });
assert(/Failed/.test(await failedRow.innerText()) && /HTTP 500/.test(await failedRow.innerText()), "the broken page is Failed with the exact reason (HTTP 500)");
assert((await failedRow.locator("td").nth(5).innerText()).trim() === "—", "a failed page shows — (never 0 issues)");
assert(/Products/.test(options.join()) && elapsed < 60000, `slow page did not hold up the audit (total ${Math.round(elapsed / 1000)}s incl. discovery)`);

// ---- overall summary: short, with category cards that jump to their section
for (const k of ["Pages Tested", "Pages Passed", "Pages With Issues", "Pages Failed", "Not Tested", "Total Issues"])
  assert(await site.getByText(k, { exact: true }).first().isVisible(), `summary shows "${k}"`);
const siteCards = site.locator("[data-summary-card]");
assert(await siteCards.count() === 10, "website summary has 10 clickable category cards (no Technical Checks)");
assert(await site.locator(`[data-summary-card="technical"]`).count() === 0 && await site.getByText("Technical Checks", { exact: true }).count() === 0, "no Technical Checks card or section");
assert(await site.getByText(/URL discovery|Activity log|Full technical details|Open Graph/i).count() === 0, "website report has no URL discovery / activity log, Full technical details or Open Graph sections");
for (const key of ["seo", "php", "desktop"]) {
  await site.locator(`[data-summary-card="${key}"]`).click();
  await page.waitForTimeout(150);
  await settle(page);
  const s = await site.locator(`#site-${key}`).evaluate((e) => ({ top: e.getBoundingClientRect().top, h: innerHeight, open: e.querySelector("button[aria-expanded]").getAttribute("aria-expanded"), ring: e.className.includes("ring-4") }));
  assert(s.open === "true" && s.top >= 0 && s.top < s.h - 60 && s.ring, `website "${key}" card scrolls to and opens its section (heading at ${Math.round(s.top)}px of ${s.h})`);
}
await site.locator('[data-summary-card="seo"]').click();
const seoPages = await site.locator("#site-seo li").count();
assert(seoPages > 0 && await site.locator("#site-seo").getByRole("button", { name: "View Report" }).count() === seoPages, `SEO section lists the ${seoPages} affected page(s) with View Report`);
await site.locator('[data-summary-card="desktop"]').click();
assert(/needs Deep Testing/.test(await site.locator("#site-desktop").innerText()), "a browser-only category says it needs Deep Testing");
await page.screenshot({ path: path.join(out, "site-summary.png"), fullPage: true });

// ---- individual page report via the dropdown
await page.locator("#page-select").selectOption({ label: options.find((o) => o.startsWith("About Us")) });
const report = site.getByTestId("page-report");
const rc = await checkSimpleReport(page, report, assert, "page report");
assert(["desktop", "performance", "uiux"].every((k) => rc.statuses[k] === "NOT TESTED"), "browser-only checks (views, page speed, UI/UX) are NOT TESTED in the Fast Scan (never PASS)");
for (const k of ["Testing status", "Total issues", "HTTP status", "Testing duration", "Date and time tested"]) assert(await report.getByText(k, { exact: true }).isVisible(), `page information shows "${k}"`);
const word = await download(page, () => report.getByRole("link", { name: "Download Report (Word)" }).click());
assert(/^Page_Report_\d+_[a-z-]*about_\d{4}-\d{2}-\d{2}\.docx$/.test(word.name) && word.buf.subarray(0, 2).toString() === "PK", `page Word report downloads for this page only (${word.name})`);
const xml = readZip(word.buf).find((f) => f.name === "word/document.xml").data.toString();
assert(xml.includes(`${fixture}/shop/about`) && !xml.includes(`${fixture}/shop/blog</w:t>`), "the Word file contains only the selected page");
assert(xml.includes("Page Test Report") && xml.includes("Confirmed issues"), "the Word page report uses the short client report format");
assert(await report.getByRole("link", { name: /JSON/ }).count() === 0, "the page report offers only the Word download (no JSON)");
// evidence: View Evidence expands; the Where URL is a real link to the exact tested page, opening in a new tab
const ev = report.locator("details[data-evidence]").first();
if (await ev.count()) {
  await ev.evaluate((d) => { d.open = false; }); // an earlier check may have opened it
  await ev.locator("summary").click();
  assert(await ev.evaluate((d) => d.open), "View Evidence expands the evidence");
  const where = ev.locator("p", { hasText: "Where:" }).getByRole("link").first();
  assert(await where.getAttribute("href") === `${fixture}/shop/about` && await where.getAttribute("target") === "_blank", "the Where URL is a link to the exact tested page, opening in a new tab");
}
await page.screenshot({ path: path.join(out, "site-page-report.png"), fullPage: true });

// ---- website downloads: only the Word summary (no bulk download buttons, no JSON)
await site.getByRole("button", { name: "← All Pages" }).click();
assert(await site.getByRole("link", { name: /Download Selected Pages|Download All Website Reports|JSON/ }).count() === 0, "no bulk download buttons and no JSON downloads");
const summary = await download(page, () => site.getByRole("link", { name: "Download Website Summary (Word)" }).click());
assert(/^Website_QA_Full_Report_.*\.docx$/.test(summary.name), "website summary downloads separately");

// ---- retry the failed page after the problem is fixed
await fetch(`${fixture}/shop-control/heal`, { method: "POST" });
await failedRow.getByRole("button", { name: "Retry" }).click();
await site.locator("tbody tr", { hasText: "/shop/broken" }).getByText("Completed", { exact: true }).waitFor({ timeout: 120000 });
assert(true, "Retry re-tested the failed page and it completed");
const afterStatuses = await Promise.all((await rows.all()).map((r) => r.locator("td").nth(1).innerText()));
assert(afterStatuses.every((s) => /Completed/.test(s)), "after the retry every page is completed; other pages kept their results");

// ---- responsive (same tab, phone width)
const m = page;
if (await site.getByRole("button", { name: "← All Pages" }).count()) await site.getByRole("button", { name: "← All Pages" }).click();
await m.setViewportSize({ width: 375, height: 812 });
await m.locator("#panel-site").getByTestId("progress-panel").waitFor({ timeout: 30000 });
const sw = await m.evaluate(() => document.documentElement.scrollWidth);
assert(sw <= 375, `results have no horizontal page overflow on a 375 px phone (scrollWidth ${sw})`);
await m.locator("#page-select").selectOption({ index: 1 });
const mr = m.locator("#panel-site [data-testid=page-report]");
await mr.locator("section[data-section]").first().waitFor({ timeout: 30000 });
await mr.locator('[data-summary-card="seo"]').click();
await m.waitForTimeout(150);
await settle(m);
const mt = await mr.locator("section[data-section=seo]").evaluate((e) => ({ top: e.getBoundingClientRect().top, open: e.querySelector("button[aria-expanded]").getAttribute("aria-expanded") }));
const sw3 = await m.evaluate(() => document.documentElement.scrollWidth);
assert(mt.open === "true" && mt.top >= 0 && mt.top < 812 - 60 && sw3 <= 375, `on a phone a summary card opens and scrolls to its section, no horizontal overflow (scrollWidth ${sw3})`);
await m.screenshot({ path: path.join(out, "site-mobile-page-report.png"), fullPage: false });
await m.screenshot({ path: path.join(out, "site-mobile.png"), fullPage: true });

// ---- refresh of the dashboard after the test finished: initial screen, no old report or URL, no saved reports list
// (a page report has its own URL and survives a refresh — see report-navigation.mjs)
await page.setViewportSize({ width: 1366, height: 900 });
await site.getByRole("button", { name: "← All Pages" }).click();
await page.reload();
await page.getByText("Results will appear here after you start a test.").waitFor({ timeout: 15000 });
await page.locator("#panel-single").getByRole("tab", { name: "Full Website Testing" }).click();
assert(await site.getByTestId("page-report").count() === 0 && await site.getByText("Page-wise results").count() === 0 && await page.getByPlaceholder("Enter website URL here...").inputValue() === "", "after a refresh the old website report is not shown and the URL field is empty");
assert(await page.getByText(/Saved reports/i).count() === 0, "no saved reports list in the interface");
await browser.close();
console.log(`All ${checks} Full Website Testing checks passed.`);
