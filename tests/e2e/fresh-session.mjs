/**
 * Fresh start in every new tab: test Website A, close the tab, open the app in a new tab (same browser: cookies and
 * localStorage are kept, sessionStorage is not), check the screen is completely empty, then test Website B and check only
 * Website B's results appear. Done for Single Page Testing and Full Website Testing.
 * Run against a server started with ALLOW_PRIVATE_NETWORK_FOR_TESTING=true and the fixture server on :4599:
 *   node tests/e2e/fresh-session.mjs http://localhost:3100
 */
import { chromium } from "playwright-core";

const base = process.argv[2] || "http://localhost:3100";
const A_SINGLE = "http://127.0.0.1:4599/bad.html";
const B_SINGLE = "http://127.0.0.1:4599/good.html";
const A_SITE = "http://127.0.0.1:4599/shop/";
const B_SITE = "http://localhost:4599/good.html"; // different host, so no page of Website A can belong to Website B
let checks = 0;
const assert = (c, m) => { if (!c) { console.error("FAIL:", m); process.exit(1); } checks++; console.log("ok -", m); };

const browser = await chromium.launch();
const ctx = await browser.newContext({ viewport: { width: 1366, height: 900 } });

/** The whole app must look brand new: both panels empty, no report, no URL, no job, no saved reports. */
async function assertFresh(page, label) {
  await page.getByText("Results will appear here after you start a test.").waitFor({ timeout: 15000 });
  await page.waitForTimeout(1500); // give any (unwanted) restore time to happen
  const single = page.locator("#panel-single");
  assert(await page.getByRole("tab", { name: "Single Page Testing" }).first().getAttribute("aria-selected") === "true", `${label}: opens on the initial Single Page Testing screen`);
  assert(await page.getByPlaceholder("Enter webpage URL here...").inputValue() === "", `${label}: single page URL input is empty`);
  assert(await single.getByTestId("simple-report").count() === 0 && await page.getByText("Audit complete").count() === 0, `${label}: no previous single page report`);
  assert(await page.getByRole("button", { name: "Download Word Report" }).isDisabled(), `${label}: no downloadable previous report`);
  await page.locator("#panel-single").getByRole("tab", { name: "Full Website Testing" }).click();
  const site = page.locator("#panel-site");
  assert(await page.getByPlaceholder("Enter website URL here...").inputValue() === "", `${label}: website URL input is empty`);
  assert(await site.getByText("Results will appear here after you start a full website test.").isVisible(), `${label}: empty website testing screen`);
  assert(await site.getByTestId("phase").count() === 0 && await site.getByTestId("progress-panel").count() === 0 && await site.getByText("Page-wise results").count() === 0, `${label}: no previous website job, progress or report`);
  assert(await page.getByText(/Saved reports|report history/i).count() === 0, `${label}: no saved reports list or history`);
  const text = await page.locator("main").innerText();
  assert(!text.includes("127.0.0.1") && !text.includes("localhost:4599"), `${label}: no previous URL anywhere on the screen`);
  const storage = await page.evaluate(() => ({ session: Object.keys(sessionStorage), local: Object.keys(localStorage).filter((k) => k.startsWith("qa.")) }));
  assert(storage.session.length === 0 && storage.local.length === 0, `${label}: no job reference kept in the browser (${JSON.stringify(storage)})`);
  await page.locator("#panel-site").getByRole("tab", { name: "Single Page Testing" }).click();
}

async function singleTest(page, url) {
  await page.getByPlaceholder("Enter webpage URL here...").fill(url);
  await page.getByRole("button", { name: "Start Testing" }).click();
  await page.getByText("Audit complete").waitFor({ timeout: 600000 });
}

async function siteTest(page, url) {
  await page.locator("#panel-single").getByRole("tab", { name: "Full Website Testing" }).click();
  await page.getByPlaceholder("Enter website URL here...").fill(url);
  await page.locator("#site-count").selectOption("25");
  await page.getByRole("button", { name: "Start Full Website Testing" }).click();
  await page.locator("#panel-site").getByTestId("phase").filter({ hasText: /^Completed/ }).waitFor({ timeout: 300000 });
}

// ---------------- Single Page Testing
let page = await ctx.newPage();
await page.goto(base);
await assertFresh(page, "first open");
await singleTest(page, A_SINGLE);
assert(await page.locator("#panel-single").getByText(A_SINGLE).first().isVisible(), "Website A single page report is shown in the open tab");
await page.close(); // close the tab completely
page = await ctx.newPage();
await page.goto(base);
await assertFresh(page, "new tab after single page test A");
await singleTest(page, B_SINGLE);
const singleText = await page.locator("#panel-single").innerText();
assert(singleText.includes(B_SINGLE) && !singleText.includes(A_SINGLE), "only Website B single page results appear");

// ---------------- Full Website Testing
await page.close();
page = await ctx.newPage();
await page.goto(base);
await assertFresh(page, "new tab after single page test B");
await siteTest(page, A_SITE);
assert((await page.locator("#panel-site").innerText()).includes(`Website: ${A_SITE}`), "Website A full website report is shown in the open tab");
await page.close();
page = await ctx.newPage();
await page.goto(base);
await assertFresh(page, "new tab after full website test A");
await siteTest(page, B_SITE);
const siteText = await page.locator("#panel-site").innerText();
const options = await page.locator("#page-select option").allInnerTexts();
assert(siteText.includes(`Website: ${B_SITE}`) && !siteText.includes("127.0.0.1") && !siteText.includes("/shop"), "only Website B full website results appear");
assert(options.length >= 2 && !options.some((o) => /shop|127\.0\.0\.1/i.test(o)), `the page list holds Website B pages only (${options.length - 1} page(s))`);

await page.close();
page = await ctx.newPage();
await page.goto(base);
await assertFresh(page, "new tab after full website test B");
await browser.close();
console.log(`All ${checks} fresh-session checks passed.`);
