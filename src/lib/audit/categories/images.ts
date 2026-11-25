import { fail, makeCategory, notTested, pass } from "../common";
import type { Raw } from "../collect";
import type { Category, ImageRow } from "../types";

const NOT_INSPECTED = "Not generated — image content was not inspected. Write a short description of what the image shows or does.";

/** Image testing checks one thing only: does every image have an alt attribute? Rows list the images missing one. */
export function imageCategory(raw: Raw): { cat: Category; rows: ImageRow[]; total: number } {
  const dom = raw.dom;
  if (!dom) return { cat: makeCategory("images", [notTested("Images with missing alt attribute", raw.domError || "Page not rendered.")]), rows: [], total: 0 };
  // de-duplicate identical images (e.g. carousel clones) by src + alt
  const groups = new Map<string, (typeof dom.images)[number] & { count: number }>();
  for (const im of dom.images) {
    const k = `${im.src}|${im.hasAlt ? im.alt : "\u0000"}`;
    const g = groups.get(k);
    if (g) g.count++; else groups.set(k, { ...im, count: 1 });
  }
  const imgs = [...groups.values()];
  const total = imgs.length;
  if (!total) return { cat: makeCategory("images", [pass("Images with missing alt attribute", "No images on this page.", "browser")]), rows: [], total };
  const rows: ImageRow[] = imgs.filter((im) => !im.hasAlt).map((im, i) => {
    const decorative = im.role === "presentation" || im.role === "none" || im.ariaHidden;
    return { no: i + 1, url: im.src.startsWith("data:") ? "(inline data URI)" : im.src, alt: "(missing)", status: "FAIL",
      issue: "Missing alt attribute" + (im.count > 1 ? ` (appears ${im.count} times)` : ""), suggested: decorative ? 'alt=""' : NOT_INSPECTED };
  });
  const check = rows.length
    ? fail("Images with missing alt attribute", "High", `${rows.length} image${rows.length === 1 ? " has" : "s have"} no description (alt text).`, "browser", { evidence: rows.map((r) => r.url).join("\n"), recommendation: "Add a short description (alt text) to these images." })
    : pass("Images with missing alt attribute", `All ${total} images have alt text.`, "browser");
  return { cat: makeCategory("images", [check], `${total} unique image(s) inspected.`), rows, total };
}
