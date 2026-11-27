import { fail, makeCategory, notTested, pass, trunc } from "../common";
import type { Raw } from "../collect";
import type { Category } from "../types";

/** H1 testing: exactly one H1 tag (with text) passes; no H1 or 2+ H1 tags fail. */
export function h1Category(raw: Raw): { cat: Category; list: { text: string; visible: boolean }[] } {
  const dom = raw.dom;
  if (!dom) return { cat: makeCategory("h1", [notTested("H1 exists", raw.domError || "The page could not be rendered.")]), list: [] };
  const h1s = dom.headings.filter((h) => h.level === 1);
  const list = h1s.map((h) => ({ text: h.text, visible: h.visible }));
  const withText = h1s.filter((h) => h.text.trim());
  const check = withText.length && h1s.length > 1
    ? fail("H1 exists", "High", `${h1s.length} H1 tags found on the page.`, "browser", {
      actual: String(h1s.length),
      evidence: h1s.map((h, i) => `H1 ${i + 1}: ${h.text.trim() ? `"${trunc(h.text.trim(), 80)}"` : "(empty)"}`).join("\n"),
      recommendation: "Remove the extra H1 heading(s) and keep only one H1 heading on the page.",
    })
    : withText.length
    ? pass("H1 exists", "H1 tag is present.", "browser", { actual: withText.map((h) => `"${trunc(h.text, 80)}"`).join("; ") })
    : fail("H1 exists", "High", "The page has no main heading (H1).", "browser", {
      evidence: h1s.length ? `${h1s.length} <h1> element(s) found, but all are empty: ${h1s.map((h) => h.sel).join(", ")}` : "No <h1> element found on the page.",
      recommendation: "Add one main heading to the page.",
    });
  return { cat: makeCategory("h1", [check]), list };
}
