/**
 * Full Website Testing report navigation: View Report → browser Back returns to the same dashboard (nothing re-tested),
 * moving between page reports with Back/Forward, refreshing a page report, "← All Pages", starting a new test, and a new tab
 * starting fresh. Run against a server started with ALLOW_PRIVATE_NETWORK_FOR_TESTING=true and the fixture server on :4599:
 *   node tests/e2e/report-navigation.mjs http://localhost:3100
 */
import { chromium } from "playwright-core";

const base = process.argv[2] || "http://localhost:3100";
const fixture = process.env.FIXTURE_URL || "http://127.0.0.1:4599";
let checks = 0;
const assert = (c, m) => { if (!c) { console.error("FAIL:", m); process.exit(1); } checks++; console.log("ok -", m); };

const browser = await chromium.launch();
const ctx = await browser.newContext({ viewport: { width: 1366, height: 900 } });
const page = await ctx.newPage();
const posts = [];
page.on("request", (r) => { if (r.method() === "POST" && /\/api\/site(\/[^/]+\/(deep|retry|resume))?$/.test(r.url())) posts.push(r.url()); });
await fetch(`${fixture}/shop-control/heal`, { method: "POST" });
await page.goto(base);
const site = page.locator("#panel-site");
const report = site.getByTestId("page-report");
const viewButtons = () => site.getByRole("button", { name: "View Report" }).filter({ visible: true });
const dashboard = () => site.locator("section[aria-live]").innerText();
const reportTitle = async () => { await report.locator("section[data-section]").first().waitFor({ timeout: 30000 }); return report.locator("h3").first().innerText(); };
const atDashboard = async (snap, label) => {
  await site.getByText("Page-wise results").first().waitFor({ timeout: 30000 });
  assert(await report.count() === 0, `${label}: the dashboard is shown (no page report)`);
  assert(await site.getByRole("tab", { name: /Deep Testing — 2 selected page/ }).getAttribute("aria-selected") === "true", `${label}: still on the Deep Testing level`);
  assert(await dashboard() === snap, `${label}: the dashboard is exactly as before (statuses, issue counts, URLs)`);
  assert(new URL(page.url()).search === "", `${label}: the dashboard URL is the plain tool URL`);
};

// ---- 1. a Full Website Deep Test: Fast Scan of the shop pages, then Deep Testing on 2 of them
await page.locator("#panel-single").getByRole("tab", { name: "Full Website Testing" }).click();
await page.getByPlaceholder("Enter website URL here...").fill(`${fixture}/shop/`);
await page.locator("#site-count").selectOption("25");
await page.getByRole("button", { name: "Start Full Website Testing" }).click();
await site.getByTestId("phase").filter({ hasText: /^Completed/ }).waitFor({ timeout: 300000 });
await site.getByText(/^Deep Testing \(browser checks/).click();
const deepBox = site.locator('section[aria-labelledby="deep-title"]');
await deepBox.getByRole("checkbox").nth(0).check();
await deepBox.getByRole("checkbox").nth(1).check();
await deepBox.getByRole("button", { name: "Start Deep Testing (2 pages)" }).click();
await site.getByRole("heading", { name: "Deep Testing finished" }).waitFor({ timeout: 600000 });
await site.getByText("Page-wise results").first().waitFor({ timeout: 30000 });
const snap = await dashboard();
const jobsStarted = posts.length;
assert(jobsStarted === 2 && await viewButtons().count() >= 2, "Deep Test finished: dashboard with View Report buttons");

// ---- 2-4. View Report for the first URL, browser Back → the same dashboard
await viewButtons().first().click();
const first = await reportTitle();
assert(/[?&]page=\d+/.test(page.url()) && /level=deep/.test(page.url()), `View Report opens the page report with its own URL (${new URL(page.url()).search})`);
await page.goBack();
await atDashboard(snap, "Back from the first report");

// ---- 5-6. View Report for a second URL, Back
await viewButtons().nth(1).click();
const second = await reportTitle();
const secondNo = new URL(page.url()).searchParams.get("page");
assert(second !== first, `the second View Report opens another page (${second})`);
await page.goBack();
await atDashboard(snap, "Back from the second report");

// ---- 7. move between page reports; Back / Forward walk through them
await viewButtons().first().click();
assert(await reportTitle() === first, "first report opened again without re-testing");
await page.locator("#page-select").selectOption(secondNo);
assert(await reportTitle() === second, "switched to the second report from the page selector");
await page.goBack();
assert(await reportTitle() === first, "Back returns to the first report");
await page.goForward();
assert(await reportTitle() === second, "Forward returns to the second report");
await report.getByRole("button", { name: "← All Pages" }).click();
await atDashboard(snap, "\"← All Pages\" button");
await page.goBack();
assert(await reportTitle() === second, "Back after \"← All Pages\" returns to the report");

// ---- 8. refresh a page report; then Back to the dashboard
await page.reload();
assert(await reportTitle() === second, "refreshing a page report shows the same report");
assert(await site.getByRole("tab", { name: /Deep Testing — 2 selected page/ }).getAttribute("aria-selected") === "true", "the refreshed report keeps the Deep Testing level");
const reportUrl = page.url();
await page.goBack(); // to the first report (entry from before the refresh)
assert(await reportTitle() === first, "Back after the refresh returns to the previous report");
await page.goBack();
await atDashboard(snap, "Back to the dashboard after a refreshed report");
const direct = await ctx.newPage();
await direct.goto(reportUrl);
await direct.locator("#panel-site [data-testid=page-report] section[data-section]").first().waitFor({ timeout: 30000 });
assert(await direct.locator("#panel-site [data-testid=page-report] h3").first().innerText() === second, "a page report URL opened directly shows that report");
await direct.close();
assert(posts.length === jobsStarted, "no test was started again by any of the navigation");

// ---- 9. start a new test normally
await site.getByRole("button", { name: "Start a new website test" }).click();
await page.getByPlaceholder("Enter website URL here...").fill("http://localhost:4599/good.html");
await page.locator("#site-count").selectOption("25");
await page.getByRole("button", { name: "Start Full Website Testing" }).click();
await site.getByTestId("phase").filter({ hasText: /^Completed/ }).waitFor({ timeout: 300000 });
await site.getByText("Page-wise results").first().waitFor({ timeout: 30000 });
const fresh = await dashboard();
assert(fresh.includes("Website: http://localhost:4599/good.html") && !fresh.includes("/shop") && new URL(page.url()).search === "", "a new test runs normally and shows only its own results");
await viewButtons().first().click();
await reportTitle();
await page.goBack();
assert(await dashboard() === fresh, "Back from the new test's report returns to the new test's dashboard");

// ---- 10. a new tab starts with a clean dashboard
const tab = await ctx.newPage();
await tab.goto(base);
await tab.getByText("Results will appear here after you start a test.").waitFor({ timeout: 15000 });
await tab.waitForTimeout(1500);
await tab.locator("#panel-single").getByRole("tab", { name: "Full Website Testing" }).click();
const t = tab.locator("#panel-site");
assert(await t.getByText("Results will appear here after you start a full website test.").isVisible() && await t.getByTestId("phase").count() === 0 && await tab.getByPlaceholder("Enter website URL here...").inputValue() === "", "a new tab starts with a clean dashboard");

await browser.close();
console.log(`All ${checks} report navigation checks passed.`);
