import { fail, makeCategory, notTested, pass, trunc } from "../common";
import type { Raw } from "../collect";
import type { Category } from "../types";

/** H1 testing checks one thing only: is an H1 tag (with text) present on the page? */
export function h1Category(raw: Raw): { cat: Category; list: { text: string; visible: boolean }[] } {
  const dom = raw.dom;
  if (!dom) return { cat: makeCategory("h1", [notTested("H1 exists", raw.domError || "The page could not be rendered.")]), list: [] };
  const h1s = dom.headings.filter((h) => h.level === 1);
  const list = h1s.map((h) => ({ text: h.text, visible: h.visible }));
  const withText = h1s.filter((h) => h.text.trim());
  const check = withText.length
    ? pass("H1 exists", "H1 tag is present.", "browser", { actual: withText.map((h) => `"${trunc(h.text, 80)}"`).join("; ") })
    : fail("H1 exists", "High", "The page has no main heading (H1).", "browser", {
      evidence: h1s.length ? `${h1s.length} <h1> element(s) found, but all are empty: ${h1s.map((h) => h.sel).join(", ")}` : "No <h1> element found on the page.",
      recommendation: "Add one main heading to the page.",
    });
  return { cat: makeCategory("h1", [check]), list };
}
