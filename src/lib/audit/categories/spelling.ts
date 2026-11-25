import nspell from "nspell";
import { config } from "../../config";
import { chk, fail, makeCategory, notTested, pass, trunc } from "../common";
import type { Raw } from "../collect";
import type { Category, Check, SpellingRow } from "../types";

type Speller = ReturnType<typeof nspell>;
let spellers: Promise<Speller[]> | null = null;

async function loadSpellers(): Promise<Speller[]> {
  if (!spellers) {
    spellers = (async () => {
      const us = (await import("dictionary-en")).default as unknown as { aff: Uint8Array; dic: Uint8Array };
      const gb = (await import("dictionary-en-gb")).default as unknown as { aff: Uint8Array; dic: Uint8Array };
      return [nspell(Buffer.from(us.aff), Buffer.from(us.dic)), nspell(Buffer.from(gb.aff), Buffer.from(gb.dic))];
    })();
  }
  return spellers;
}

/** Common web/business words missing from the Hunspell dictionaries; never flagged. */
const ALLOW = new Set(`
ecommerce online offline website websites webinar webinars blog blogs blogging vlog app apps wifi email emails emailing inbox
login logout signup checkout covid selfie hashtag hashtags emoji emojis startup startups fintech edtech saas seo sem ppc cta ui ux
api apis smartphone smartphones chatbot chatbots lakh lakhs crore crores rupee rupees namaste ayurveda ayurvedic whatsapp youtube
instagram facebook linkedin twitter google gmail okay cookie cookies dropdown onboarding upskilling upskill reskilling wellbeing
workspace coworking metaverse influencer influencers microsite homepage webpage webpages wordpress shopify plugin plugins nonprofit
timeline analytics dashboard dashboards gamification hackathon hackathons offsite offsites workcation workcations icebreaker icebreakers
leaderboard leaderboards microlearning elearning eligibility omnichannel cybersecurity blockchain fullstack frontend backend devops
javascript typescript nodejs reactjs nextjs mysql mongodb kubernetes docker cloud hosting subdomain subdomains cpanel ssl vps
roadmap roadmaps trainings learnings upskilled reskilled rebrand rebranded rebranding ebook ebooks podcast podcasts livestream
livestreams skillset skillsets mindset mindsets healthcare skincare haircare eyewear workflow workflows walkthrough walkthroughs
whitepaper whitepapers infographic infographics touchpoint touchpoints stakeholder stakeholders scalable scalability usability
customisable customizable customisation customization personalised personalized geolocation multilingual unsubscribe opt
`.split(/\s+/).filter(Boolean));

const VOWELS = new Set("aeiou");
/** Prefixes / suffixes used only to recognise valid derived forms that the dictionaries do not list. */
const PREFIXES = ["re", "un", "up", "co", "pre", "non", "multi", "sub", "over", "under", "self", "out", "post", "inter", "micro", "mini", "eco", "cyber", "e"];

/**
 * True when an unknown word is still a valid English form built from dictionary words:
 * a plural (trainings, roadmaps), a prefixed word (upskilled, rebranding) or a closed compound (roadmap, skillset).
 * Such words are never reported — the checker only reports words it is certain are misspelt.
 */
export function isValidDerivedForm(w: string, known: (x: string) => boolean): boolean {
  // plurals / third-person forms of known words
  if (w.length > 4 && w.endsWith("s") && !w.endsWith("ss")) {
    if (known(w.slice(0, -1))) return true;
    if (w.endsWith("es") && known(w.slice(0, -2))) return true;
    if (w.endsWith("ies") && known(w.slice(0, -3) + "y")) return true;
  }
  // prefixed forms: the remaining stem must be a real word of at least 5 letters (so "untill" ≠ "un" + "till")
  for (const p of PREFIXES) {
    const rest = w.slice(p.length);
    if (w.startsWith(p) && rest.length >= 5 && (known(rest) || isCompound(rest, known))) return true;
  }
  return isCompound(w, known) || (w.endsWith("s") && w.length > 6 && isCompound(w.slice(0, -1), known));
}

/** Closed compound of two dictionary words, each at least 3 letters (road+map, skill+set, work+flow). */
function isCompound(w: string, known: (x: string) => boolean): boolean {
  if (w.length < 6) return false;
  for (let i = 3; i <= w.length - 3; i++) if (known(w.slice(0, i)) && known(w.slice(i))) return true;
  return false;
}

/**
 * How plausible it is that `b` is the intended spelling of `a`, as a typing/spelling slip.
 * 0.5 = classic slip (swapped letters, wrong vowel, missing/extra doubled letter), 1 = other single edit, 2 = two edits.
 */
export function slipCost(a: string, b: string): number {
  const d = damerau(a, b);
  if (d !== 1) return d;
  if (a.length === b.length) {
    const diff = [...a].map((c, i) => (c === b[i] ? -1 : i)).filter((i) => i >= 0);
    if (diff.length === 2) return 0.5; // transposition (recieve → receive)
    if (diff.length === 1 && VOWELS.has(a[diff[0]]) && VOWELS.has(b[diff[0]])) return 0.5; // vowel slip (benifit → benefit)
    return 1;
  }
  const [long, short] = a.length > b.length ? [a, b] : [b, a];
  let i = 0;
  while (i < short.length && long[i] === short[i]) i++;
  const c = long[i];
  if (long[i - 1] === c || long[i + 1] === c) return 0.5; // doubled letter (accomodation → accommodation)
  return 1;
}

const LATIN = new Set("lorem ipsum dolor amet consectetur adipiscing elit eiusmod tempor incididunt labore dolore magna aliqua enim minim veniam quis nostrud exercitation ullamco laboris nisi aliquip commodo consequat duis aute irure reprehenderit voluptate velit esse cillum fugiat nulla pariatur excepteur sint occaecat cupidatat proident culpa officia deserunt mollit anim".split(" "));

export function damerau(a: string, b: string): number {
  const d: number[][] = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1);
    }
  }
  return d[a.length][b.length];
}

const URL_EMAIL = /(https?:\/\/\S+|www\.\S+|\S+@\S+\.\S+|\b\S+\.(com|in|org|net|io|co|ai|dev)\b\S*)/gi;
const WORD = /[A-Za-z][A-Za-z'’]*[A-Za-z]/g;

export interface TextSource { text: string; location: string }

/**
 * The one correction the word is certainly a misspelling of, or null when uncertain.
 * Uncertain = no close dictionary suggestion, or two equally plausible corrections (e.g. "wich" → which / winch).
 */
function confidentCorrection(w: string, suggestions: string[]): string | null {
  const scored = new Map<string, number>();
  for (const s of suggestions) {
    if (/[A-Z]/.test(s[0]) || /[\s'-]/.test(s)) continue;
    const ls = s.toLowerCase();
    if (ls === w || scored.has(ls)) continue;
    const cost = slipCost(w, ls);
    if (cost <= 1 || (cost === 2 && w.length >= 8)) scored.set(ls, cost);
  }
  if (!scored.size) return null;
  const best = Math.min(...scored.values());
  const top = [...scored].filter(([, c]) => c === best).map(([s]) => s);
  return top.length === 1 ? top[0] : null;
}

/** Pure function so it can be unit tested. */
export async function findSpellingMistakes(sources: TextSource[], opts: { hostTokens?: string[]; allow?: string[] } = {}): Promise<SpellingRow[]> {
  const [us, gb] = await loadSpellers();
  const known = (w: string) => us.correct(w) || gb.correct(w) || us.correct(w.toLowerCase()) || gb.correct(w.toLowerCase());
  const allow = new Set([...ALLOW, ...(opts.allow || []), ...config.spellingAllowlist, ...(opts.hostTokens || [])]);
  const all = sources.map((s) => s.text).join(" ");
  // words capitalised mid-sentence anywhere are treated as proper nouns (names, brands, places)
  const proper = new Set<string>();
  for (const m of all.matchAll(/(?<=[a-z,;] )[A-Z][a-z]+/g)) proper.add(m[0].toLowerCase());
  const freq = new Map<string, number>();
  for (const m of all.matchAll(WORD)) freq.set(m[0].toLowerCase(), (freq.get(m[0].toLowerCase()) || 0) + 1);
  const found = new Map<string, SpellingRow>();
  const cache = new Map<string, string | null>();
  for (const src of sources) {
    const text = src.text.replace(URL_EMAIL, " ");
    for (const m of text.matchAll(WORD)) {
      let tok = m[0].replace(/’/g, "'");
      if (!/n't$/i.test(tok)) tok = tok.replace(/'(s|d|ll|re|ve|m)$/i, "");
      if (tok.length < 4 || tok.includes("'")) continue;
      if (tok === tok.toUpperCase()) continue; // acronyms
      if (/[A-Z]/.test(tok.slice(1))) continue; // camelCase / brand names
      if (/^[A-Z]/.test(tok)) {
        const before = text.slice(0, m.index).trimEnd();
        if (before && !/[.!?:"“]$/.test(before)) continue; // capitalised mid-sentence → proper noun
      }
      const w = tok.toLowerCase();
      if (allow.has(w) || proper.has(w) || LATIN.has(w)) continue; // lorem-ipsum is reported as placeholder text, not spelling
      if (known(tok)) continue;
      if ((freq.get(w) || 0) >= 3) continue; // repeated unusual term: a deliberate name/jargon
      let fix = cache.get(w);
      if (fix === undefined) {
        fix = isValidDerivedForm(w, known) ? null : confidentCorrection(w, [...us.suggest(w), ...gb.suggest(w)]);
        cache.set(w, fix);
      }
      if (!fix) continue; // valid derived word, or no single confident correction → never reported
      // Definite (FAIL) only for a lower-case word that is a classic slip of one dictionary word (swapped letters, wrong
      // vowel, missing/extra doubled letter). A capitalised word may be a name, surname, brand or place ("Manish" is not
      // "mannish") → SUGGESTION, and no correction is guessed. A less certain slip → SUGGESTION with its correction.
      const capital = /^[A-Z]/.test(tok);
      const kind: SpellingRow["kind"] = !capital && slipCost(w, fix) <= 0.5 ? "error" : "suggestion";
      const correct = capital ? "—" : fix;
      const key = `${w}|${src.location}`;
      if (found.has(key)) continue;
      const sentences = src.text.split(/(?<=[.!?])\s+/);
      let ctx = sentences.find((s) => s.includes(m[0])) || src.text;
      if (ctx.length > 200) { const i = ctx.indexOf(m[0]); ctx = (i > 90 ? "…" : "") + ctx.slice(Math.max(0, i - 90), i + 100) + "…"; }
      found.set(key, { no: 0, incorrect: tok, correct, location: src.location, context: ctx, kind });
    }
  }
  return [...found.values()].map((r, i) => ({ ...r, no: i + 1 }));
}

export async function spellingCategory(raw: Raw): Promise<{ cat: Category; rows: SpellingRow[] }> {
  const dom = raw.dom;
  if (!dom) return { cat: makeCategory("spelling", [notTested("Spelling check", raw.domError || "Page not rendered.")]), rows: [] };
  if (dom.lang && !/^en\b/i.test(dom.lang)) {
    return { cat: makeCategory("spelling", [notTested("Spelling check", `Page language is "${dom.lang}"; only English spelling can be checked.`)]), rows: [] };
  }
  const checks: Check[] = [];
  const sources: TextSource[] = dom.textBlocks.map((b) => ({ text: b.text, location: b.section + (b.tag && /^h[1-6]$/.test(b.tag) ? ` (${b.tag.toUpperCase()})` : "") }));
  for (const e of dom.extraText) sources.push({ text: e.text, location: `${e.section} (${e.kind})` });
  for (const im of dom.images) if (im.hasAlt && im.alt?.trim()) sources.push({ text: im.alt, location: `${im.section} (image alt text)` });
  const host = new URL(raw.fetch?.finalUrl || raw.submittedUrl).hostname.replace(/^www\./, "");
  const hostTokens = host.split(/[.-]/).filter((x) => x.length > 2);
  let rows: SpellingRow[] = [];
  try {
    rows = await findSpellingMistakes(sources, { hostTokens });
  } catch (e) {
    return { cat: makeCategory("spelling", [notTested("Spelling check", `Spell checker failed: ${trunc((e as Error).message, 120)}`)]), rows: [] };
  }
  const words = sources.reduce((n, s) => n + (s.text.match(WORD)?.length || 0), 0);
  const areas: [string, (loc: string) => boolean][] = [
    ["Spelling in headings", (l) => /\(H[1-6]\)$/.test(l)],
    ["Spelling in buttons, navigation, form labels and placeholders", (l) => /^(Navigation|Header|Form)|\((Button|Placeholder)\)$/.test(l) && !/\(H[1-6]\)$/.test(l)],
    ["Spelling in image alt text", (l) => /\(image alt text\)$/.test(l)],
    ["Spelling in footer", (l) => /^Footer/.test(l) && !/\((image alt text|Button|Placeholder|H[1-6])\)$/.test(l)],
  ];
  const specific = [...areas];
  const inArea = (l: string) => specific.some(([, f]) => f(l));
  areas.push(["Spelling in body text (paragraphs and other visible text)", (l) => !inArea(l)]);
  for (const [name, f] of areas) {
    const srcCount = sources.filter((s) => f(s.location)).length;
    // only definite misspellings fail a check (and count in the score); suggestions are listed separately
    const hits = rows.filter((r) => f(r.location) && r.kind !== "suggestion");
    if (!srcCount) { checks.push(chk({ name, status: "NOT APPLICABLE", basis: "none", finding: "No visible text of this type on the page." })); continue; }
    if (hits.length) checks.push(fail(name, "Medium", `${hits.length} spelling mistake(s).`, "browser", {
      evidence: hits.slice(0, 10).map((r) => `"${r.incorrect}" → "${r.correct}" (${r.location})`).join("\n"),
      recommendation: `Correct: ${hits.slice(0, 6).map((r) => `${r.incorrect} → ${r.correct}`).join(", ")}.`, why: "Spelling mistakes reduce credibility and trust.", benefit: "More professional, trustworthy content." }));
    else checks.push(pass(name, `No spelling mistakes found (${srcCount} text block(s) checked).`, "browser"));
  }
  void words;
  return { cat: makeCategory("spelling", checks), rows };
}
