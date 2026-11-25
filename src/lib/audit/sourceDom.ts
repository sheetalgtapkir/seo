/**
 * Builds the page data structure the category checks use (DomData) from the raw HTML source with cheerio — no browser.
 * Used by the Fast Website Scan so the existing SEO, H1, image, spelling, content and technical checks can run on the
 * one HTTP response that was already fetched.
 *
 * Source parsing cannot know CSS visibility, rendered sizes, computed styles or content added by JavaScript.
 * "visible" here means "not hidden in the HTML itself" (hidden attribute, inline display:none / visibility:hidden,
 * <template>, hidden inputs). Sizes are unknown (NaN) and style data is empty; the Fast Scan reports every check that
 * depends on them as NOT TESTED instead of passing it.
 */
import * as cheerio from "cheerio";
import type { AnyNode, Element } from "domhandler";
import type { DomData } from "./collect";

// elements whose default display is not inline (they start a new text block, as in the rendered collection)
const BLOCK = new Set(("address article aside blockquote body caption dd details dialog div dl dt fieldset figcaption figure footer form " +
  "h1 h2 h3 h4 h5 h6 header hgroup hr li main nav ol p pre section summary table tbody td tfoot th thead tr ul").split(" "));
// text inside these is not visible page text
const NO_TEXT = new Set("script style noscript code pre textarea svg kbd samp var template head title iframe object select option".split(" "));

type Block = DomData["textBlocks"][number] & { hidden: boolean };

const clean = (s: string) => s.replace(/\s+/g, " ").trim();
const cut = (s: string, n: number) => (s.length > n ? s.slice(0, n) + "…" : s);

function hiddenInSource(el: Element): boolean {
  const a = el.attribs || {};
  if (a.hidden !== undefined || el.name === "template") return true;
  if (el.name === "input" && (a.type || "").toLowerCase() === "hidden") return true;
  return /(^|;)\s*(display\s*:\s*none|visibility\s*:\s*hidden)/i.test(a.style || "");
}

function landmarkOf(el: Element): string {
  const t = el.name, role = (el.attribs?.role || "").toLowerCase();
  if (t === "header" || role === "banner") return "Header";
  if (t === "nav" || role === "navigation") return "Navigation";
  if (t === "footer" || role === "contentinfo") return "Footer";
  if (t === "aside") return "Sidebar";
  if (t === "form") return "Form";
  if (t === "dialog" || role === "dialog") return "Dialog/Popup";
  return "";
}

export function sourceDom(html: string, pageUrl: string): DomData {
  const $ = cheerio.load(html);
  let base = pageUrl;
  const baseHref = $("base[href]").first().attr("href");
  if (baseHref) { try { base = new URL(baseHref, pageUrl).href; } catch { /* keep the page URL */ } }
  const abs = (u: string) => { try { return new URL(u, base).href; } catch { return u || ""; } };
  const sel = (el: Element) => {
    const s = el.name;
    if (el.attribs?.id) return `${s}#${el.attribs.id}`;
    const cls = (el.attribs?.class || "").trim().split(/\s+/).filter(Boolean).slice(0, 2);
    return cls.length ? `${s}.${cls.join(".")}` : s;
  };
  const textOf = (el: Element) => clean($(el).text());
  const label = (el: Element, n: number) => {
    let t = textOf(el) || el.attribs?.value || el.attribs?.["aria-label"] || el.attribs?.title || el.attribs?.alt || "";
    if (!t) t = $(el).find("img[alt]").first().attr("alt") || "";
    return cut(clean(t), n);
  };

  // <title> elements inside inline SVGs are image captions, not the page title
  const titleEl = $("title").toArray().find((e) => $(e).closest("svg").length === 0);
  const d: DomData = {
    url: pageUrl,
    title: titleEl ? clean($(titleEl).text()) : "",
    lang: ($("html").attr("lang") || "").trim(),
    headings: [], images: [], links: [], forms: [], textBlocks: [], extraText: [], buttons: [],
    fontFamilies: {}, paragraphFontSizes: {}, pseudoHeadings: [], dupIds: [], gaps: [], docHeight: 0, landmarks: {}, bodyText: "",
  };
  const blocks: Block[] = [];
  let lastHeading = "";
  const sectionOf = (land: string) => {
    const h = lastHeading ? `"${cut(lastHeading, 60)}"` : "";
    if (land && h) return `${land} (after heading ${h})`;
    if (land) return land;
    if (h) return `Section ${h}`;
    return "Top of page";
  };

  interface Ctx { land: string; chrome: boolean; hidden: boolean; noText: boolean; block: Block | null }
  const walk = (node: AnyNode, ctx: Ctx) => {
    if (node.type === "text") {
      if (!ctx.noText && !ctx.hidden && ctx.block) ctx.block.text += (node as unknown as { data: string }).data;
      return;
    }
    if (node.type !== "tag" && node.type !== "script" && node.type !== "style") return;
    const el = node as Element;
    const tag = el.name.toLowerCase();
    const a = el.attribs || {};
    const role = (a.role || "").toLowerCase();
    const hidden = ctx.hidden || hiddenInSource(el);
    const land = landmarkOf(el) || ctx.land;
    const chrome = ctx.chrome || ["header", "nav", "footer"].includes(tag) || role === "navigation" || role === "contentinfo";
    if (/^h[1-4]$/.test(tag) && !hidden) { const t = textOf(el); if (t) lastHeading = t; }
    const section = sectionOf(land);

    if (/^h[1-6]$/.test(tag)) d.headings.push({ level: Number(tag[1]), text: textOf(el).slice(0, 200), visible: !hidden, sel: sel(el) });
    if (tag === "img") {
      const $el = $(el);
      const link = $el.closest("a,button,[role=button]").get(0) as Element | undefined;
      let linkText = "";
      if (link) {
        const c = $(link).clone();
        c.find("img").remove();
        linkText = clean(c.text()) || link.attribs?.["aria-label"] || link.attribs?.title || "";
      }
      const srcset = (a.srcset || a["data-srcset"] || "").split(",")[0]?.trim().split(/\s+/)[0] || "";
      const src = a.src || a["data-src"] || a["data-lazy-src"] || srcset;
      const dim = (v?: string) => (v && /^\d+(\.\d+)?$/.test(v.trim()) ? Number(v) : NaN);
      d.images.push({
        src: abs(src), rawSrc: a.src || "", hasAlt: a.alt !== undefined, alt: a.alt ?? null, role,
        ariaHidden: $el.closest('[aria-hidden="true"]').length > 0, w: dim(a.width), h: dim(a.height), nw: 0, nh: 0,
        complete: false, visible: !hidden, loading: (a.loading || "").toLowerCase(), widthAttr: a.width !== undefined, heightAttr: a.height !== undefined,
        aboveFold: false, inLink: !!link, linkText, sel: sel(el), section,
      });
    }
    if (tag === "a" && a.href !== undefined) {
      d.links.push({ href: abs(a.href), raw: a.href, text: label(el, 80), rel: (a.rel || "").toLowerCase(), target: a.target || "", visible: !hidden, section, sel: sel(el) });
    }
    if (tag === "form") {
      const $f = $(el);
      const fields = $f.find("input,select,textarea").toArray().map((x) => x as Element)
        .filter((i) => !["hidden", "submit", "button", "reset", "image"].includes((i.attribs.type || "").toLowerCase()))
        .map((i) => {
          const id = i.attribs.id;
          const lab = (id ? $(`label[for="${id.replace(/"/g, '\\"')}"]`).first().text() : "") || $(i).closest("label").text();
          return { tag: i.name, type: (i.attribs.type || "").toLowerCase(), name: i.attribs.name || "", label: cut(clean(lab), 100),
            ariaLabel: i.attribs["aria-label"] || i.attribs["aria-labelledby"] || "", placeholder: i.attribs.placeholder || "",
            required: i.attribs.required !== undefined || i.attribs["aria-required"] === "true", visible: !hidden && !hiddenInSource(i), w: NaN, h: NaN, sel: sel(i) };
        });
      d.forms.push({ action: a.action ? abs(a.action) : pageUrl, method: (a.method || "get").toLowerCase(), fields, visible: !hidden, section, sel: sel(el),
        submitTexts: $f.find("button,input[type=submit]").toArray().map((b) => label(b as Element, 40)) });
    }
    if (!hidden && (tag === "input" || tag === "textarea") && a.placeholder) d.extraText.push({ kind: "Placeholder", text: a.placeholder, section });
    if (!hidden && tag === "input" && ["submit", "button"].includes((a.type || "").toLowerCase()) && a.value) d.extraText.push({ kind: "Button", text: a.value, section });
    const isButton = tag === "button" || role === "button" || (tag === "input" && ["submit", "button"].includes((a.type || "").toLowerCase())) ||
      (tag === "a" && /btn|button|cta/i.test(a.class || ""));
    if (isButton && !hidden && d.buttons.length < 200) {
      d.buttons.push({ text: label(el, 50), sel: sel(el), tag, href: tag === "a" && a.href !== undefined ? abs(a.href) : "", rawHref: a.href || "",
        bg: "", color: "", radius: "", fontSize: "", weight: "", border: "", aboveFold: false, section, w: NaN, h: NaN,
        inNav: $(el).closest("nav,[role=navigation]").length > 0 });
    }

    let block = ctx.block;
    if (BLOCK.has(tag)) {
      block = { text: "", section, tag, landmark: chrome ? "chrome" : "main", hidden };
      blocks.push(block);
    }
    if (tag === "br" && block && !hidden && !ctx.noText) block.text += " ";
    const next: Ctx = { land, chrome, hidden, noText: ctx.noText || NO_TEXT.has(tag), block };
    for (const c of el.children || []) walk(c, next);
  };
  const body = $("body").get(0) as Element | undefined;
  if (body) walk(body, { land: "", chrome: false, hidden: false, noText: false, block: null });

  d.textBlocks = blocks.filter((b) => !b.hidden).map((b) => ({ text: clean(b.text), section: b.section, tag: b.tag, landmark: b.landmark })).filter((b) => b.text);
  d.bodyText = d.textBlocks.map((b) => b.text).join("\n").slice(0, 60000);
  const ids: Record<string, number> = {};
  $("[id]").each((_, e) => { const id = (e as Element).attribs.id; ids[id] = (ids[id] || 0) + 1; });
  d.dupIds = Object.entries(ids).filter(([, v]) => v > 1).map(([k, v]) => `${k} (x${v})`);
  const count = (s: string) => $(s).length;
  const shown = (s: string) => $(s).toArray().filter((e) => !hiddenInSource(e as Element) && $(e).parents().toArray().every((p) => !hiddenInSource(p as Element))).length;
  d.landmarks = {
    main: count("main,[role=main]"), header: count("header,[role=banner]"), nav: count("nav,[role=navigation]"), footer: count("footer,[role=contentinfo]"),
    article: count("article"), section: count("section"), navVisible: shown("nav,[role=navigation]"), footerVisible: shown("footer,[role=contentinfo]"),
  };
  return d;
}

/** Bot-protection / challenge page detection on the source text (same signals as the rendered check). */
export function detectChallenge(dom: DomData): string {
  const t = dom.title.toLowerCase();
  const b = dom.bodyText.slice(0, 3000).toLowerCase();
  const signs = ["just a moment", "attention required", "verify you are human", "access denied", "checking your browser", "are you a robot", "captcha"];
  for (const s of signs) if (t.includes(s)) return s;
  if (b.length < 600) for (const s of signs) if (b.includes(s)) return s;
  return "";
}
