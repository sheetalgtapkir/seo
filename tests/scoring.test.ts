import { describe, expect, it } from "vitest";
import { buildRecommendations, computeScore } from "@/lib/audit/scoring";
import { chk, makeCategory, pass, fail, warn, notTested } from "@/lib/audit/common";
import type { CategoryId } from "@/lib/audit/types";

const cat = (id: CategoryId, n = 4) => id === "performance" ? speed(["PASS", "PASS", "PASS"]) : makeCategory(id, Array.from({ length: n }, (_, i) => pass(`c${i}`, "ok", "browser")));
/** Page Speed: the three measured load times. */
const speed = (st: ("PASS" | "WARNING" | "FAIL" | "NOT TESTED")[]) => makeCategory("performance", ["Mobile Speed", "Tablet Speed", "Desktop Speed"].map((name, i) =>
  st[i] === "NOT TESTED" ? notTested(name, "not measured") : chk({ name, status: st[i], severity: st[i] === "FAIL" ? "High" : "Medium", basis: "measured", finding: "2.0 sec" })));

describe("scoring", () => {
  it("is unavailable without a measured page load time", () => {
    const cats = (["seo", "h1", "performance", "uiux", "mobile", "spelling", "content", "images"] as CategoryId[]).map((id) =>
      id === "performance" ? speed(["NOT TESTED", "NOT TESTED", "NOT TESTED"]) : cat(id));
    expect(computeScore(cats).overall).toBeNull();
    expect(computeScore(cats).message).toBe("Overall score unavailable — insufficient test data.");
  });
  it("scores Page Speed from its three load times and excludes NOT TESTED checks", () => {
    const cats = (["seo", "h1", "performance", "uiux", "mobile", "spelling", "content", "images"] as CategoryId[]).map((id) => cat(id));
    cats[0] = makeCategory("seo", [pass("a", "", "source"), fail("b", "High", "", "source"), warn("c", "Low", "", "source"), notTested("d", "")]);
    cats[2] = speed(["FAIL", "WARNING", "PASS"]);
    const s = computeScore(cats);
    expect(cats[0].score).toBe(50); // (1 + 0 + 0.5) / 3
    expect(cats[2].score).toBe(42); // (0 + 0.25 + 1) / 3
    expect(s.overall).not.toBeNull();
    // one measured time is enough for Page Speed to count
    cats[2] = speed(["PASS", "NOT TESTED", "NOT TESTED"]);
    expect(computeScore(cats).categoryScores.find((r) => r.name === "Page Speed")).toMatchObject({ score: 100, included: true });
  });
  it("does not score the informational PHP Version category", () => {
    const cats = (["seo", "h1", "performance", "uiux", "mobile", "spelling", "content", "images", "php"] as CategoryId[]).map((id) =>
      id === "php" ? makeCategory(id, [warn("PHP version detection", "Informational", "unknown", "network")]) : cat(id));
    const s = computeScore(cats);
    expect(s.categoryScores.map((r) => r.name)).not.toContain("PHP Version");
    expect(s.message).not.toContain("PHP");
    expect(s.overall).not.toBeNull();
  });
  it("has no Technical Checks weight", () => {
    const cats = (["seo", "h1", "performance", "uiux", "mobile", "spelling", "images", "php"] as CategoryId[]).map((id) => cat(id));
    const s = computeScore(cats);
    expect(s.categoryScores.map((r) => r.name)).not.toContain("Technical Checks");
    expect(s.message).toContain("covering 100% of the weighting");
  });
  it("scores UI/UX from its requirement checks and ignores a not-applicable UI/UX in the coverage", () => {
    const base = (["seo", "performance", "mobile", "spelling", "images", "h1"] as CategoryId[]).map((id) => cat(id, id === "images" || id === "h1" ? 1 : 4));
    const one = computeScore([...base, makeCategory("uiux", [fail("Form button alignment — Mobile 375 × 812", "Medium", "off", "browser")])]);
    expect(one.categoryScores.find((r) => r.name === "UI/UX")).toMatchObject({ score: 25, included: true });
    // no forms and no galleries: UI/UX is not applicable and must not make the overall score unavailable
    const na = computeScore([...base, makeCategory("uiux", [chk({ name: "Form button alignment", status: "NOT APPLICABLE", basis: "none", finding: "No forms." })])]);
    expect(na.overall).not.toBeNull();
    expect(na.categoryScores.find((r) => r.name === "UI/UX")).toMatchObject({ included: false, reason: "not applicable on this page" });
  });
  it("derives recommendations only from FAIL/WARNING checks", () => {
    const c = makeCategory("seo", [pass("ok", "", "source", { recommendation: "nothing" }), fail("Title", "High", "missing", "source", { recommendation: "Add a title", why: "w", benefit: "b" })]);
    const recs = buildRecommendations([c]);
    expect(recs).toHaveLength(1);
    expect(recs[0]).toMatchObject({ group: "B. High-priority improvements", action: "Add a title" });
  });
});
