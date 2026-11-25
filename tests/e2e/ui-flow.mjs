/**
 * End-to-end check of the web app (run against a server started with ALLOW_PRIVATE_NETWORK_FOR_TESTING=true
 * and the fixture server on :4599):  node tests/e2e/ui-flow.mjs http://localhost:3100 [outDir]
 */
import { chromium } from "playwright-core";
import fs from "node:fs";
import path from "node:path";
import { checkSimpleReport } from "./report-checks.mjs";

const base = process.argv[2] || "http://localhost:3100";
const out = process.argv[3] || "e2e-output";
fs.mkdirSync(out, { recursive: true });
const assert = (c, m) => { if (!c) { console.error("FAIL:", m); process.exit(1); } console.log("ok -", m); };

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1366, height: 900 }, acceptDownloads: true });
await page.goto(base);
assert(await page.getByRole("heading", { name: "AI Website Testing Tool" }).isVisible(), "heading visible");
assert(await page.getByText("Enter the webpage URL to generate a comprehensive QA, SEO, Performance, and Content Audit Report.").isVisible(), "subheading visible");
// tabs: Single Page Testing is the default; switching shows the matching form and keeps the other one intact
const singleTab = page.getByRole("tab", { name: "Single Page Testing" }).first();
const siteTab = page.getByRole("tab", { name: "Full Website Testing" }).first();
assert(await singleTab.getAttribute("aria-selected") === "true", "Single Page Testing is the default tab");
assert(await page.getByText("Webpage URL", { exact: true }).isVisible(), "Webpage URL label visible");
await siteTab.click();
assert(await page.locator("#panel-site").isVisible() && !(await page.locator("#panel-single").isVisible()), "Full Website Testing panel shown, single panel hidden");
assert(await page.getByText("Website URL", { exact: true }).isVisible(), "Website URL label visible");
assert(await page.getByRole("button", { name: "Start Full Website Testing" }).isVisible(), "Start Full Website Testing button visible");
assert(await page.locator("#panel-site").getByRole("tab", { name: "Full Website Testing" }).getAttribute("aria-selected") === "true", "Full Website Testing tab marked active");
await page.locator("#panel-site").getByRole("tab", { name: "Single Page Testing" }).click();
assert(await page.locator("#panel-single").isVisible() && await page.getByRole("button", { name: "Start Testing" }).isVisible(), "switched back to Single Page Testing");
const input = page.getByPlaceholder("Enter webpage URL here...");
const start = page.getByRole("button", { name: "Start Testing" });
const dl = page.getByRole("button", { name: "Download Word Report" });
assert(await dl.isDisabled(), "download disabled before report");

await input.fill("not a url");
await start.click();
assert(await page.locator("#url-error").innerText().then((t) => /spaces|not a valid URL/.test(t)), "invalid URL shows error");
await input.fill("ftp://example.com/file");
await start.click();
assert((await page.locator("#url-error").innerText()).includes("Only http"), "ftp rejected");

await input.fill("   http://127.0.0.1:4599/bad.html   ");
await start.click();
await page.waitForTimeout(500);
assert(await page.getByRole("button", { name: /Testing/ }).isDisabled(), "button disabled while testing (no duplicate submissions)");
assert(await input.inputValue() === "http://127.0.0.1:4599/bad.html", "URL trimmed");
await page.screenshot({ path: path.join(out, "ui-progress.png") });
// refresh during the running test: the page re-attaches to the same job (live progress, not "complete", no duplicate job)
const auditPosts = [];
page.on("request", (r) => { if (r.method() === "POST" && /\/api\/audit$/.test(r.url())) auditPosts.push(r.url()); });
await page.reload();
await page.getByRole("button", { name: "Testing…", exact: true }).waitFor({ timeout: 15000 });
assert(await page.getByRole("button", { name: "Testing…", exact: true }).isDisabled() && await page.getByText("Audit complete").count() === 0, "after a refresh mid-test the running test is shown as running, not completed");
assert(await input.inputValue() === "http://127.0.0.1:4599/bad.html", "the running test's URL is shown after the refresh");
await page.getByText("Audit complete").waitFor({ timeout: 600000 });
assert(auditPosts.length === 0, "no duplicate audit job was started by the refresh");
assert(await dl.isEnabled(), "download enabled after report");
assert(await page.getByText("http://127.0.0.1:4599/bad.html").first().isVisible(), "preview shows submitted URL");
const single = page.locator("#panel-single [data-testid=simple-report]");
for (const k of ["Testing Summary", "Total issues"]) assert(await single.getByText(k, { exact: true }).first().isVisible(), `single page summary shows "${k}"`);
const singleRc = await checkSimpleReport(page, single, assert, "single page report");
assert(singleRc.problems > 0, `the known-bad fixture page shows its problems (${singleRc.problems})`);
// no "Full technical details" panel and no "Testing limitations & scoring method" section in the single page report
assert(await single.getByText(/Full technical details/).count() === 0, "single page report has no Full technical details section");
assert(await page.getByText(/Testing limitations|Scoring methodology/i).count() === 0, "no Testing limitations & scoring method section");
await page.screenshot({ path: path.join(out, "ui-report-desktop.png"), fullPage: false });
const [download] = await Promise.all([page.waitForEvent("download"), dl.click()]);
const file = path.join(out, download.suggestedFilename());
await download.saveAs(file);
assert(/^Website_QA_Report_\d{4}-\d{2}-\d{2}\.docx$/.test(download.suggestedFilename()), `download filename ${download.suggestedFilename()}`);
const head = fs.readFileSync(file).subarray(0, 2).toString();
assert(head === "PK", "downloaded file is a ZIP-based .docx");
// API response must not contain secrets
const id = await page.evaluate(() => performance.getEntriesByType("resource").map((e) => e.name).find((n) => /\/api\/audit\/[0-9a-f-]{36}$/.test(n)));
const body = await (await fetch(id)).text();
assert(!/sk-ant-[A-Za-z0-9]|AIza[0-9A-Za-z_-]{20}|x-api-key/.test(body), "no secrets in API response");
// refresh after the test finished: the initial screen, without the old report or URL
await page.reload();
await page.getByText("Results will appear here after you start a test.").waitFor({ timeout: 15000 });
assert(await page.locator("#panel-single [data-testid=simple-report]").count() === 0 && await input.inputValue() === "" && await dl.isDisabled(), "after a refresh the single page screen is reset (no old report, empty URL, download disabled)");

// Full Website Testing: Fast Website Scan (default mode) of 2 of the 3 fixture pages, then Deep Testing on 1 selected page
await page.locator("#panel-single").getByRole("tab", { name: "Full Website Testing" }).click();
const site = page.locator("#panel-site");
assert(await site.getByRole("radio", { name: /Fast Website Scan/ }).isChecked(), "Fast Website Scan is the default mode");
assert(await page.locator("#site-count").inputValue() === "all", "All discovered URLs is the default page selection");
const siteInput = page.getByPlaceholder("Enter website URL here...");
await siteInput.fill("http://127.0.0.1:4599/bad.html");
const countOptions = await page.locator("#site-count option").allTextContents();
assert(JSON.stringify(countOptions) === JSON.stringify(["25 pages", "50 pages", "100 pages", "250 pages", "All discovered URLs"]), `Pages to test offers only the fixed counts, no custom page count (${countOptions.join(", ")})`);
assert(await page.locator("#site-custom").count() === 0, "no custom page count input");
await page.locator("#site-count").selectOption("25");
await page.getByRole("button", { name: "Start Full Website Testing" }).click();
await site.getByTestId("phase").filter({ hasText: /^Completed/ }).waitFor({ timeout: 300000 });
assert(await site.getByTestId("progress-panel").getByText("Website testing finished").isVisible(), "progress panel shows the finished test");
assert(await page.locator("#page-select option").count() === 4, "page selector: All Pages + the 3 tested pages");
assert(await page.getByText("Page-wise results").isVisible(), "website report shows the page-wise results");
assert(await site.getByRole("link", { name: /JSON/ }).count() === 0, "no JSON download anywhere in the website report");
assert(await site.getByRole("link", { name: /Download Selected Pages|Download All Website Reports/ }).count() === 0 && await site.locator("tbody input[type=checkbox]").count() === 0, "no bulk download buttons or download-selection checkboxes");
await page.screenshot({ path: path.join(out, "ui-site-fast-report.png"), fullPage: false });
await site.getByRole("button", { name: "View Report" }).first().click();
await site.getByTestId("page-report").getByText(/Fast Website Scan: UI\/UX, page speed/).waitFor({ timeout: 30000 });
assert(true, "View Report opens that page's report (Fast Scan level explained)");
await site.getByRole("button", { name: "← All Pages" }).click();
await site.getByText(/^Deep Testing \(browser checks/).click();
const deepBox = site.locator('section[aria-labelledby="deep-title"]');
await deepBox.getByRole("checkbox").first().check();
await deepBox.getByRole("button", { name: "Start Deep Testing (1 page)" }).click();
await site.getByRole("button", { name: "Cancel Deep Testing" }).waitFor({ timeout: 60000 });
assert(true, "Deep Testing started from the selected page, with a cancel button");
await site.getByRole("heading", { name: "Deep Testing finished" }).waitFor({ timeout: 600000 });
assert(await site.getByRole("tab", { name: /Deep Testing — 1 selected page/ }).getAttribute("aria-selected") === "true", "Deep Testing results shown on their own level tab");
const [siteDl] = await Promise.all([page.waitForEvent("download"), site.getByRole("link", { name: "Download Website Summary (Word)" }).click()]);
assert(/^Website_QA_Full_Report_\d{4}-\d{2}-\d{2}\.docx$/.test(siteDl.suggestedFilename()), `website Word filename ${siteDl.suggestedFilename()}`);
await siteDl.saveAs(path.join(out, siteDl.suggestedFilename()));
await page.screenshot({ path: path.join(out, "ui-site-report.png"), fullPage: false });
// refresh after the test finished: the initial screen, without the old report or URL, and no saved reports list
await page.reload();
await page.getByText("Results will appear here after you start a test.").waitFor({ timeout: 15000 });
assert(await singleTab.getAttribute("aria-selected") === "true", "after reload the initial screen (Single Page Testing tab) is shown");
await siteTab.click();
assert(await site.getByText("Results will appear here after you start a full website test.").isVisible() && await site.getByText("Page-wise results").count() === 0 && await siteInput.inputValue() === "", "after reload the website screen is reset (no old report, empty URL)");
assert(await page.getByText(/Saved reports/i).count() === 0, "no saved reports list in the interface");

const m = await browser.newPage({ viewport: { width: 375, height: 812 }, isMobile: true });
await m.goto(base);
const sw = await m.evaluate(() => document.documentElement.scrollWidth);
assert(sw <= 375, `app has no horizontal overflow on mobile (scrollWidth ${sw})`);
await m.locator("#panel-single").getByRole("tab", { name: "Full Website Testing" }).click();
const sw2 = await m.evaluate(() => document.documentElement.scrollWidth);
assert(sw2 <= 375, `Full Website Testing tab has no horizontal overflow on mobile (scrollWidth ${sw2})`);
await m.screenshot({ path: path.join(out, "ui-mobile.png") });
await browser.close();
console.log("All UI checks passed. Report saved to", file);
