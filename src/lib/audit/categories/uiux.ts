import { chk, fail, makeCategory, notTested, pass, trunc, warn } from "../common";
import type { FormScan, ImageScan, LayoutIssue, Raw, ViewportResult } from "../collect";
import type { Category, Check, Severity } from "../types";

/** What the affected element is, in plain words, from its selector (e.g. "input#name" → "A form field"). */
function thing(i: LayoutIssue): string {
  const tag = i.element.split(/[#.\s[]/)[0].toLowerCase();
  if (tag === "a") return "A link";
  if (tag === "button" || /role=button/.test(i.element)) return "A button";
  if (["input", "select", "textarea"].includes(tag)) return /^Form/.test(i.section) ? "A form field" : "An input box";
  if (tag === "img") return "An image";
  if (tag === "iframe" || tag === "video") return "An embedded item";
  if (tag === "form") return "A form";
  return "Some content";
}

/** Each layout problem in one short sentence a website owner understands, with a simple fix. Details stay in the evidence. */
const PLAIN: Record<string, { say: (i: LayoutIssue) => string; fix: (i: LayoutIssue) => string }> = {
  "Horizontal overflow": { say: () => "The page is wider than the screen, so it scrolls sideways.", fix: () => "Make the page fit the screen width." },
  "Content cut off at screen edge": { say: (i) => `${thing(i)} is cut off at the edge of the screen.`, fix: () => "Make it fit inside the screen." },
  "Images beyond viewport": { say: () => "An image is wider than the screen.", fix: () => "Make the image fit the screen width." },
  "Overlapping text": { say: () => "Some text overlaps other text and is hard to read.", fix: () => "Move the overlapping text apart." },
  "Broken image": { say: () => "An image does not load.", fix: () => "Fix or replace the broken image." },
  "Image overflows container": { say: () => "An image sticks out of its box.", fix: () => "Make the image fit its box." },
  "Text clipping": { say: () => "Some text is cut off and cannot be fully read.", fix: () => "Give the text more room." },
  "Form exceeds viewport": { say: () => "A form is wider than the screen.", fix: () => "Make the form fit the screen width." },
  "Text readability": { say: () => "Some text is too small to read on this screen.", fix: () => "Make the text bigger." },
  "Responsive navigation": { say: () => "The menu is hidden and there is no menu button on this screen.", fix: () => "Add a visible menu button." },
  "Fixed element covering content": { say: () => "A bar that stays on screen covers part of the page.", fix: () => "Stop the bar from covering the page content." },
  "Overlapping elements": {
    say: (i) => `${thing(i)} is blocked by another element and cannot be clicked.`,
    fix: (i) => (/^Form/.test(i.section) ? "Fix the overlapping form elements." : "Move the covering element out of the way."),
  },
};

export function issueToCheck(i: LayoutIssue, vpLabel: string): Check {
  const sev: Severity = i.severity;
  const plain = PLAIN[i.type];
  return chk({ name: `${i.type} — ${vpLabel}`, status: sev === "Low" ? "WARNING" : "FAIL", severity: sev, basis: "browser",
    finding: plain ? plain.say(i) : "Part of the page does not display correctly.",
    evidence: [`Screen size: ${vpLabel}`, `Where on the page: ${i.section}`, `Details: ${i.desc} [${i.element}]`, ...(i.screenshot ? [] : ["No screenshot was captured for this issue."])].join("\n"),
    recommendation: plain ? plain.fix(i) : "Fix the layout of this part of the page.", why: "Visible layout problems make the site look broken.", benefit: "A cleaner, usable layout.",
    screenshots: i.screenshot ? [i.screenshot] : undefined });
}

/** "mobile" / "tablet" / "desktop" from a viewport label such as "Mobile 375 × 812". */
export const viewKind = (label: string) => label.split(" ")[0].toLowerCase();

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/**
 * What the form inspection saw at one screen size, in plain words (evidence for PASS / NOT APPLICABLE results). Only the
 * counts recorded by the browser are used; undefined for results saved before these counts were recorded.
 */
function formScanText(s: FormScan | undefined, measured: number): string | undefined {
  if (!s) return undefined;
  if (!s.total) return "No form was found in the page.";
  const skipped = ([
    [s.nav, "in the header, menu or a search box"], [s.hidden, "hidden (not visible on screen)"], [s.noFields, "without visible input fields"],
    [s.narrow, "too narrow to measure"], [s.inline, "with the button beside a field on the same row (e.g. a newsletter or search bar)"],
    [s.noButton, "without a visible button"], [s.repeated, "a repeated copy of a form already checked"],
  ] as [number, string][]).filter(([n]) => n).map(([n, t]) => `${n} ${t}`);
  return `${plural(s.total, "form")} found in the page; ${measured ? `${measured} measured` : "none has a submit button on its own row below its fields"}${skipped.length ? `. Not applicable: ${skipped.join("; ")}` : ""}.`;
}

/** The same text at several screen sizes is one line ("Mobile 320 × 568, Tablet 768 × 1024: …"). */
function perViewport(lines: { label: string; text?: string }[]): string[] {
  const by = new Map<string, string[]>();
  for (const l of lines) if (l.text) by.set(l.text, [...(by.get(l.text) || []), l.label]);
  return [...by].map(([text, labels]) => `${labels.join(", ")}: ${text}`);
}

/**
 * Form button alignment: one check per rendered viewport (mobile, tablet, desktop). Every visible form with fields and a
 * submit button on its own row is measured; the button must sit on the centre line of the form's field column.
 */
function buttonChecks(vps: ViewportResult[], page: string): Check[] {
  const name = "Form button alignment";
  const rendered = vps.filter((v) => v.rendered && v.formButtons);
  const notRendered = (v: ViewportResult) => `The page was not rendered at ${v.label}${v.error ? `: ${v.error}` : "."}`;
  if (rendered.length && rendered.every((v) => !v.formButtons!.items.length)) {
    const evidence = [
      ...perViewport(rendered.map((v) => ({ label: v.label, text: formScanText(v.formButtons!.seen, 0) }))),
      ...vps.filter((v) => !rendered.includes(v)).map(notRendered),
      "No screenshot: there is no qualifying form on this page to capture.",
    ];
    return [chk({ name, status: "NOT APPLICABLE", basis: "none", finding: "No visible form with a submit button on its own row on this page.", evidence: evidence.join("\n") })];
  }
  return vps.map((v) => {
    const label = `${name} — ${v.label}`;
    if (!v.rendered || !v.formButtons) return notTested(label, notRendered(v));
    const items = v.formButtons.items;
    const scan = formScanText(v.formButtons.seen, v.formButtons.forms);
    if (!items.length) return chk({ name: label, status: "NOT APPLICABLE", basis: "none", finding: `No form button to check at ${v.label}.`, evidence: scan ? `${v.label}: ${scan}` : undefined });
    const bad = items.filter((i) => !i.aligned);
    if (!bad.length) {
      // evidence of a pass: each measured button and how far it is from the centre of the form's fields
      const evidence = [...(scan ? [`${v.label}: ${scan}`] : []), ...items.map((b) => `${v.label} · ${b.form}: ${b.button} is centred (${b.bw >= b.fw * 0.9 ? "full-width button" : `${Math.abs(b.off)}px from the form's centre`})`)];
      return pass(label, `All ${items.length} form button(s) are center-aligned on ${v.label}.`, "browser", { evidence: evidence.join("\n") });
    }
    const kind = viewKind(v.label);
    return fail(label, "Medium", `Form button is not center-aligned on ${kind} (${v.label}).`, "browser", {
      evidence: bad.map((b) => `${page} · ${b.form} · ${v.label}: ${b.button} is ${Math.abs(b.off)}px ${b.off < 0 ? "left" : "right"} of the form's centre (button centre x=${b.btnCenter}px, form centre x=${b.formCenter}px)${b.screenshot ? "" : " — no screenshot was captured"}`).join("\n"),
      recommendation: `Center-align the form button on ${kind}.`, why: "An off-centre button looks broken next to a centred form.", benefit: "A consistent, finished-looking form.",
      screenshots: bad.map((b) => b.screenshot).filter((f): f is string => !!f),
    });
  });
}

/** What the image inspection saw on desktop, in plain words (evidence for PASS / NOT APPLICABLE results). */
function imageScanText(s: ImageScan | undefined, label: string): string | undefined {
  if (!s) return undefined;
  if (!s.total) return `${label}: No image was found in the page.`;
  const left = ([
    [s.chrome, "in the header, menu or footer"], [s.hidden, "hidden (not visible on screen)"],
    [s.small, "small icons or slides out of view (under 80 × 60 px)"], [s.noSrc, "without an image file"],
  ] as [number, string][]).filter(([n]) => n).map(([n, t]) => `${n} ${t}`);
  const compared = s.eligible
    ? `${plural(s.eligible, "content image")} compared; ${s.grouped ? `${s.grouped} belong to a gallery or grid` : "none of them form a set of 3 or more images with the same layout in one container"}`
    : "no content images were left to compare";
  return `${label}: ${plural(s.total, "image")} found in the page${left.length ? ` (left out: ${left.join("; ")})` : ""}; ${compared}.`;
}

/** Image size consistency: images of the same gallery / grid / carousel (desktop) must have the same displayed size. */
function imageCheck(desktop: ViewportResult, page: string): Check {
  const name = "Image size consistency";
  if (!desktop.rendered || !desktop.imageGroups) return notTested(name, desktop.error || "The page was not rendered on desktop.");
  const groups = desktop.imageGroups;
  const scan = imageScanText(desktop.imageScan, desktop.label);
  if (!groups.length) {
    return chk({ name, status: "NOT APPLICABLE", basis: "none", finding: "No image gallery or grid (3 or more similar images) on this page.",
      evidence: [...(scan ? [scan] : []), "No screenshot: there is no qualifying gallery or grid on this page to capture."].join("\n") });
  }
  const bad = groups.filter((g) => g.items.some((i) => i.odd));
  if (!bad.length) {
    // evidence of a pass: each gallery compared and the common displayed size of its images
    const evidence = [...(scan ? [scan] : []), ...groups.map((g) => `${desktop.label} · ${g.section} (${g.container}): ${g.total} images, all shown at about ${g.mw}×${g.mh}px`)];
    return pass(name, `Images in the same gallery have consistent displayed dimensions. ${groups.length} gallery/grid checked.`, "browser", { evidence: evidence.join("\n") });
  }
  const n = bad.reduce((s, g) => s + g.items.filter((i) => i.odd).length, 0);
  return warn(name, "Medium", `${n} image${n === 1 ? " is" : "s are"} a different size from the other images in the same gallery.`, "browser", {
    evidence: bad.flatMap((g) => [
      `${page} · ${g.section} (${g.container}): ${g.total} images, most are ${g.mw}×${g.mh}px${g.screenshot ? "" : " — no screenshot was captured"}`,
      ...g.items.filter((i) => i.odd).map((i) => `${trunc(i.src, 150)} — displayed ${i.w}×${i.h}px`),
    ]).join("\n"),
    recommendation: "Show all images in the gallery at the same size.",
    why: "Different-sized images in one gallery look uneven.", benefit: "A tidy, consistent gallery.",
    screenshots: bad.map((g) => g.screenshot).filter((f): f is string => !!f),
  });
}

/**
 * UI/UX covers the manual-testing requirements only: form button alignment (desktop, tablet, mobile) and image size
 * consistency within a gallery. Layout defects found while rendering are reported in Mobile / Tablet / Desktop View.
 */
export function uiuxCategory(raw: Raw, desktop: ViewportResult, viewports: ViewportResult[]): Category {
  if (!raw.dom || !desktop.rendered) return makeCategory("uiux", [notTested("UI/UX visual checks", desktop.error || raw.domError || "The page could not be rendered in a browser; visual checks require rendering.")]);
  const page = raw.fetch?.finalUrl || raw.submittedUrl;
  const vps = [...viewports.filter((v) => v !== desktop && v.w < 1000), desktop];
  return makeCategory("uiux", [...buttonChecks(vps, page), imageCheck(desktop, page)], "Form buttons checked at mobile, tablet and desktop sizes; gallery images checked on desktop.");
}
