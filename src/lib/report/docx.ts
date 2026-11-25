/**
 * Word (.docx) reports: short, client-friendly, at most 5 pages.
 *
 * Every report (Single Page Testing, Full Website Testing, one page of a website test) has the same shape:
 *   page 1   — summary: website, tested URL, date, testing type, score (when calculated), confirmed issue counts by
 *              priority, what was not tested, and the list of issues in the order to fix them;
 *   page 2–5 — one card per confirmed issue (see report/client.ts): what is wrong, where, how to fix, evidence
 *              (screenshot with caption, affected images / words) and small technical details.
 *
 * The 5-page limit is enforced by the layout itself, not estimated afterwards: every block's height is calculated
 * conservatively (font metrics rounded up, text wrapping padded, image heights exact), blocks are packed onto at most
 * five pages and each page starts with an explicit page break. A card is never split across pages. When the cards do
 * not all fit, screenshots and long lists are dropped from the lowest-priority cards first; if even compact cards do
 * not fit, the remaining issues stay listed (title, priority, where) in the page-1 table and a note says so.
 */
import fs from "node:fs";
import path from "node:path";
import {
  AlignmentType, BorderStyle, Document, Footer, Header, ImageRun, PageNumber, Packer, Paragraph, ShadingType,
  Table, TableCell, TableLayoutType, TableRow, TextRun, VerticalAlign, WidthType,
} from "docx";
import type { AuditReport, CategoryId } from "../audit/types";
import { pageIssues, mergePageIssues, priorityCounts, httpFix, type ClientIssue, type IssueShot, type Priority } from "./client";
import { oneSentence } from "./simple";
import { pageFileStem, type PageReportView } from "../site/pageReport";
import { TESTED_OUTCOMES, type SiteReport } from "../site/types";

// ---------------------------------------------------------------- page geometry (A4, 2 cm margins), in twips
const FONT = "Arial";
const PAGE_W = 11906, PAGE_H = 16838, MARGIN = 1134;
const W = PAGE_W - 2 * MARGIN; // 9638
/** Usable height of a page body, with a safety margin for renderer differences (Word, LibreOffice, WPS). */
const BODY_H = Math.floor((PAGE_H - 2 * MARGIN) * 0.95);
export const MAX_PAGES = 5;
/** The issue list takes at most this many pages (page 1 and its continuation). */
const LIST_PAGES = 2;
/** Space kept on the last page for the closing note. */
const NOTE_H = 700;

// ---------------------------------------------------------------- colours
const NAVY = "1F3864", GREY = "595959", LIGHT = "F2F2F2", LINE = "BFBFBF";
const PRIORITY_STYLE: Record<Priority, { fill: string; text: string }> = {
  High: { fill: "FDE2E1", text: "B42318" },
  Medium: { fill: "FEF0C7", text: "93370D" },
  Low: { fill: "E0EAFF", text: "1F4FB5" },
};

// strip characters that are invalid in XML
const clean = (s: unknown) => String(s ?? "").replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F￾￿]/g, "");
const cut = (s: string, n: number) => (s.length > n ? s.slice(0, n - 1).trimEnd() + "…" : s);

// ---------------------------------------------------------------- height model (conservative)
/** Average Arial character width as a share of the font size, rounded up (mixed case ≈ 0.50). */
const CHAR_W = 0.53;
/** Single line spacing of Arial is 1.15 × the font size; 1.22 leaves headroom. */
const LINE_H = 1.18;
const lineTw = (sz: number) => Math.ceil((sz / 2) * 20 * LINE_H);
/** Lines a text needs at font size `sz` (half-points) in a column `width` twips wide (word-wrap waste padded). */
function linesOf(text: string, sz: number, width: number): number {
  const perLine = Math.max(1, Math.floor(width / ((sz / 2) * 20 * CHAR_W)));
  return clean(text).split("\n").reduce((n, l) => n + Math.max(1, Math.ceil((l.length * 1.1 + 2) / perLine)), 0);
}

interface Txt { text: string; size?: number; bold?: boolean; italics?: boolean; color?: string }
interface Para { node: Paragraph; h: number }

function para(runs: Txt[] | Txt, width: number, opts: { before?: number; after?: number; align?: (typeof AlignmentType)[keyof typeof AlignmentType]; keepNext?: boolean } = {}): Para {
  const list = Array.isArray(runs) ? runs : [runs];
  const sz = Math.max(...list.map((r) => r.size ?? 20));
  const before = opts.before ?? 0, after = opts.after ?? 40;
  const node = new Paragraph({
    alignment: opts.align, keepNext: opts.keepNext, keepLines: true, spacing: { before, after, line: 240 },
    children: list.flatMap((r) => clean(r.text).split("\n").map((t, j) => new TextRun({ text: t, break: j > 0 ? 1 : undefined, size: r.size ?? 20, bold: r.bold, italics: r.italics, color: r.color, font: FONT }))),
  });
  return { node, h: linesOf(list.map((r) => r.text).join(""), sz, width) * lineTw(sz) + before + after };
}

const CELL_MARGIN = { top: 50, bottom: 50, left: 100, right: 100 };
const border = { style: BorderStyle.SINGLE, size: 4, color: LINE };
const borders = { top: border, bottom: border, left: border, right: border };

interface CellSpec { paras: (w: number) => Para[]; width: number; fill?: string; span?: number }
interface Row { node: TableRow; h: number }

function row(cells: CellSpec[], opts: { header?: boolean } = {}): Row {
  let h = 0;
  const tc = cells.map((c) => {
    const inner = c.width - CELL_MARGIN.left - CELL_MARGIN.right;
    const ps = c.paras(inner);
    h = Math.max(h, ps.reduce((a, p) => a + p.h, 0));
    return new TableCell({
      width: { size: c.width, type: WidthType.DXA }, columnSpan: c.span, borders, verticalAlign: VerticalAlign.TOP, margins: CELL_MARGIN,
      shading: c.fill ? { fill: c.fill, type: ShadingType.CLEAR, color: "auto" } : undefined,
      children: ps.length ? ps.map((p) => p.node) : [new Paragraph({ children: [] })],
    });
  });
  return { node: new TableRow({ cantSplit: true, tableHeader: opts.header, children: tc }), h: h + CELL_MARGIN.top + CELL_MARGIN.bottom + 30 };
}

function table(widths: number[], rows: Row[]): Block {
  return { node: new Table({ width: { size: widths.reduce((a, b) => a + b, 0), type: WidthType.DXA }, columnWidths: widths, layout: TableLayoutType.FIXED, rows: rows.map((r) => r.node) }), h: rows.reduce((a, r) => a + r.h, 0) + 40 };
}

type Block = { node: Paragraph | Table; h: number };
const txt = (text: string, o: Omit<Txt, "text"> = {}) => (w: number) => [para({ text, ...o }, w, { after: 0 })];

// ---------------------------------------------------------------- screenshots
function pngSize(file: string): { w: number; h: number } | null {
  try {
    const fd = fs.openSync(file, "r");
    const b = Buffer.alloc(24);
    fs.readSync(fd, b, 0, 24, 0);
    fs.closeSync(fd);
    if (b.readUInt32BE(12) !== 0x49484452) return null;
    return { w: b.readUInt32BE(16), h: b.readUInt32BE(20) };
  } catch {
    return null;
  }
}

/** Screenshots of an issue that exist on disk (never invented): up to `max`, preferring different devices. */
function readableShots(i: ClientIssue, max: number): (IssueShot & { fp: string; size: { w: number; h: number } })[] {
  const out: (IssueShot & { fp: string; size: { w: number; h: number } })[] = [];
  const seen = new Set<string>();
  const ordered = [...i.shots.filter((s) => { const k = s.device || ""; if (seen.has(k)) return false; seen.add(k); return true; }), ...i.shots];
  for (const s of ordered) {
    if (out.length >= max || !s.dir || out.some((o) => o.file === s.file && o.page === s.page)) continue;
    const fp = path.join(s.dir, s.file);
    const size = pngSize(fp);
    if (size && size.w > 0 && size.h > 0) out.push({ ...s, fp, size });
  }
  return out;
}

const PX = 15; // twips per pixel at 96 dpi
function shotParas(shots: ReturnType<typeof readableShots>, width: number, maxHeight?: number, noCaption = false): Para[] {
  if (!shots.length) return [];
  const each = Math.floor(width / shots.length / PX) - 8; // px available per image
  const maxH = maxHeight ?? (shots.length > 1 ? 190 : 210);
  let tallest = 0;
  const runs = shots.map((s) => {
    const scale = Math.min(1, each / s.size.w, maxH / s.size.h);
    const w = Math.max(1, Math.round(s.size.w * scale)), h = Math.max(1, Math.round(s.size.h * scale));
    tallest = Math.max(tallest, h);
    return [new ImageRun({ type: "png", data: fs.readFileSync(s.fp), transformation: { width: w, height: h }, altText: { title: s.file, description: clean(s.caption), name: s.file } }), new TextRun({ text: "  ", font: FONT })];
  }).flat();
  const img: Para = { node: new Paragraph({ keepLines: true, spacing: { after: 40 }, children: runs }), h: tallest * PX + 120 };
  const caps = shots.map((s) => `${shots.length > 1 ? `${s.device || "Screenshot"}: ` : ""}${s.caption}`).join("\n");
  return noCaption ? [img] : [img, para({ text: caps, size: 16, italics: true, color: GREY }, width, { after: 0 })];
}

// ---------------------------------------------------------------- report model
export interface ReportModel {
  kind: "single" | "website" | "page";
  title: string;
  host: string;
  /** Rows of the information table on page 1. */
  info: { label: string; value: string }[];
  /** One short line about what was not tested / not scored, when anything was left out. */
  coverage: string[];
  issues: ClientIssue[];
  startedAt: string;
  when: string;
}

const LABEL_W = 1750, VALUE_W = W - LABEL_W;

function pagesText(pages: string[], max: number) {
  const shown = pages.slice(0, max);
  return shown.join("\n") + (pages.length > max ? `\n…and ${pages.length - max} more page${pages.length - max === 1 ? "" : "s"}` : "");
}

/**
 * The evidence of an issue as this report can show it: screenshots that exist on disk, the recorded observation
 * (element, measurement) or the affected items. An issue without any of these is never shown.
 */
export function hasReportEvidence(i: ClientIssue): boolean {
  return readableShots(i, 1).length > 0 || i.tech.length > 0 || i.items.length > 0;
}

/**
 * One confirmed issue as a card (a table that is never split across pages). Every mode keeps the evidence:
 *  full  - screenshots at a clear size (two when several devices are affected), full lists;
 *  small - one small screenshot, shorter lists;
 *  text  - the recorded observation (element, measurement) instead of the screenshot; used only when the issue has one,
 *          otherwise the small screenshot stays.
 */
type CardMode = "full" | "small" | "text";
function card(i: ClientIssue, no: number, mode: CardMode): Block {
  const st = PRIORITY_STYLE[i.priority];
  const full = mode === "full";
  const rows: Row[] = [];
  rows.push(row([
    { width: LABEL_W, fill: st.fill, paras: txt(`#${no}  ${i.priority}`, { bold: true, size: 20, color: st.text }) },
    { width: VALUE_W, fill: st.fill, paras: txt(i.title, { bold: true, size: 22, color: "1A1A1A" }) },
  ]));
  const lab = (t: string) => ({ width: LABEL_W, fill: LIGHT, paras: txt(t, { bold: true, size: 18, color: "404040" }) });
  rows.push(row([lab("What is wrong"), { width: VALUE_W, paras: txt(i.what) }]));
  rows.push(row([lab("Where"), { width: VALUE_W, paras: txt(whereLines(i, full ? 3 : 2).join("\n"), { size: 18 }) }]));
  if (i.items.length) {
    const max = full ? 8 : 3;
    const multiPage = i.pages.length > 1;
    const lines = i.items.slice(0, max).map((x) => `• ${cut(x.label, 70)}${x.detail ? ` — ${cut(x.detail, full ? 120 : 80)}` : ""}${multiPage && i.area !== "Page access" ? ` (${shortPage(x.page)})` : ""}`);
    if (i.items.length > max) lines.push(`…and ${i.items.length - max} more`);
    rows.push(row([lab(i.area === "Page speed" ? "Measured" : `Affected${i.count && i.count > 1 ? ` (${i.count})` : ""}`), { width: VALUE_W, paras: txt(lines.join("\n"), { size: 18 }) }]));
  }
  rows.push(row([lab("How to fix"), { width: VALUE_W, paras: txt(i.fix, { bold: true, color: "1A1A1A" }) }]));
  const textOnly = mode === "text" && (i.tech.length > 0 || i.items.length > 0);
  const shots = textOnly ? [] : readableShots(i, full && i.devices.length > 1 ? 2 : 1);
  if (shots.length) {
    rows.push(row([lab("Screenshot"), { width: VALUE_W, paras: (w) => shotParas(shots, w, full ? undefined : 110) }]));
    // the element the screenshot outlines, when the text helps to find it (full cards only)
    if (full && i.tech.length) rows.push(row([lab("Details"), { width: VALUE_W, paras: txt(cut(i.tech[0], 170), { size: 15, color: GREY }) }]));
  } else if (i.tech.length) {
    // no screenshot: the recorded observation is the evidence, so it is always shown
    rows.push(row([lab("Evidence"), { width: VALUE_W, paras: txt(i.tech.slice(0, full ? 2 : 1).map((t) => cut(t, full ? 200 : 150)).join("\n"), { size: 16, color: "404040" }) }]));
  }
  return table([LABEL_W, VALUE_W], rows);
}

function whereLines(i: ClientIssue, maxPages: number): string[] {
  const where: string[] = [];
  where.push(`${i.pages.length > 1 ? `Pages (${i.pages.length}):` : "Page:"} ${pagesText(i.pages, maxPages)}`);
  if (i.where.length) where.push(`Location: ${i.where.slice(0, 2).map((x) => cut(x, 110)).join("; ")}${i.where.length > 2 ? ` (+${i.where.length - 2} more)` : ""}`);
  if (i.devices.length) where.push(`Device${i.devices.length > 1 ? "s" : ""}: ${i.devices.join(", ")}`);
  return where;
}

function shortPage(u: string) {
  try { const x = new URL(u); return x.pathname === "/" ? "home page" : decodeURIComponent(x.pathname); } catch { return u; }
}

const errorsOf = (m: ReportModel) => m.issues.filter((i) => i.kind === "error");
/** Additional Observations: warnings and suggestions (never confirmed issues). */
const warningsOf = (m: ReportModel) => m.issues.filter((i) => i.kind !== "error");

/** Page 1: title, information table, confirmed-issue counts, observation count, coverage note. */
function summaryBlocks(m: ReportModel): Block[] {
  const out: Block[] = [];
  const errors = errorsOf(m), warnings = warningsOf(m);
  out.push(para({ text: m.title, size: 40, bold: true, color: NAVY }, W, { after: 40 }));
  out.push(para({ text: m.host, size: 24, color: GREY }, W, { after: 200 }));
  out.push(table([2600, W - 2600], m.info.map((r) => row([
    { width: 2600, fill: LIGHT, paras: txt(r.label, { bold: true, size: 19 }) },
    { width: W - 2600, paras: txt(r.value, { size: 19 }) },
  ]))));
  const c = priorityCounts(errors);
  const tile = (label: string, n: number, fill: string, color: string) => ({ width: W / 4, fill, paras: (w: number) => [
    para({ text: String(n), size: 36, bold: true, color }, w, { after: 0, align: AlignmentType.CENTER }),
    para({ text: label, size: 17, bold: true, color }, w, { after: 0, align: AlignmentType.CENTER }),
  ] });
  out.push(para({ text: "", size: 8 }, W, { after: 120 }));
  out.push(table([W / 4, W / 4, W / 4, W / 4], [row([
    tile("Confirmed issues", errors.length, NAVY, "FFFFFF"),
    tile("High priority", c.High, PRIORITY_STYLE.High.fill, PRIORITY_STYLE.High.text),
    tile("Medium priority", c.Medium, PRIORITY_STYLE.Medium.fill, PRIORITY_STYLE.Medium.text),
    tile("Low priority", c.Low, PRIORITY_STYLE.Low.fill, PRIORITY_STYLE.Low.text),
  ])]));
  if (warnings.length) out.push(para({ text: `Additional observations (warnings and suggestions): ${warnings.length} — listed after the confirmed issues and not counted above.`, size: 18, color: "404040" }, W, { before: 80, after: 0 }));
  for (const line of m.coverage) out.push(para({ text: line, size: 17, italics: true, color: GREY }, W, { before: 60, after: 0 }));
  return out;
}

const LIST_W = [600, 1200, 4300, W - 6100];
/** The list of confirmed issues on page 1 (order to fix them in); split into page-sized tables by the packer. */
function listRows(m: ReportModel, errors: ClientIssue[]): { header: Row; rows: Row[] } {
  const widths = LIST_W;
  const header = row([
    { width: widths[0], fill: NAVY, paras: txt("#", { bold: true, size: 17, color: "FFFFFF" }) },
    { width: widths[1], fill: NAVY, paras: txt("Priority", { bold: true, size: 17, color: "FFFFFF" }) },
    { width: widths[2], fill: NAVY, paras: txt("Issue", { bold: true, size: 17, color: "FFFFFF" }) },
    { width: widths[3], fill: NAVY, paras: txt(m.kind === "website" ? "Pages / devices" : "Devices / where", { bold: true, size: 17, color: "FFFFFF" }) },
  ], { header: true });
  const rows = errors.map((i, n) => {
    const st = PRIORITY_STYLE[i.priority];
    const where = m.kind === "website"
      ? `${i.pages.length === 1 ? shortPage(i.pages[0]) : `${i.pages.length} pages`}${i.devices.length ? ` · ${i.devices.join(", ")}` : ""}`
      : i.devices.length ? i.devices.join(", ") : i.area === "Page speed" ? "All devices" : "Whole page";
    return row([
      { width: widths[0], paras: txt(String(n + 1), { size: 18 }) },
      { width: widths[1], fill: st.fill, paras: txt(i.priority, { bold: true, size: 18, color: st.text }) },
      { width: widths[2], paras: txt(cut(i.title, 90), { size: 18 }) },
      { width: widths[3], paras: txt(cut(where, 60), { size: 17, color: "404040" }) },
    ]);
  });
  return { header, rows };
}

const OBS_W = [2900, 1900, 2738, W - 7538];
/** Additional Observations: one compact row per warning, with its evidence (small screenshot or the recorded observation). */
function observationRows(warnings: ClientIssue[]): { header: Row; rows: Row[] } {
  const header = row(["Observation", "Where", "Evidence", "Suggestion"].map((t, k) => ({ width: OBS_W[k], fill: "595959", paras: txt(t, { bold: true, size: 17, color: "FFFFFF" }) })), { header: true });
  const rows = warnings.map((i) => {
    const st = PRIORITY_STYLE[i.priority];
    const shots = readableShots(i, 1);
    const evidence = (w: number): Para[] => shots.length
      ? shotParas(shots, w, 90, true)
      : [para({ text: [...i.tech.slice(0, 1).map((t) => cut(t, 140)), ...i.items.slice(0, 3).map((x) => `• ${cut(x.label, 50)}${x.detail ? ` — ${cut(x.detail, 60)}` : ""}`)].join("\n") + (i.items.length > 3 ? `\n…and ${i.items.length - 3} more` : ""), size: 15, color: "404040" }, w, { after: 0 })];
    return row([
      { width: OBS_W[0], paras: (w) => [para([{ text: `${i.kind === "suggestion" ? "Suggestion" : i.priority}  `, size: 16, bold: true, color: i.kind === "suggestion" ? "5B21B6" : st.text }, { text: i.title, size: 18, bold: true }], w, { after: 20 }), para({ text: i.what, size: 16 }, w, { after: 0 })] },
      { width: OBS_W[1], paras: txt(whereLines(i, 1).map((l) => cut(l, 90)).join("\n"), { size: 15 }) },
      { width: OBS_W[2], paras: evidence },
      { width: OBS_W[3], paras: txt(i.fix, { size: 16 }) },
    ]);
  });
  return { header, rows };
}

interface Plan { pages: Block[][]; placed: number; listed: number; obsShown: number }

/**
 * Packs the report onto at most MAX_PAGES pages: summary, the list of confirmed issues, one card per listed issue, then
 * the Additional Observations. `size` (0…2·issues) sets the card sizes, see cardMode; `limit` caps the issues listed.
 * Deterministic: the same model always gives the same layout.
 */
function layout(m: ReportModel, size: number, limit = Infinity): Plan {
  const pages: Block[][] = [[]];
  let used = 0;
  // the last page keeps room for the closing note (shown only when not everything fits)
  const room = () => BODY_H - used - (pages.length === MAX_PAGES ? NOTE_H : 0);
  const newPage = () => { if (pages.length >= MAX_PAGES) return false; pages.push([]); used = 0; return true; };
  const put = (b: Block) => { pages[pages.length - 1].push(b); used += b.h; };
  const errors = errorsOf(m).slice(0, limit), warnings = warningsOf(m);

  for (const b of summaryBlocks(m)) put(b);
  let listed = 0, placed = 0;
  if (!errorsOf(m).length) {
    put(para({ text: "No confirmed issues found.", size: 28, bold: true, color: "2E7D32" }, W, { before: 360, after: 80 }));
    put(para({ text: "None of the completed checks failed with recorded evidence. Areas that were not tested are listed above.", size: 19, color: GREY }, W, { after: 0 }));
  } else if (errors.length) {
    // issue list: header + rows, continued on page 2 when needed (header repeated); at most LIST_PAGES pages so that
    // there is always room for the detail cards of the most important issues
    const head = para({ text: "Issues to fix, in order of priority", size: 26, bold: true, color: NAVY }, W, { before: 240, after: 100, keepNext: true });
    const { header, rows } = listRows(m, errors);
    let chunk: Row[] = [];
    const flush = () => { if (chunk.length) put(table(LIST_W, [header, ...chunk])); chunk = []; };
    put(head);
    let chunkH = header.h + 40;
    for (const r of rows) {
      if (chunkH + r.h > room()) {
        flush();
        if (pages.length >= LIST_PAGES || !newPage()) break;
        chunkH = header.h + 40;
      }
      chunk.push(r);
      chunkH += r.h;
      listed++;
    }
    flush();

    // issue cards: from page 2 (page 1 stays a summary); after a long list, on the same page when there is room.
    // Only listed issues get a card, in the same order and with the same number.
    if (pages.length > 1 || newPage()) {
      const firstCard = card(errors[0], 1, cardMode(0, size, errors.length));
      if (room() >= 900 + Math.min(firstCard.h, 4000) || newPage()) {
        put(para({ text: "Issue details", size: 30, bold: true, color: NAVY }, W, { after: 120, keepNext: true }));
        for (let n = 0; n < listed; n++) {
          const c = card(errors[n], n + 1, cardMode(n, size, errors.length));
          const gap = para({ text: "", size: 8 }, W, { after: 140 });
          if (c.h + gap.h > room()) {
            if (c.h + gap.h > BODY_H - NOTE_H || !newPage()) break;
            if (c.h + gap.h > room()) break;
          }
          put(c);
          put(gap);
          placed++;
        }
      }
    }
  }

  // Additional Observations (warnings), after the confirmed issues; each row keeps its evidence
  let obsShown = 0;
  if (warnings.length) {
    const head = [
      para({ text: "Additional Observations", size: 26, bold: true, color: "404040" }, W, { before: 200, after: 40, keepNext: true }),
      para({ text: "Warnings found with evidence, and suggestions for uncertain findings. They are not confirmed errors and are not counted in the issue totals.", size: 17, italics: true, color: GREY }, W, { after: 80, keepNext: true }),
    ];
    const { header, rows } = observationRows(warnings);
    const headH = head.reduce((a, b) => a + b.h, 0);
    if (room() < headH + header.h + rows[0].h + 40) newPage();
    if (room() >= headH + header.h + rows[0].h + 40) {
      head.forEach(put);
      let chunk: Row[] = [];
      let chunkH = header.h + 40;
      const flush = () => { if (chunk.length) put(table(OBS_W, [header, ...chunk])); chunk = []; };
      for (const r of rows) {
        if (chunkH + r.h > room()) {
          flush();
          if (!newPage()) break;
          chunkH = header.h + 40;
          if (chunkH + r.h > room()) break;
        }
        chunk.push(r);
        chunkH += r.h;
        obsShown++;
      }
      flush();
    }
  }
  return { pages, placed, listed, obsShown };
}

/**
 * Card size of issue `n` for a size level 0…2·count: 2·count = every card full, count = every card small, 0 = every card
 * text. Lower levels shrink the lowest-priority cards first. Larger levels never take less room.
 */
function cardMode(n: number, size: number, count: number): CardMode {
  if (n < size - count) return "full";
  if (n < size) return "small";
  return "text";
}

/**
 * The best layout within MAX_PAGES. Every listed confirmed issue gets a card with its evidence, and the Additional
 * Observations fit when possible; within that, cards are as large as possible (screenshots before text evidence).
 * When even text cards do not fit, fewer issues are listed: an issue is never shown without its evidence.
 */
function bestLayout(m: ReportModel): Plan & { note?: string } {
  const n = errorsOf(m).length;
  const w = warningsOf(m).length;
  const cardsFit = (p: Plan) => p.placed >= p.listed;
  const allFit = (p: Plan) => cardsFit(p) && p.obsShown >= w;
  /** The largest size level whose layout satisfies `ok` (layouts get bigger with the level), or null. */
  const largest = (limit: number, ok: (p: Plan) => boolean): Plan | null => {
    const top = 2 * Math.min(n, limit);
    const first = layout(m, top, limit);
    if (ok(first)) return first;
    let best = layout(m, 0, limit);
    if (!ok(best)) return null;
    let lo = 1, hi = top - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      const p = layout(m, mid, limit);
      if (ok(p)) { best = p; lo = mid + 1; } else hi = mid - 1;
    }
    return best;
  };
  let limit = Infinity;
  let plan: Plan | null = null;
  for (let guard = 0; guard < 60 && !plan; guard++) {
    plan = largest(limit, allFit) ?? largest(limit, cardsFit);
    if (!plan) {
      // not every listed issue gets a card even with text evidence: list fewer issues
      const p = layout(m, 0, limit);
      limit = Math.max(1, Math.min(p.placed, p.listed - 1));
      if (p.listed <= 1) plan = p;
    }
  }
  plan ??= layout(m, 0, 1);
  const notes: string[] = [];
  if (plan.listed < n) notes.push(`This 5-page report shows the ${plan.listed} most important of the ${n} confirmed issues with their evidence; the other ${n - plan.listed} (lower priority) are in the online report and the JSON export.`);
  if (plan.obsShown < w) notes.push(`${w - plan.obsShown} further observation(s) are in the online report and the JSON export.`);
  return { ...plan, note: notes.join(" ") || undefined };
}

// ---------------------------------------------------------------- document
async function render(model: ReportModel): Promise<{ buffer: Buffer; pages: number; cards: number; observations: number; errors: number; warnings: number }> {
  // an issue or observation without evidence this report can show is never reported
  const m = { ...model, issues: model.issues.filter(hasReportEvidence) };
  const { pages, placed, obsShown, note } = bestLayout(m);
  if (note) {
    // the note goes where there is room; a page is never added for it
    const last = pages[pages.length - 1];
    const used = last.reduce((a, b) => a + b.h, 0);
    const p = para({ text: note, size: 17, italics: true, color: GREY }, W, { before: 60, after: 0 });
    if (used + p.h <= BODY_H || pages.length >= MAX_PAGES) last.push(p); // NOTE_H is kept free on the last page
    else pages.push([p]);
  }
  const children: (Paragraph | Table)[] = [];
  pages.forEach((blocks, i) => {
    // an explicit, zero-height break starts every page after the first; blocks never flow past the computed pages
    if (i > 0) children.push(new Paragraph({ pageBreakBefore: true, spacing: { before: 0, after: 0, line: 20, lineRule: "exact" }, children: [new TextRun({ text: "", size: 2 })] }));
    for (const b of blocks) children.push(b.node);
  });
  const small = (text: string, color = GREY) => new TextRun({ text: clean(text), size: 16, color, font: FONT });
  const doc = new Document({
    creator: "AI Website Testing Tool", title: m.title, description: `${m.title} — ${m.host}`,
    styles: { default: { document: { run: { font: FONT, size: 20 }, paragraph: { spacing: { after: 0, line: 240 } } } } },
    sections: [{
      properties: { page: { size: { width: PAGE_W, height: PAGE_H }, margin: { top: MARGIN, bottom: MARGIN, left: MARGIN, right: MARGIN, header: 567, footer: 567 } } },
      headers: { default: new Header({ children: [new Paragraph({ alignment: AlignmentType.RIGHT, children: [small(`${m.title} — ${m.host}`)] })] }) },
      footers: { default: new Footer({ children: [new Paragraph({ alignment: AlignmentType.CENTER, children: [
        small("Page "), new TextRun({ children: [PageNumber.CURRENT], size: 16, color: GREY, font: FONT }), small(" of "), new TextRun({ children: [PageNumber.TOTAL_PAGES], size: 16, color: GREY, font: FONT }),
        small(`   ·   Tested ${m.startedAt.slice(0, 10)}`, "808080"),
      ] })] }) },
      children,
    }],
  });
  return { buffer: Buffer.from(await Packer.toBuffer(doc)), pages: pages.length, cards: Math.max(0, placed), observations: obsShown, errors: errorsOf(m).length, warnings: warningsOf(m).length };
}

/** Builds a report and returns it with its layout facts (number of pages, issue cards shown) — used by tests. */
export async function renderReport(m: ReportModel) {
  return render(m);
}

// ---------------------------------------------------------------- helpers shared by the three report types
function fmtDate(iso: string, tz: string) {
  try {
    return new Intl.DateTimeFormat("en-GB", { dateStyle: "long", timeStyle: "short", timeZone: tz }).format(new Date(iso));
  } catch {
    return iso.slice(0, 16).replace("T", " ");
  }
}
const hostOf = (u: string) => { try { return new URL(u).host.replace(/^www\./, ""); } catch { return u; } };
const reportTz = () => process.env.REPORT_TIMEZONE || Intl.DateTimeFormat().resolvedOptions().timeZone;

/** Plain names of the areas a report tested, for the "not tested" line. */
const AREA: Partial<Record<CategoryId, string>> = {
  seo: "SEO", h1: "main heading", images: "image descriptions", spelling: "spelling", performance: "page speed",
  uiux: "form buttons and galleries", mobile: "layout on mobile, tablet and desktop",
};

function notTestedLine(report: AuditReport): string | undefined {
  const names = report.categories.filter((c) => c.status === "NOT TESTED" && AREA[c.id]).map((c) => AREA[c.id]!);
  return names.length ? `Not tested on this page: ${names.join(", ")}. Problems in these areas cannot be reported.` : undefined;
}

/** "54 / 100" with what the score does and does not include; never presented as complete when parts are missing. */
function scoreValue(report: AuditReport): string {
  const s = report.score;
  if (s.overall === null) return "Not calculated — not enough completed checks for a reliable score.";
  const out = s.categoryScores.filter((c) => !c.included).map((c) => (c.name === "H1" ? "Main heading" : c.name));
  return `${s.overall} / 100${out.length ? ` — based on the scored areas only; not included: ${out.join(", ")}` : ""}`;
}

function phpValue(report: AuditReport): string | undefined {
  const p = report.php;
  if (!p || report.access.httpStatus === undefined) return undefined;
  if (p.version) return `${p.version} (information only)`;
  if (p.conflictingVersions?.length) return "Not confirmed — different versions were reported (information only)";
  return p.used === "No" ? "PHP is not used (information only)" : "Not publicly shown — this is normal and not an issue";
}

const pageTitleOf = (r: AuditReport) => r.categories.find((c) => c.id === "seo")?.checks.find((k) => k.name === "Page title exists" && k.status === "PASS")?.actual;

// ====================================================================== Single Page Testing
export function reportFileName(r: AuditReport) {
  return `Website_QA_Report_${r.startedAt.slice(0, 10)}.docx`;
}

export function singlePageModel(report: AuditReport, jobDir?: string): ReportModel {
  const url = report.finalUrl || report.submittedUrl;
  const when = fmtDate(report.startedAt, report.timezone || reportTz());
  const title = pageTitleOf(report);
  const php = phpValue(report);
  const coverage = [notTestedLine(report)].filter((x): x is string => !!x);
  if (report.status === "FAILED") coverage.unshift(`The page could not be fully tested: ${oneSentence(report.statusNote, 160)}`);
  return {
    kind: "single", title: "Website Test Report", host: hostOf(url), startedAt: report.startedAt, when,
    info: [
      { label: "Website", value: title ? `${hostOf(url)} — ${cut(title, 80)}` : hostOf(url) },
      { label: "Tested URL", value: report.submittedUrl + (report.finalUrl && report.finalUrl !== report.submittedUrl ? `\n(redirected to ${report.finalUrl})` : "") },
      { label: "Testing date", value: when },
      { label: "Testing type", value: "Single Page — only this URL was tested" },
      { label: "Overall score", value: scoreValue(report) },
      ...(php ? [{ label: "PHP version", value: php }] : []),
    ],
    coverage,
    issues: pageIssues(report, url, jobDir),
  };
}

export async function buildDocx(report: AuditReport, jobDir: string): Promise<Buffer> {
  return (await render(singlePageModel(report, jobDir))).buffer;
}

// ====================================================================== Full Website Testing
export function siteReportFileName(r: SiteReport) {
  return `Website_QA_Full_Report_${r.startedAt.slice(0, 10)}.docx`;
}

export function websiteModel(r: SiteReport, pageReports: Map<number, AuditReport>,
  deepData: { reports: Map<number, AuditReport>; dirs: Map<number, string> } = { reports: new Map(), dirs: new Map() }): ReportModel {
  const when = fmtDate(r.startedAt, reportTz());
  // Deep Testing results replace the Fast Scan results of the same page (they are the more complete test of that page)
  const deepByUrl = new Map((r.deep?.pages || []).filter((p) => TESTED_OUTCOMES.includes(p.outcome) && deepData.reports.has(p.no)).map((p) => [p.url, p]));
  const lists: ClientIssue[][] = [];
  for (const p of r.pages) {
    if (deepByUrl.has(p.url)) continue;
    const rep = pageReports.get(p.no);
    if (rep && TESTED_OUTCOMES.includes(p.outcome)) lists.push(pageIssues(rep, p.url));
    else if (p.outcome === "failed" && p.httpStatus && p.httpStatus >= 400) {
      lists.push([{ key: `http-${p.httpStatus}`, kind: "error", area: "Page access", title: `Page cannot be opened (error ${p.httpStatus})`, what: `The page returned error ${p.httpStatus} instead of its content.`,
        fix: httpFix(p.httpStatus), priority: "High", pages: [p.url], devices: [], where: [], items: [], tech: [`HTTP status ${p.httpStatus} received for ${p.finalUrl || p.url}`], shots: [] }]);
    }
  }
  for (const p of deepByUrl.values()) lists.push(pageIssues(deepData.reports.get(p.no)!, p.url, deepData.dirs.get(p.no)));
  // the same title / description / H1 on several pages (one issue per kind, each duplicated value listed)
  for (const kind of ["Title", "Meta description", "H1"] as const) {
    const ds = r.duplicates.filter((d) => d.kind === kind);
    if (!ds.length) continue;
    const word = kind === "Title" ? "page title" : kind === "Meta description" ? "page description" : "main heading";
    lists.push([{ key: `dup-${kind}`, kind: "warning", area: "SEO", title: `Several pages share the same ${word}`, priority: kind === "Title" ? "Medium" : "Low",
      what: `${ds.length} ${word}${ds.length === 1 ? " is" : "s are"} used on more than one page, so Google cannot tell those pages apart.`,
      fix: `Give each listed page its own ${word} that describes that page.`, pages: [...new Set(ds.flatMap((d) => d.pages))], devices: [], where: [],
      items: ds.map((d) => ({ label: `"${cut(d.value, 60)}"`, detail: `used on ${d.pages.length} pages`, page: d.pages[0] })), count: ds.length, tech: [], shots: [] }]);
  }
  const issues = mergePageIssues(lists);

  const tested = r.pages.filter((p) => TESTED_OUTCOMES.includes(p.outcome)).length;
  const notTested = r.pages.length - tested;
  const deepTested = deepByUrl.size;
  const fastRun = r.overallStatus !== "NOT RUN";
  const coverage: string[] = [];
  if (notTested) coverage.push(`${notTested} of ${r.pages.length} selected page(s) could not be tested${r.counts.failed ? ` (${r.counts.failed} failed to load)` : ""}; problems on those pages cannot be reported.`);
  if (!deepTested) coverage.push("Page speed and layout on mobile, tablet and desktop were not tested: they need Deep Testing (a full browser test) of selected pages.");
  else if (deepTested < tested) coverage.push(`Page speed and layout were tested on the ${deepTested} page(s) selected for Deep Testing only; the other pages had the quick scan (SEO, headings, images, spelling).`);
  if (r.discovery?.limited) coverage.push(`${r.counts.discovered} pages were found; ${r.counts.selected} were selected for testing.`);
  return {
    kind: "website", title: "Website Test Report", host: hostOf(r.website), startedAt: r.startedAt, when,
    info: [
      { label: "Website", value: hostOf(r.website) },
      { label: "Website address", value: r.website },
      { label: "Testing date", value: when },
      { label: "Testing type", value: `Full Website — ${[fastRun ? "quick scan of all selected pages" : "", deepTested ? `full browser test of ${deepTested} selected page(s)` : ""].filter(Boolean).join(" + ") || "page discovery only"}` },
      { label: "Pages tested", value: `${tested} of ${r.pages.length} selected page(s)${r.overallStatus === "IN PROGRESS" ? " — testing still in progress" : ""}` },
    ],
    coverage,
    issues,
  };
}

/** Word report of a Full Website Testing job (Fast Website Scan, plus Deep Testing pages when run). */
export async function buildSiteDocx(r: SiteReport, pageReports: Map<number, AuditReport>, _pageDirs: Map<number, string>,
  deepData: { reports: Map<number, AuditReport>; dirs: Map<number, string> } = { reports: new Map(), dirs: new Map() }): Promise<Buffer> {
  return (await render(websiteModel(r, pageReports, deepData))).buffer;
}

// ====================================================================== One page of a website test
export function pageReportFileName(view: PageReportView) {
  return `Page_Report_${pageFileStem(view)}_${(view.testedAt || new Date().toISOString()).slice(0, 10)}.docx`;
}

export function pageModel(view: PageReportView, opts: { website: string; screenshotsDir?: string; report?: AuditReport | null }): ReportModel {
  const tested = view.status === "Completed" && !!opts.report;
  const when = view.testedAt ? fmtDate(view.testedAt, reportTz()) : "Not tested yet";
  let issues: ClientIssue[] = [];
  if (tested) issues = pageIssues(opts.report!, view.url, opts.screenshotsDir);
  else if (view.httpStatus && view.httpStatus >= 400) {
    issues = [{ key: `http-${view.httpStatus}`, kind: "error", area: "Page access", title: `Page cannot be opened (error ${view.httpStatus})`, what: `The page returned error ${view.httpStatus} instead of its content.`,
      fix: httpFix(view.httpStatus), priority: "High", pages: [view.url], devices: [], where: [], items: [], tech: [`HTTP status ${view.httpStatus} received for ${view.finalUrl || view.url}`], shots: [] }];
  }
  const coverage: string[] = [];
  if (!tested) coverage.push(`This page was not fully tested (${view.status.toLowerCase()}${view.statusNote ? `: ${oneSentence(view.statusNote, 140)}` : ""}).`);
  else {
    const nt = notTestedLine(opts.report!);
    if (nt) coverage.push(view.level === "fast" ? `${nt} Run Deep Testing on this page to test them.` : nt);
  }
  const php = tested ? phpValue(opts.report!) : undefined;
  return {
    kind: "page", title: "Page Test Report", host: hostOf(opts.website), startedAt: view.testedAt || new Date().toISOString(), when,
    info: [
      { label: "Website", value: hostOf(opts.website) },
      { label: "Page", value: `${view.title}\n${view.url}` },
      { label: "Testing date", value: when },
      { label: "Testing type", value: `Page of a Full Website test — ${view.level === "fast" ? "quick scan" : "full browser test (Deep Testing)"}` },
      ...(tested && view.level === "full" ? [{ label: "Overall score", value: scoreValue(opts.report!) }] : []),
      ...(php ? [{ label: "PHP version", value: php }] : []),
    ],
    coverage,
    issues,
  };
}

/** Word report of ONE page of a website test. Screenshots are embedded for Deep Testing pages when `screenshotsDir` is given. */
export async function buildPageDocx(view: PageReportView, opts: { website: string; screenshotsDir?: string; report?: AuditReport | null }): Promise<Buffer> {
  return (await render(pageModel(view, opts))).buffer;
}
