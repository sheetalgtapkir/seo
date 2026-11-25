/**
 * Renders sample Word reports (real saved results from .data/site-jobs plus a stress case and a no-issue case) and checks
 * that every report keeps to the 5-page limit. On Windows with Microsoft Word installed, Word itself counts the pages
 * of each generated file.
 *   npx tsx scripts/check-report-pages.ts [outDir]
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import { execFileSync } from "node:child_process";
import { readZip } from "../src/lib/report/zip";
import { MAX_PAGES, hasReportEvidence, renderReport, singlePageModel, websiteModel, pageModel, type ReportModel } from "../src/lib/report/docx";
import { buildSiteReport } from "../src/lib/site/aggregate";
import { pageView } from "../src/lib/site/pageReport";
import type { AuditReport } from "../src/lib/audit/types";
import type { SitePage } from "../src/lib/site/types";

const out = path.resolve(process.argv[2] || fs.mkdtempSync(path.join(os.tmpdir(), "qa-report-pages-")));
fs.mkdirSync(out, { recursive: true });
const shotDir = path.join(out, "shots");
fs.mkdirSync(shotDir, { recursive: true });

/** A plain PNG of the given size (stands in for the issue screenshots of saved results, which are deleted after a while). */
function png(file: string, w: number, h: number) {
  const crcT = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
  const crc = (b: Buffer) => { let c = 0xffffffff; for (const x of b) c = crcT[(c ^ x) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
  const chunk = (t: string, d: Buffer) => { const l = Buffer.alloc(4); l.writeUInt32BE(d.length); const td = Buffer.concat([Buffer.from(t), d]); const c = Buffer.alloc(4); c.writeUInt32BE(crc(td)); return Buffer.concat([l, td, c]); };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2;
  const raw = Buffer.alloc((w * 3 + 1) * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const o = y * (w * 3 + 1) + 1 + x * 3;
    const edge = x < 4 || y < 4 || x > w - 5 || y > h - 5;
    raw[o] = edge ? 255 : 230; raw[o + 1] = edge ? 0 : 236; raw[o + 2] = edge ? 51 : 245;
  }
  fs.writeFileSync(file, Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", ihdr), chunk("IDAT", zlib.deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]));
}
/** Every screenshot a report names, at the size the tool captures (viewport width × a 360 px band). */
function fakeShots(r: AuditReport) {
  for (const c of r.categories) for (const k of c.checks) for (const f of k.screenshots || []) {
    const w = /desktop/.test(f) ? 1366 : /tablet/.test(f) ? 768 : /320/.test(f) ? 320 : 390;
    if (!fs.existsSync(path.join(shotDir, f))) png(path.join(shotDir, f), w, 360);
  }
}

type Saved = { page: SitePage; report?: AuditReport };
const DATA = path.resolve(".data/site-jobs");
function readJob(id: string) {
  const dir = path.join(DATA, id);
  const job = JSON.parse(fs.readFileSync(path.join(dir, "job.json"), "utf8"));
  const read = (sub: string): Saved[] => {
    const files: string[] = [];
    const walk = (d: string) => {
      if (!fs.existsSync(d)) return;
      for (const e of fs.readdirSync(d, { withFileTypes: true })) {
        if (e.isDirectory()) walk(path.join(d, e.name));
        else if (e.name.endsWith(".json")) files.push(path.join(d, e.name));
      }
    };
    walk(path.join(dir, sub));
    return files.map((f) => JSON.parse(fs.readFileSync(f, "utf8")) as Saved);
  };
  return { id, job, fast: read("fast"), deep: read("deep") };
}

/** Stress case: one page with very many distinct problems, every one with a screenshot. */
function stress(base: AuditReport): AuditReport {
  const r = structuredClone(base);
  const mob = r.categories.find((c) => c.id === "mobile")!;
  const types = ["Overlapping text", "Content cut off at screen edge", "Image overflows container", "Text clipping", "Text readability", "Overlapping elements"];
  for (let i = 0; i < 90; i++) {
    const vp = ["Mobile 375 × 812", "Tablet 768 × 1024", "Desktop 1366 × 768"][i % 3];
    const file = `stress-${i}-${vp.split(" ")[0].toLowerCase()}.png`;
    mob.checks.push({ id: `s${i}`, name: `${types[i % types.length]} — ${vp}`, status: "FAIL", severity: i % 4 ? "Medium" : "High", basis: "browser",
      finding: "Some text overlaps other text and is hard to read.", recommendation: "Move the overlapping text apart.", screenshots: [file],
      evidence: `Screen size: ${vp}\nWhere on the page: Section "A very long section heading number ${i} that goes on and on for a while"\nDetails: div.elementor-widget-container.some-very-long-class-name-${i} "Lorem ipsum dolor sit amet consectetur adipiscing elit ${i}" overlaps p.another-element [div.el-${i}]` });
  }
  r.imageRows = Array.from({ length: 80 }, (_, i) => ({ no: i + 1, url: `https://example.com/wp-content/uploads/2025/08/a-really-long-image-file-name-number-${i}-768x768.png`, alt: "(missing)", issue: "Missing alt attribute", suggested: "", status: "FAIL" as const }));
  r.imageRows.push({ no: 81, url: "(inline data URI)", alt: "(missing)", issue: "Missing alt attribute", suggested: "", status: "FAIL" });
  r.spellingRows = Array.from({ length: 40 }, (_, i) => ({ no: i + 1, incorrect: `wrongword${i}`, correct: `rightword${i}`, location: `Section "Heading ${i}" (paragraph text)`, context: "context" }));
  return r;
}

async function main() {
  const cases: { name: string; model: ReportModel }[] = [];
  const jobs = fs.existsSync(DATA) ? fs.readdirSync(DATA).map(readJob) : [];
  for (const { id, job, fast, deep } of jobs) {
    // real Deep Testing results (full single-page audits): as a Single Page report and as a page-of-website report
    for (const d of deep.filter((x) => x.report)) {
      fakeShots(d.report!);
      cases.push({ name: `single_${id.slice(0, 8)}_${d.page.no}`, model: singlePageModel(d.report!, shotDir) });
      cases.push({ name: `page_${id.slice(0, 8)}_${d.page.no}`, model: pageModel(pageView(d.page, d.report, "full"), { website: job.url, screenshotsDir: shotDir, report: d.report }) });
    }
    // the whole website report
    const pages = fast.map((x) => x.page);
    const reports = new Map(fast.filter((x) => x.report).map((x) => [x.page.no, x.report!]));
    const dpages = deep.map((x) => x.page);
    const dreports = new Map(deep.filter((x) => x.report).map((x) => [x.page.no, x.report!]));
    if (!pages.length && !dpages.length) continue;
    const startedAt = job.startedAt || new Date().toISOString();
    const deepRep = dpages.length ? buildSiteReport({ url: job.url, startedAt, phase: "completed", level: "full", pages: dpages, reports: dreports }) : undefined;
    const site = buildSiteReport({ url: job.url, startedAt, phase: job.phase, level: "fast", discovery: job.discovery, pages, reports, deep: deepRep });
    cases.push({ name: `website_${id.slice(0, 8)}`, model: websiteModel(site, reports, { reports: dreports, dirs: new Map(dpages.map((p) => [p.no, shotDir])) }) });
  }
  const sample = jobs.flatMap((j) => j.deep).find((d) => d.report)?.report;
  if (sample) {
    const s = stress(sample);
    fakeShots(s);
    cases.push({ name: "stress_single", model: singlePageModel(s, shotDir) });
    const none = structuredClone(sample);
    for (const c of none.categories) c.checks = c.checks.filter((k) => k.status !== "FAIL" && k.status !== "WARNING");
    none.imageRows = []; none.spellingRows = [];
    cases.push({ name: "no_issues", model: singlePageModel(none, shotDir) });
    // the four combinations: confirmed errors only, warnings only, both (the real page as tested), none (above)
    const only = (keep: "FAIL" | "WARNING") => {
      const r = structuredClone(sample);
      for (const c of r.categories) c.checks = c.checks.filter((k) => (k.status !== "FAIL" && k.status !== "WARNING") || k.status === keep);
      if (keep === "WARNING") { r.imageRows = []; r.spellingRows = []; r.access = { ...r.access, httpStatus: 200 }; }
      return r;
    };
    cases.push({ name: "errors_only", model: singlePageModel(only("FAIL"), shotDir) });
    const w = only("WARNING");
    // make sure warnings exist: the real page plus two evidenced warnings of the kind the tool reports
    w.categories.find((c) => c.id === "seo")!.checks.push({ id: "w1", name: "Canonical URL exists", status: "WARNING", severity: "Medium", basis: "source", finding: "No canonical.", evidence: "No <link rel=\"canonical\"> found in the page HTML." });
    w.categories.find((c) => c.id === "performance")!.checks.push({ id: "w2", name: "Tablet Speed", status: "WARNING", severity: "Medium", basis: "measured", finding: "4.2 sec — the page loads slowly", actual: "4.2 sec", evidence: "x · Tablet 768 × 1024: 4200 ms" });
    cases.push({ name: "warnings_only", model: singlePageModel(w, shotDir) });
    cases.push({ name: "errors_and_warnings", model: singlePageModel((() => { const b = structuredClone(sample); b.categories.find((c) => c.id === "seo")!.checks.push(w.categories.find((c) => c.id === "seo")!.checks.at(-1)!); return b; })(), shotDir) });
  }

  const results: { name: string; file: string; planned: number; issues: number; cards: number; obs: number; problem?: string }[] = [];
  for (const c of cases) {
    const r = await renderReport(c.model);
    const file = path.join(out, `${c.name}.docx`);
    fs.writeFileSync(file, r.buffer);
    // separation and evidence: errors appear before "Additional Observations", warnings only after it; every shown item has evidence
    const text = readZip(r.buffer).find((e) => e.name === "word/document.xml")!.data.toString("utf8").replace(/<[^>]+>/g, " ").replace(/&quot;/g, "\"").replace(/&amp;/g, "&");
    const [main, obs = ""] = text.split("Additional Observations");
    const shown = c.model.issues.filter(hasReportEvidence);
    const errTitles = new Set(shown.filter((i) => i.kind === "error").map((i) => i.title));
    let problem: string | undefined;
    for (const i of shown.filter((x) => x.kind === "warning" && !errTitles.has(x.title))) if (main.includes(i.title)) problem = `warning "${i.title}" shown among confirmed issues`;
    for (const i of shown.filter((x) => x.kind === "warning").slice(0, r.observations)) if (!obs.includes(i.title)) problem = `observation "${i.title}" missing`;
    if (r.errors === 0 && !main.includes("No confirmed issues found.")) problem = "no-issue message missing";
    if (shown.length !== c.model.issues.length && c.model.issues.some((i) => !hasReportEvidence(i) && text.includes(i.what))) problem = "item without evidence shown";
    results.push({ name: c.name, file, planned: r.pages, issues: r.errors, cards: r.cards, obs: r.observations, problem });
  }

  // Word's own page count (Windows with Word only)
  let word: Record<string, number> = {};
  if (process.platform === "win32") {
    // a fresh Word instance per file (WPS Office, which also answers as Word.Application, fails when a document is closed)
    const ps = [
      "$o=@{}",
      `foreach ($f in Get-ChildItem -LiteralPath '${out}' -Filter *.docx) {`,
      "  try { $w = New-Object -ComObject Word.Application; $w.DisplayAlerts = 0; $d = $w.Documents.Open($f.FullName); $d.Repaginate(); $o[$f.Name] = $d.ComputeStatistics(2) } catch { }",
      "  try { $w.Quit(0) } catch { }",
      "}",
      "$o | ConvertTo-Json -Compress",
    ].join("\n");
    try { word = JSON.parse(execFileSync("powershell", ["-NoProfile", "-Command", ps], { encoding: "utf8", maxBuffer: 1 << 24 }).trim() || "{}"); }
    catch (e) { console.log("Word page count unavailable:", (e as Error).message.split("\n")[0]); }
  }
  let bad = 0;
  for (const r of results) {
    const w = word[path.basename(r.file)];
    const ok = !r.problem && r.planned <= MAX_PAGES && (w === undefined || (w <= MAX_PAGES && w === r.planned));
    if (!ok) bad++;
    console.log(`${ok ? "OK  " : "FAIL"} ${r.name.padEnd(26)} planned ${r.planned} · Word ${w ?? "—"} · errors ${String(r.issues).padStart(3)} · cards ${String(r.cards).padStart(2)} · observations ${r.obs}${r.problem ? ` · ${r.problem}` : ""}`);
  }
  console.log(`\n${results.length} reports in ${out}; ${bad ? `${bad} over the limit or paginated differently` : "all within 5 pages and paginated as planned"}`);
  process.exit(bad ? 1 : 0);
}
main();
