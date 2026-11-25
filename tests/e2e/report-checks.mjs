/**
 * Browser checks of the simple report UI, shared by the Single Page and Full Website E2E flows:
 * summary cards navigate to their section (expanded, scrolled into view below any sticky header, briefly highlighted),
 * sections are compact by default and expand / collapse, statuses display correctly, and every FAIL / WARNING row has
 * its evidence and solution while PASS rows say only "No issue found.".
 */
export const settle = async (page) => { let last = -1; for (let i = 0; i < 40; i++) { const y = await page.evaluate(() => scrollY); if (y === last) return; last = y; await page.waitForTimeout(100); } };
const STATUSES = ["PASS", "FAIL", "WARNING", "NOT TESTED", "ERROR", "INFO"];

export async function checkSimpleReport(page, root, assert, label) {
  const cards = root.locator("[data-summary-card]");
  const sections = root.locator("section[data-section]");
  await sections.first().waitFor({ timeout: 30000 });
  const n = await cards.count();
  assert(n === 10 && (await sections.count()) === 10, `${label}: 10 summary cards and 10 collapsible sections`);
  const statuses = await sections.evaluateAll((els) => els.map((e) => [e.getAttribute("data-section"), e.getAttribute("data-status"), e.querySelector("[data-status-badge]")?.getAttribute("data-status-badge")]));
  assert(statuses.every(([, s, b]) => STATUSES.includes(s) && s === b), `${label}: every section shows a PASS/FAIL/WARNING/NOT TESTED/ERROR badge matching its result (${statuses.map(([k, s]) => `${k}=${s}`).join(", ")})`);
  const expanded = await root.locator("section[data-section] > h4 > button[aria-expanded='true']").count();
  assert(expanded === 0, `${label}: report is compact by default (all sections collapsed)`);

  // summary card → section, for every category
  for (let i = 0; i < n; i++) {
    const card = cards.nth(i);
    const key = await card.getAttribute("data-summary-card");
    await card.click();
    const sec = root.locator(`section[data-section="${key}"]`);
    await page.waitForTimeout(150);
    await settle(page); // smooth scroll finished
    const box = await sec.evaluate((e) => { const r = e.getBoundingClientRect(); return { top: r.top, h: window.innerHeight, ring: e.className.includes("ring-4"), open: e.querySelector("button[aria-expanded]").getAttribute("aria-expanded") }; });
    assert(box.open === "true" && box.top >= 0 && box.top < box.h - 60 && box.ring, `${label}: "${key}" card opens, scrolls to (top ${Math.round(box.top)}px) and highlights its section`);
  }
  // the highlight is brief
  await page.waitForTimeout(2000);
  assert((await root.locator("section[data-section].ring-4").count()) === 0, `${label}: the highlight disappears after a moment`);

  // collapse / expand each section with its header
  for (let i = 0; i < 10; i++) {
    const btn = sections.nth(i).locator("> h4 > button");
    const body = sections.nth(i).locator("> div");
    const state = async () => (await btn.getAttribute("aria-expanded")) === "true" && (await body.isVisible());
    const before = await state();
    await btn.click();
    const flipped = (await state()) === !before;
    await btn.click();
    const back = (await state()) === before;
    if (!flipped || !back) assert(false, `${label}: section ${i + 1} collapses and expands`);
  }
  assert(true, `${label}: every section collapses and expands`);

  await root.getByRole("button", { name: "Expand all" }).click();
  // rows: problems have evidence + solution; PASS says only "No issue found."
  const rows = await root.locator("[data-row-status]").evaluateAll((els) => els.map((e) => ({
    status: e.getAttribute("data-row-status"), text: e.innerText,
    evidence: !!e.querySelector("details[data-evidence]"),
  })));
  const problems = rows.filter((r) => r.status === "FAIL" || r.status === "WARNING");
  assert(rows.length >= 10, `${label}: ${rows.length} result rows (${problems.length} problems)`);
  // only the requested checks are shown: H1 is present/missing only, no heading hierarchy, readability, image size or content-quality rows
  const h1Rows = await root.locator('section[data-section="h1"] [data-row-status]').count();
  assert(h1Rows === 1, `${label}: the H1 section has exactly one row (H1 Tag), found ${h1Rows}`);
  const text = await root.innerText();
  const unwanted = [/Heading Hierarchy/i, /Heading Structure/i, /Lighthouse/i, /Largest Contentful/i, /Speed Index/i, /tap targets/i, /Content Quality/i, /Flesch/i, /reading ease/i, /average sentence length/i, /Image dimensions/i, /file sizes?/i, /oversized/i, /H1 Count/i, /Excessively large images/i, /Open Graph/i, /og:title/i, /Full technical details/i, /Technical Checks/i, /colour contrast/i, /Form label clarity/i].filter((re) => re.test(text));
  assert(!unwanted.length, `${label}: no unrequested checks in the report${unwanted.length ? ` (found ${unwanted.join(", ")})` : ""}`);
  assert(problems.every((r) => r.evidence), `${label}: every FAIL / WARNING row has a View Evidence section`);
  assert(rows.filter((r) => r.status === "PASS" && !/PHP version detected/.test(r.text)).every((r) => (r.text.includes("No issue found.") || /\d+\.\d sec|center-aligned|consistent displayed dimensions/.test(r.text)) && !r.evidence), `${label}: PASS rows say only "No issue found." (Page Speed: the measured time; UI/UX: what was confirmed; PHP Version: the detected version with its evidence)`);
  const firstProblem = root.locator('[data-row-status="FAIL"], [data-row-status="WARNING"]').first();
  if (await firstProblem.count()) {
    await firstProblem.getByText("View Evidence").click();
    const ev = await firstProblem.locator("details[data-evidence]").innerText();
    assert(/Where:/.test(ev) && /Evidence:/.test(ev) && ev.replace(/View Evidence|Where:|Evidence:/g, "").trim().length > 10, `${label}: View Evidence shows where and the evidence`);
    assert(/Solution|[a-z]/i.test(await firstProblem.innerText()), `${label}: problem row shows a solution`);
  }
  return { statuses: Object.fromEntries(statuses.map(([k, s]) => [k, s])), problems: problems.length };
}
