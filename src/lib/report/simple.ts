/**
 * Simple report: the client-facing presentation of an audit report (shared by the UI, the page Word report and the page
 * JSON export; no server-only imports).
 *
 * It never re-tests and never changes a result. It only presents the engine's checks more simply:
 *  - related checks are grouped into the few key checks a website owner cares about (e.g. the canonical checks become
 *    one "Canonical URL" row whose evidence lists each problem); a group takes the worst status of its checks;
 *  - checks outside the key list are shown only when they found a problem (FAIL / WARNING) — never hidden then;
 *  - text is cut to one short sentence; evidence stays available per row; "Evidence unavailable" when the engine recorded none.
 * Every FAIL / WARNING of the engine therefore appears in exactly one row, and statuses are never upgraded
 * (a category the engine reports as NOT TESTED is never shown as PASS).
 */
import type { AuditReport, Category, CategoryId, Check } from "../audit/types";

/**
 * INFO: informational result that is neither a pass nor an issue (e.g. PHP used, version not publicly detectable).
 * SUGGESTION: an uncertain finding (e.g. a word that may be a name): shown separately, never counted as an issue.
 */
export type ResultStatus = "PASS" | "FAIL" | "WARNING" | "NOT TESTED" | "ERROR" | "INFO" | "SUGGESTION";
export type PlainSeverity = "High" | "Medium" | "Low";
export type SectionKey = CategoryId | "tablet" | "desktop";

/** The report sections, in display order. */
export const SECTIONS: { key: SectionKey; name: string; short: string }[] = [
  { key: "seo", name: "SEO", short: "SEO" },
  { key: "h1", name: "H1 Tag", short: "H1" },
  { key: "images", name: "Image Alt Tags", short: "Images" },
  { key: "spelling", name: "Spelling", short: "Spelling" },
  { key: "php", name: "PHP Version", short: "PHP" },
  { key: "performance", name: "Page Speed", short: "Page Speed" },
  { key: "uiux", name: "UI/UX", short: "UI/UX" },
  { key: "mobile", name: "Mobile View", short: "Mobile" },
  { key: "tablet", name: "Tablet View", short: "Tablet" },
  { key: "desktop", name: "Desktop View", short: "Desktop" },
];

export const PASS_TEXT = "No issue found.";
/** The Page Speed rows (see audit/categories/performance.ts); no other speed result is shown. */
export const SPEED_ROWS = ["Mobile Speed", "Tablet Speed", "Desktop Speed"];
export const NO_ACTION = "No action needed.";
export const NO_EVIDENCE = "Evidence unavailable";

export interface SimpleRow {
  check: string;
  status: ResultStatus;
  /** One short sentence: the problem, "No issue found." or why it was not tested. */
  result: string;
  solution: string;
  severity?: PlainSeverity;
  /** Page URL and, when known, the affected element (image source, misspelt word…). */
  affected?: string;
  /** Evidence recorded by the test, one item per line; [NO_EVIDENCE] when the engine recorded none. Only for FAIL / WARNING, and for the PHP Version row (the response that revealed the version, the indirect PHP evidence, or conflicting evidence). */
  evidence?: string[];
  screenshots?: string[];
  /** What the check inspects and when it applies, in plain words (UI/UX rows). */
  checked?: string;
  /** Engine checks this row was built from (for traceability). */
  sources: string[];
}

export interface SimpleSection {
  key: SectionKey;
  name: string;
  short: string;
  status: ResultStatus;
  /** FAIL + WARNING rows. */
  issues: number;
  /** One line shown under the heading only when needed (NOT TESTED / ERROR reason). */
  note?: string;
  /** Short facts, e.g. H1 count and text, image totals, measured speed scores. */
  facts: { label: string; value: string }[];
  rows: SimpleRow[];
}

// ---------------------------------------------------------------- key checks (groups of engine checks)
const KEYS: Partial<Record<CategoryId, { check: string; from: (string | RegExp)[]; solution?: string; pass?: string | ((src: Check[]) => string) }[]>> = {
  seo: [
    { check: "Meta Title", from: ["Page title exists", "Page title is not empty"] },
    { check: "Meta Description", from: ["Meta description exists", "Meta description is not empty", "Meta description"] },
    { check: "Canonical URL", from: ["Canonical URL exists", "Canonical points to this URL", "Single canonical URL", "Canonical URL"] },
    { check: "Indexability", from: ["Indexability"] },
    { check: "Structured Data", from: ["Structured data present", "Structured data"] },
  ],
  h1: [
    { check: "H1 Tag", from: ["H1 exists"], solution: "Add one main heading to the page." },
  ],
  images: [
    { check: "Image Alt Tags", from: ["Images with missing alt attribute"], solution: "Add a short description (alt text) to these images." },
  ],
  // Page Speed: only the three measured load times; the result of a row is the time itself ("2.4 sec")
  performance: SPEED_ROWS.map((check) => ({ check, from: [check], pass: (src: Check[]) => oneSentence(src.find((c) => c.status === "PASS")?.finding) })),
  uiux: [
    { check: "Form button alignment", from: [/^Form button alignment/], pass: "All form buttons are center-aligned." },
    { check: "Image size consistency", from: ["Image size consistency"], pass: (src) => oneSentence(src.find((c) => c.status === "PASS")?.finding) },
  ],
  php: [{ check: "PHP Version", from: [/./] }],
};

/** UI/UX: what each check inspects, and why a not-applicable result needs no action (shown with the row's evidence). */
const UIUX_HELP: Record<string, { checked: string; na?: string }> = {
  "Form button alignment": {
    checked: "Every visible form outside the header and menu was inspected on mobile, tablet and desktop screens. A form qualifies when it has input fields and a submit button on its own row below them; that button must be centred under the fields.",
    na: "No action needed. This check could not be applied because the page does not contain a qualifying form.",
  },
  "Image size consistency": {
    checked: "Every visible content image on the desktop screen was inspected. Images qualify as a gallery or grid when 3 or more of them share the same layout in one container; the images of one gallery must be shown at the same size.",
    na: "No action needed. This page does not contain a qualifying image gallery or grid.",
  },
  "UI/UX": { checked: "Form button alignment (mobile, tablet and desktop screens) and image size consistency in galleries and grids (desktop screen)." },
};

/**
 * UI/UX rows: every row says what was checked and which page was inspected, and carries the inspection evidence the engine
 * recorded, whatever its status (an INFO / PASS / NOT TESTED row is explained, never left bare). FAIL / WARNING rows keep
 * the evidence of the problem. Nothing is added that the engine did not record.
 */
function explainUiux(rows: SimpleRow[], checks: Check[], page: string) {
  for (const r of rows) {
    const help = UIUX_HELP[r.check];
    if (!help) continue;
    r.checked = help.checked;
    r.affected ??= page;
    if (r.status === "INFO" && help.na) r.solution = help.na;
    if (r.status === "FAIL" || r.status === "WARNING") continue;
    const lines = checks.filter((c) => r.sources.includes(c.name))
      .flatMap((c) => (c.status === "NOT TESTED" ? [/^not tested/i.test(c.finding) ? c.finding : `Not tested: ${c.finding}`] : (c.evidence || "").split("\n")))
      .map((l) => l.trim()).filter(Boolean);
    r.evidence = lines.length ? mergeSizes(lines).slice(0, 25) : undefined;
  }
}

/** The same evidence at several screen sizes is one line: "Mobile 320 × 568, Tablet 768 × 1024: …" (order kept). */
function mergeSizes(lines: string[]): string[] {
  const out = new Map<string, string[]>();
  for (const l of lines) {
    const m = l.match(/^((?:Mobile|Tablet|Desktop) \d+ × \d+)(: | · )(.*)$/);
    const key = m ? `${m[2]}${m[3]}` : `\u0000${l}`;
    const labels = out.get(key) || [];
    if (m && !labels.includes(m[1])) labels.push(m[1]);
    out.set(key, labels);
  }
  return [...out].map(([key, labels]) => (key.startsWith("\u0000") ? key.slice(1) : `${labels.join(", ")}${key}`));
}

/** Common engine reasons for NOT TESTED, in plain words. */
function plainReason(s: string): string {
  if (/needs the page rendered in a browser|Not tested in Fast Website Scan/i.test(s)) return "Needs a browser test — run Deep Testing on this page.";
  return oneSentence(s);
}

const RANK: Record<string, number> = { FAIL: 4, WARNING: 3, PASS: 2, "NOT TESTED": 1, "NOT APPLICABLE": 0 };
const worst = (cs: Check[]) => cs.reduce<Check | undefined>((w, c) => (!w || RANK[c.status] > RANK[w.status] ? c : w), undefined);
const isProblem = (c: Check) => c.status === "FAIL" || c.status === "WARNING";
const SEV: Record<string, number> = { Critical: 3, High: 3, Medium: 2, Low: 1, Informational: 0 };
export const plainSeverity = (s?: string): PlainSeverity => (s === "Critical" || s === "High" ? "High" : s === "Medium" ? "Medium" : "Low");

/** First sentence, at most ~150 characters; drops parenthesised asides. */
export function oneSentence(s: string | undefined, max = 150): string {
  let t = (s || "").replace(/\s+/g, " ")
    // asides that are not the message itself: examples, hedges
    .replace(/\s*\((?:e\.g\.|i\.e\.|[^()]*(?:Observation|Heuristic|please confirm|confirm manually|Objective count))[^()]*\)/gi, "").trim();
  const m = t.replace(/\b(e\.g|i\.e|etc|vs|approx)\./gi, "$1․").match(/^(.+?[.!?])(\s|$)/);
  if (m) m[1] = m[1].replace(/․/g, ".");
  if (m && m[1].length >= 12) t = m[1];
  return t.length > max ? t.slice(0, max - 1).trimEnd() + "…" : t;
}

function evidenceOf(c: Check): string | undefined {
  const parts = [c.evidence?.trim(), !c.evidence && c.actual ? `Found: ${c.actual}` : "", !c.evidence && c.expected ? `Expected: ${c.expected}` : ""].filter(Boolean);
  return parts.length ? parts.join("\n") : undefined;
}

function problemRow(check: string, sources: Check[], page: string, opts: { solution?: string; result?: string; affected?: string; evidence?: string[] } = {}): SimpleRow {
  const problems = sources.filter(isProblem);
  const lead = worst(problems)!;
  const evidence = opts.evidence ?? (problems.length > 1
    ? problems.map((c) => `${c.name}: ${oneSentence(evidenceOf(c) ? evidenceOf(c)!.split("\n")[0] : c.finding, 200)}`)
    : evidenceOf(lead)?.split("\n").filter((l) => l.trim()) ?? []);
  const sev = problems.reduce((m, c) => Math.max(m, SEV[c.severity || "Low"] ?? 1), 0);
  return {
    check, status: lead.status as "FAIL" | "WARNING",
    // one short sentence: the most serious problem; every problem stays listed in the evidence
    result: opts.result ?? oneSentence(lead.finding),
    solution: oneSentence(opts.solution || lead.recommendation || "Review and fix this on the page.", 180),
    severity: sev >= 3 ? "High" : sev === 2 ? "Medium" : "Low",
    affected: opts.affected ? `${page} — ${opts.affected}` : page,
    evidence: evidence.length ? evidence.slice(0, 25) : [NO_EVIDENCE],
    screenshots: [...new Set(problems.flatMap((c) => c.screenshots || []))],
    sources: sources.map((c) => c.name),
  };
}

function plainRow(check: string, sources: Check[], passText?: string | ((src: Check[]) => string)): SimpleRow {
  const w = worst(sources)!;
  if (w.status === "PASS") return { check, status: "PASS", result: (typeof passText === "function" ? passText(sources) : passText) || PASS_TEXT, solution: NO_ACTION, sources: sources.map((c) => c.name) };
  const reason = sources.find((c) => c.status === "NOT TESTED" || c.status === "NOT APPLICABLE")!;
  // the check ran and found nothing to check on this page (e.g. no form, no gallery): informational, not "not tested"
  if (sources.every((c) => c.status === "NOT APPLICABLE")) return { check, status: "INFO", result: `Not applicable: ${oneSentence(reason.finding)}`, solution: NO_ACTION, sources: sources.map((c) => c.name) };
  return { check, status: "NOT TESTED", result: reason.status === "NOT APPLICABLE" ? `Not applicable: ${oneSentence(reason.finding)}` : plainReason(reason.finding), solution: "—", sources: sources.map((c) => c.name) };
}

/** "mobile", "tablet and desktop"… in mobile → tablet → desktop order, each once. */
function joinViews(kinds: string[]): string {
  const k = ["mobile", "tablet", "desktop"].filter((x) => kinds.includes(x));
  return k.length > 1 ? `${k.slice(0, -1).join(", ")} and ${k[k.length - 1]}` : k[0] || "some screen sizes";
}

/**
 * PHP Version row. Version found → PASS with the response that revealed it as evidence. A hidden or unconfirmed version is
 * not an issue → INFO. Conflicting versions → INFO with the conflicting evidence. Only a page that could not be fetched
 * falls back to the generic not-tested row (returns null).
 */
function phpRow(src: Check[], report: AuditReport): SimpleRow | null {
  const p = report.php!;
  const sources = src.map((c) => c.name);
  const ev = (list: typeof p.evidence) => list.map((e) => `${e.source}: ${e.value}`);
  if (p.version) return { check: "PHP Version", status: "PASS", result: `PHP version detected: ${p.version}.`, solution: NO_ACTION, sources, evidence: ev(p.evidence.filter((e) => /version .* (declared|published)/.test(e.indicates))) };
  if (report.access.httpStatus === undefined) return null;
  if (p.conflictingVersions?.length) return { check: "PHP Version", status: "INFO", result: "Different PHP version information was found across accessible responses. The actual server version could not be confirmed.", solution: "Verify the PHP version in the hosting control panel.", sources, evidence: ev(p.evidence) };
  if (p.used === "Yes") return { check: "PHP Version", status: "INFO", result: "PHP is used, but its version is not publicly exposed.", solution: NO_ACTION, sources, evidence: ev(p.evidence) };
  if (p.used === "No") return { check: "PHP Version", status: "PASS", result: "PHP is not used.", solution: NO_ACTION, sources };
  return { check: "PHP Version", status: "INFO", result: "PHP version could not be confirmed using public website responses.", solution: NO_ACTION, sources };
}

const matches = (c: Check, from: (string | RegExp)[]) => from.some((f) => (typeof f === "string" ? c.name === f : f.test(c.name)));
const INTERNAL = (c: Check) => c.name === "Category evaluation" && /internal error/i.test(c.finding);

/** Rows of one section: key checks (always), then every other check that found a problem. */
function rowsFor(id: CategoryId, checks: Check[], page: string, report: AuditReport): SimpleRow[] {
  const rows: SimpleRow[] = [];
  const used = new Set<Check>();
  for (const k of KEYS[id] || []) {
    const src = checks.filter((c) => !used.has(c) && matches(c, k.from) && !INTERNAL(c));
    if (!src.length) continue;
    src.forEach((c) => used.add(c));
    if (k.check === "PHP Version" && report.php) {
      const row = phpRow(src, report);
      if (row) { rows.push(row); continue; }
    }
    if (src.some(isProblem)) {
      if (k.check === "Image Alt Tags") {
        const missing = report.imageRows.filter((r) => r.alt === "(missing)").map((r) => r.url);
        const n = missing.length || Number(src[0].finding.match(/^(\d+)/)?.[1]) || 0;
        rows.push(problemRow(k.check, src, page, { solution: k.solution, result: n ? `${n} image${n === 1 ? " has" : "s have"} no description (alt text).` : undefined, evidence: missing.length ? missing : undefined, affected: missing.length === 1 ? missing[0] : undefined }));
      } else if (k.check === "Form button alignment") {
        const bad = src.filter(isProblem);
        const where = joinViews(bad.map((c) => c.name.match(/ — (Mobile|Tablet|Desktop) /)?.[1].toLowerCase() || "").filter(Boolean));
        rows.push(problemRow(k.check, src, page, { result: `Form button is not center-aligned on ${where}.`, solution: `Center-align the form button on ${where}.`,
          evidence: bad.flatMap((c) => (c.evidence || "").split("\n").filter((l) => l.trim())) }));
      } else rows.push(problemRow(k.check, src, page, { solution: k.solution }));
    } else rows.push(plainRow(k.check, src, k.pass));
  }
  // spelling: one row per suspected misspelt word (all its places as evidence), taken from the engine's spelling table
  if (id === "spelling") {
    const sc = checks.filter((c) => !used.has(c) && isProblem(c) && !INTERNAL(c));
    const definite = report.spellingRows.filter((r) => r.kind !== "suggestion");
    if (sc.length && definite.length) {
      sc.forEach((c) => used.add(c));
      const lead = worst(sc)!;
      const words = new Map<string, typeof report.spellingRows>();
      for (const r of definite) words.set(r.incorrect.toLowerCase(), [...(words.get(r.incorrect.toLowerCase()) || []), r]);
      const list = [...words.values()];
      for (const rs of list.slice(0, 30)) {
        const r = rs[0];
        const fix = r.correct && r.correct !== "—" ? `Correct "${r.incorrect}" to "${r.correct}".` : `Check the spelling of "${r.incorrect}".`;
        rows.push({ check: "Spelling", status: lead.status as "FAIL" | "WARNING", severity: plainSeverity(lead.severity), result: `Spelling mistake: "${r.incorrect}".`, solution: fix,
          affected: page, evidence: rs.map((x) => `${x.location}${x.context ? `: "…${x.context}…"` : ""}`), sources: sc.map((c) => c.name) });
      }
      if (list.length > 30) rows.push({ ...rows[rows.length - 1], result: `${list.length - 30} more spelling mistakes.`, solution: "Correct these the same way.", evidence: [NO_EVIDENCE] });
    }
    // uncertain words (e.g. names): separate SUGGESTION rows, never FAIL, never counted; a correction only when one is reasonable
    const sugg = new Map<string, typeof report.spellingRows>();
    for (const r of report.spellingRows) if (r.kind === "suggestion") sugg.set(r.incorrect.toLowerCase(), [...(sugg.get(r.incorrect.toLowerCase()) || []), r]);
    for (const rs of [...sugg.values()].slice(0, 20)) {
      const r = rs[0];
      const fix = r.correct && r.correct !== "—" ? r.correct : "";
      rows.push({ check: "Spelling suggestion", status: "SUGGESTION", severity: "Low", result: `Word not found in the dictionary: "${r.incorrect}".`,
        solution: fix ? `If this is a typo, change it to "${fix}"; otherwise no change is needed.` : "No change is needed if this is a name or brand; otherwise check its spelling.",
        affected: page, evidence: rs.map((x) => `${x.location}${x.context ? `: "…${x.context}…"` : ""}`), sources: [] });
    }
  }
  // other problems: the same problem at several screen sizes is one row, with the evidence and screenshot of each size
  const groups = new Map<string, Check[]>();
  for (const c of checks) if (!used.has(c) && isProblem(c) && !INTERNAL(c)) {
    used.add(c);
    const key = `${c.name.replace(/ — (Mobile|Tablet|Desktop) [\d ×]+$/, "")}|${c.finding}`;
    groups.set(key, [...(groups.get(key) || []), c]);
  }
  for (const [key, cs] of groups) {
    rows.push(problemRow(key.split("|")[0], cs, page, cs.length > 1 ? { result: oneSentence(cs[0].finding), evidence: cs.flatMap((c) => (evidenceOf(c) || "").split("\n").filter((l) => l.trim())) } : {}));
  }
  return rows;
}

function sectionOf(key: SectionKey, checks: Check[], page: string, report: AuditReport, source?: Category): SimpleSection {
  const meta = SECTIONS.find((s) => s.key === key)!;
  const base = key === "tablet" || key === "desktop" ? "mobile" : key;
  const rows = rowsFor(base as CategoryId, checks, page, report);
  const issues = rows.filter((r) => r.status === "FAIL" || r.status === "WARNING").length;
  const tested = checks.filter((c) => c.status === "PASS" || isProblem(c));
  const internal = source?.error || checks.find(INTERNAL)?.finding;
  const firstNT = checks.find((c) => c.status === "NOT TESTED" || c.status === "NOT APPLICABLE");
  let status: ResultStatus;
  let note: string | undefined;
  if (rows.some((r) => r.status === "FAIL")) status = "FAIL";
  else if (issues) status = "WARNING";
  else if (rows.length && rows.every((r) => r.status === "INFO")) status = "INFO";
  else if (!tested.length && checks.length && checks.every((c) => c.status === "NOT APPLICABLE")) { status = "INFO"; note = oneSentence(`Not applicable: ${checks[0].finding}`); }
  else if (internal && !tested.length) { status = "ERROR"; note = `This check could not complete: ${oneSentence(internal.replace(/^Internal error while evaluating this category: /, ""))}`; }
  // the engine's verdict wins: never upgrade a category it reports as NOT TESTED (e.g. Page Speed with only TTFB measured)
  else if (!tested.length || source?.status === "NOT TESTED") {
    status = "NOT TESTED";
    note = firstNT ? (firstNT.status === "NOT APPLICABLE" ? oneSentence(`Not applicable: ${firstNT.finding}`) : plainReason(firstNT.finding)) : "No data was available for this check.";
    // a reachable page's PHP row already states the result; the same reason is not repeated above it
    if (key === "php" && report.php && report.access.httpStatus !== undefined) note = undefined;
  } else status = "PASS";

  // flat sections (no key checks) with nothing wrong: one summary row instead of a long list of passes
  // only suggestions (e.g. possible names in Spelling): the section still passed, so its pass row comes first
  if (status === "PASS" && rows.length && rows.every((r) => r.status === "SUGGESTION")) rows.unshift({ check: meta.name, status: "PASS", result: PASS_TEXT, solution: NO_ACTION, sources: tested.map((c) => c.name) });
  if (!rows.length) rows.push(status === "PASS" ? { check: meta.name, status: "PASS", result: PASS_TEXT, solution: NO_ACTION, sources: tested.map((c) => c.name) }
    : { check: meta.name, status, result: note || "Not tested.", solution: "—", sources: checks.map((c) => c.name) });
  else if (status === "NOT TESTED" || status === "ERROR") {
    // key rows of a section the engine did not test are not passes either
    for (const r of rows) if (r.status === "PASS") { r.status = "NOT TESTED"; r.result = note || "Not tested."; r.solution = "—"; }
  }
  if (key === "uiux") explainUiux(rows, checks, page);
  return { key, name: meta.name, short: meta.short, status, issues, note, facts: factsFor(key, report, status), rows };
}

function factsFor(key: SectionKey, r: AuditReport, status: ResultStatus): SimpleSection["facts"] {
  if (status === "NOT TESTED" || status === "ERROR") return [];
  if (key === "h1") {
    const list = r.h1List.filter((h) => h.text.trim());
    return list.length ? [{ label: "H1 Text", value: list.slice(0, 3).map((h) => h.text.trim()).join(" · ") }] : [];
  }
  // older reports have no image count (and their rows also listed other image findings): no totals are invented
  if (key === "images" && typeof r.imageCount === "number" && r.imageCount > 0) {
    const missing = r.imageRows.filter((x) => x.alt === "(missing)").length;
    return [{ label: "Total images", value: String(r.imageCount) }, { label: "With alt text", value: String(r.imageCount - missing) }, { label: "Missing alt text", value: String(missing) }];
  }
  if (key === "php" && r.php) return [{ label: "PHP version", value: r.php.version || (r.php.conflictingVersions?.length ? "Not confirmed (conflicting information)" : r.php.used === "Yes" ? "Exact version not confirmed" : "Not publicly detectable") }];
  return [];
}

/** Which of Mobile / Tablet / Desktop View a responsive check belongs to (by the viewport it ran at). */
function viewOf(c: Check): "mobile" | "tablet" | "desktop" | "all" {
  if (/— Tablet /.test(c.name)) return "tablet";
  if (/— Desktop /.test(c.name)) return "desktop";
  if (/— Mobile /.test(c.name)) return "mobile";
  if (c.status === "NOT TESTED" && (/viewport checks/i.test(c.name) || c.name === "Category evaluation")) return "all";
  return "mobile";
}

/** The 12 sections of one page's report. `page` is the URL shown as "affected" for page-level issues. */
export function simpleReport(report: AuditReport, page = report.finalUrl || report.submittedUrl): SimpleSection[] {
  const byId = new Map<CategoryId, Category>(report.categories.map((c) => [c.id, c]));
  const responsive = byId.get("mobile");
  const views = { mobile: [] as Check[], tablet: [] as Check[], desktop: [] as Check[] };
  for (const c of responsive?.checks || []) {
    const v = viewOf(c);
    if (v === "all") { views.mobile.push(c); views.tablet.push(c); views.desktop.push(c); } else views[v].push(c);
  }
  return SECTIONS.map(({ key }) => {
    if (key === "mobile" || key === "tablet" || key === "desktop") return sectionOf(key, views[key], page, report, responsive);
    const cat = byId.get(key);
    // Page Speed shows only the three load times (reports saved earlier also hold individual speed metrics)
    const checks = key === "performance" ? (cat?.checks || []).filter((c) => SPEED_ROWS.includes(c.name) || INTERNAL(c)) : cat?.checks || [];
    return sectionOf(key, checks, page, report, key === "performance" && cat ? { ...cat, status: checks.length ? cat.status : "NOT TESTED" } : cat);
  });
}

/** Issue rows per section and in total (what the UI counts as "issues"). */
export function issueCounts(sections: SimpleSection[]): { total: number; bySection: Partial<Record<SectionKey, number>> } {
  const bySection: Partial<Record<SectionKey, number>> = {};
  for (const s of sections) bySection[s.key] = s.issues;
  return { total: sections.reduce((n, s) => n + s.issues, 0), bySection };
}

export const sectionId = (key: SectionKey, scope = "sec") => `${scope}-${key}`;
