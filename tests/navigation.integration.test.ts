/**
 * Page readiness and independent category execution (real engine + Chromium against the local fixture site).
 * The readiness limit is shortened for the test so a page that is too slow can be simulated quickly.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Server } from "node:http";
import type { AuditReport } from "@/lib/audit/types";

process.env.ALLOW_PRIVATE_NETWORK_FOR_TESTING = "true";
process.env.BROWSER_PAGE_READY_SECONDS = "8";
process.env.BROWSER_RESPONSE_SECONDS = "5";

let server: Server;
let runAudit: typeof import("@/lib/audit/engine").runAudit;
let renderReport: typeof import("@/lib/report/docx").renderReport;
let singlePageModel: typeof import("@/lib/report/docx").singlePageModel;
const BASE = "http://127.0.0.1:4615";
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "qa-nav-"));

beforeAll(async () => {
  const { start } = await import("./fixtures/server.mjs");
  server = await start(4615);
  ({ runAudit } = await import("@/lib/audit/engine"));
  ({ renderReport, singlePageModel } = await import("@/lib/report/docx"));
}, 60000);
afterAll(() => server?.close());

const status = (r: AuditReport, id: string) => r.categories.find((c) => c.id === id)!.status;
const checks = (r: AuditReport, id: string) => r.categories.find((c) => c.id === id)!.checks;
const TESTED = (s: string) => s === "PASS" || s === "FAIL" || s === "WARNING";
/** Every reason shown to the user is plain language: no Playwright call logs. */
const plainReasons = (r: AuditReport) => JSON.stringify(r).match(/page\.goto|Call log|waiting until/g) ?? [];

describe("page readiness", () => {
  it("a normally loading page: every category is attempted and every screen size is rendered", async () => {
    const r = await runAudit(`${BASE}/good.html`, tmp(), () => {});
    for (const id of ["seo", "h1", "images", "spelling", "performance", "mobile"]) expect(TESTED(status(r, id)), id).toBe(true);
    expect(r.limitations.notTested.filter((x) => /NOT rendered/.test(x))).toEqual([]);
  }, 300000);

  it("a slow server and a slow render-blocking script within the limit: rendered, and the measured load time includes the wait", async () => {
    const r = await runAudit(`${BASE}/slow/page.html?html=1500&block=2500`, tmp(), () => {});
    expect(r.status).toBe("COMPLETED");
    expect(status(r, "h1")).toBe("PASS");
    const speeds = checks(r, "performance").filter((c) => /Speed$/.test(c.name));
    expect(speeds).toHaveLength(3);
    // real measurements: the page cannot load faster than its slow HTML + blocking script (~4 s)
    for (const s of speeds) expect(Number(s.evidence?.match(/(\d+) ms/)?.[1])).toBeGreaterThanOrEqual(3500);
  }, 300000);

  it("delayed third-party files (async script, image) do not stop the page from being tested", async () => {
    const t0 = Date.now();
    const r = await runAudit(`${BASE}/slow/page.html?third=6000`, tmp(), () => {});
    expect(r.status).toBe("COMPLETED");
    for (const id of ["h1", "images", "spelling", "mobile", "performance"]) expect(TESTED(status(r, id)), id).toBe(true);
    expect(Date.now() - t0).toBeLessThan(240000); // bounded waits, never indefinite
  }, 300000);

  it("a page too slow to become ready: other screen sizes are still attempted, content checks use the page HTML, reasons are plain", async () => {
    const r = await runAudit(`${BASE}/slow/page.html?block=30000`, tmp(), () => {});
    expect(r.status).toBe("PARTIAL");
    // H1, image alt text and spelling are real results from the page HTML (never invented)
    expect(checks(r, "h1").map((c) => c.status)).toEqual(["PASS"]);
    expect(checks(r, "images")[0].status).toBe("FAIL");
    expect(r.spellingRows.map((s) => s.incorrect)).toContain("recieve");
    expect(r.limitations.tested.join(" ")).toMatch(/checked in the page HTML/);
    // each screen size was its own attempt (not "skipped because desktop failed"), and is honestly NOT TESTED
    const vpLines = r.limitations.notTested.filter((x) => /^(Mobile|Tablet|Desktop) [\d ×]+: NOT rendered/.test(x));
    expect(vpLines).toHaveLength(5);
    for (const l of vpLines) expect(l).toMatch(/did not finish loading within 8 seconds/);
    expect(status(r, "performance")).toBe("NOT TESTED"); // never an invented speed
    expect(status(r, "uiux")).toBe("NOT TESTED");
    expect(plainReasons(r)).toEqual([]);
    // the Word report shows the confirmed content issues and stays within the page limit
    const doc = await renderReport(singlePageModel(r));
    expect(doc.pages).toBeLessThanOrEqual(5);
    expect(doc.errors).toBeGreaterThan(0);
  }, 300000);

  it("an unreachable website: reported as not reachable, no screen size is attempted, nothing is invented", async () => {
    const r = await runAudit("http://127.0.0.1:1/", tmp(), () => {});
    expect(r.status).toBe("FAILED");
    for (const id of ["h1", "images", "spelling", "performance", "mobile", "uiux"]) expect(status(r, id), id).toBe("NOT TESTED");
    expect(r.limitations.notTested.join(" ")).toMatch(/refused the connection|could not be opened/);
    expect(plainReasons(r)).toEqual([]);
  }, 120000);

  it("a redirect: the final page is tested in full", async () => {
    const r = await runAudit(`${BASE}/redirect`, tmp(), () => {});
    expect(r.finalUrl).toBe(`${BASE}/good.html`);
    expect(r.status).toBe("COMPLETED");
    for (const id of ["h1", "images", "spelling", "performance", "mobile"]) expect(TESTED(status(r, id)), id).toBe(true);
  }, 300000);
});
