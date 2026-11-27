/**
 * Read-only inspection scripts evaluated inside the rendered page (Chromium via Playwright).
 * The only DOM change is a temporary red highlight box drawn right before a screenshot and
 * removed immediately afterwards. Nothing is submitted or clicked.
 */

const HELPERS = String.raw`
const __vw = document.documentElement.clientWidth || window.innerWidth;
const __vh = window.innerHeight;
const __vis = (el) => {
  if (!el || el.nodeType !== 1 || !el.isConnected) return false;
  if (el.checkVisibility && !el.checkVisibility({checkOpacity: true, checkVisibilityCSS: true,
        opacityProperty: true, visibilityProperty: true})) return false;
  const cs = getComputedStyle(el);
  if (cs.display === 'none' || cs.visibility === 'hidden' || cs.visibility === 'collapse') return false;
  const r = el.getBoundingClientRect();
  return r.width > 1.5 && r.height > 1.5;
};
const __effOpacity = (el) => {
  let o = 1;
  for (let e = el; e && e.nodeType === 1; e = e.parentElement) {
    o *= parseFloat(getComputedStyle(e).opacity);
    if (o < 0.05) break;
  }
  return o;
};
const __txt = (el, n) => {
  let t = (el.innerText || el.value || el.getAttribute('aria-label') || el.getAttribute('title') ||
           el.getAttribute('alt') || '').trim().replace(/\s+/g, ' ');
  if (!t && el.querySelector) { const im = el.querySelector('img[alt]'); if (im) t = (im.getAttribute('alt') || '').trim(); }
  n = n || 50;
  return t.length > n ? t.slice(0, n) + '…' : t;
};
const __sel = (el) => {
  if (!el || el.nodeType !== 1) return '';
  let s = el.tagName.toLowerCase();
  if (el.id) return s + '#' + el.id;
  const cls = (typeof el.className === 'string' ? el.className : (el.getAttribute('class') || ''))
      .trim().split(/\s+/).filter(Boolean).slice(0, 2);
  if (cls.length) s += '.' + cls.join('.');
  return s;
};
const __desc = (el) => {
  const t = __txt(el, 50);
  return __sel(el) + (t ? ' "' + t + '"' : '');
};
const __H = Array.from(document.querySelectorAll('h1,h2,h3,h4')).filter(h => __vis(h));
const __section = (el) => {
  const lm = el.closest('header,nav,footer,aside,form,dialog,[role=banner],[role=navigation],[role=contentinfo],[role=dialog]');
  let land = '';
  if (lm) {
    const t = lm.tagName.toLowerCase(), role = lm.getAttribute('role') || '';
    land = (t === 'header' || role === 'banner') ? 'Header'
         : (t === 'nav' || role === 'navigation') ? 'Navigation'
         : (t === 'footer' || role === 'contentinfo') ? 'Footer'
         : t === 'aside' ? 'Sidebar' : t === 'form' ? 'Form' : 'Dialog/Popup';
  }
  let heading = '';
  for (let i = __H.length - 1; i >= 0; i--) {
    const h = __H[i];
    if (h === el || h.contains(el) || (h.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING)) {
      const t = (h.innerText || h.textContent || '').trim().replace(/\s+/g, ' ');
      if (t) { heading = t.length > 60 ? t.slice(0, 60) + '…' : t; break; }
    }
  }
  if (land && heading) return land + ' (after heading "' + heading + '")';
  if (land) return land;
  if (heading) return 'Section "' + heading + '"';
  return 'Top of page';
};
const __drect = (r) => ({x: r.left + window.scrollX, y: r.top + window.scrollY, w: r.width, h: r.height});
const __clippedByInner = (el) => {
  for (let a = el.parentElement; a && a !== document.body && a !== document.documentElement; a = a.parentElement) {
    const cs = getComputedStyle(a);
    if (cs.overflowX !== 'visible' || cs.overflow !== 'visible' || (cs.clipPath && cs.clipPath !== 'none')) {
      const ar = a.getBoundingClientRect();
      if (ar.right <= __vw + 2 && ar.left >= -2) return true;
    }
  }
  return false;
};
const __fixedAnc = (el) => {
  for (let e = el; e && e.nodeType === 1; e = e.parentElement) {
    const p = getComputedStyle(e).position;
    if (p === 'fixed' || p === 'sticky') return e;
  }
  return null;
};
`;

const fn = (body: string) => "(args) => {\n" + HELPERS + "\n" + body + "\n}";

export const AUTOSCROLL = fn(String.raw`
return new Promise(resolve => {
  let y = 0, steps = 0;
  const step = Math.max(200, Math.floor(window.innerHeight * 0.8));
  const timer = setInterval(() => {
    y += step; steps++;
    window.scrollTo(0, y);
    const h = Math.max(document.documentElement.scrollHeight, document.body ? document.body.scrollHeight : 0);
    if (y >= h || steps > 60) { clearInterval(timer); window.scrollTo(0, 0); resolve(true); }
  }, 180);
});
`);

export const BLOCK_DETECT = fn(String.raw`
const t = (document.title || '').toLowerCase();
const b = (document.body ? document.body.innerText : '').slice(0, 3000).toLowerCase();
const signs = ['just a moment', 'attention required', 'verify you are human', 'access denied',
               'checking your browser', 'are you a robot', 'captcha'];
for (const s of signs) { if (t.includes(s)) return s; }
if (b.length < 600) { for (const s of signs) { if (b.includes(s)) return s; } }
return '';
`);

/** Large one-shot collection of rendered DOM data (desktop viewport). */
export const COLLECT = fn(String.raw`
const abs = (u) => { try { return new URL(u, location.href).href; } catch (e) { return u || ''; } };
const meta = (sel) => Array.from(document.querySelectorAll(sel)).map(m => m.getAttribute('content') || '');
const headings = Array.from(document.querySelectorAll('h1,h2,h3,h4,h5,h6')).map(h => ({
  level: Number(h.tagName[1]), text: (h.innerText || h.textContent || '').trim().replace(/\s+/g, ' ').slice(0, 200),
  visible: __vis(h), sel: __sel(h)
}));
const images = Array.from(document.images).map(img => {
  const r = img.getBoundingClientRect();
  const link = img.closest('a,button,[role=button]');
  let linkText = '';
  if (link) {
    const c = link.cloneNode(true); c.querySelectorAll('img').forEach(i => i.remove());
    linkText = ((c.textContent || '').trim() || link.getAttribute('aria-label') || link.getAttribute('title') || '').trim();
  }
  const src = img.currentSrc || img.getAttribute('src') || img.getAttribute('data-src') || img.getAttribute('data-lazy-src') || '';
  return {
    src: abs(src), rawSrc: img.getAttribute('src') || '', hasAlt: img.hasAttribute('alt'), alt: img.getAttribute('alt'),
    role: (img.getAttribute('role') || '').toLowerCase(), ariaHidden: !!img.closest('[aria-hidden="true"]'),
    w: Math.round(r.width), h: Math.round(r.height), nw: img.naturalWidth, nh: img.naturalHeight,
    complete: img.complete, visible: __vis(img), loading: (img.getAttribute('loading') || '').toLowerCase(),
    widthAttr: img.hasAttribute('width'), heightAttr: img.hasAttribute('height'),
    aboveFold: r.top + window.scrollY < __vh, inLink: !!link, linkText, sel: __sel(img), section: __section(img)
  };
});
const links = Array.from(document.querySelectorAll('a[href]')).map(a => ({
  href: a.href, raw: a.getAttribute('href') || '', text: __txt(a, 80), rel: (a.getAttribute('rel') || '').toLowerCase(),
  target: a.getAttribute('target') || '', visible: __vis(a), section: __section(a), sel: __sel(a)
}));
const forms = Array.from(document.querySelectorAll('form')).map(f => {
  const fields = Array.from(f.querySelectorAll('input,select,textarea')).filter(i => !['hidden', 'submit', 'button', 'reset', 'image'].includes((i.getAttribute('type') || '').toLowerCase())).map(i => {
    let label = '';
    if (i.labels && i.labels.length) label = Array.from(i.labels).map(l => (l.innerText || '').trim()).join(' ');
    const r = i.getBoundingClientRect();
    return { tag: i.tagName.toLowerCase(), type: (i.getAttribute('type') || '').toLowerCase(), name: i.getAttribute('name') || '',
      label: label.replace(/\s+/g, ' ').slice(0, 100), ariaLabel: i.getAttribute('aria-label') || i.getAttribute('aria-labelledby') || '',
      placeholder: i.getAttribute('placeholder') || '', required: i.required || i.getAttribute('aria-required') === 'true',
      visible: __vis(i), w: Math.round(r.width), h: Math.round(r.height), sel: __sel(i) };
  });
  return { action: f.action || location.href, method: (f.getAttribute('method') || 'get').toLowerCase(), fields,
    visible: __vis(f), section: __section(f), sel: __sel(f),
    submitTexts: Array.from(f.querySelectorAll('button,input[type=submit]')).map(b => __txt(b, 40)) };
});
// visible text blocks
const blocks = new Map();
const blockOf = (el) => {
  for (let e = el; e && e !== document.body; e = e.parentElement) {
    const d = getComputedStyle(e).display;
    if (!d.startsWith('inline') && d !== 'contents') return e;
  }
  return document.body;
};
const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT,
  {acceptNode: n => n.nodeValue.trim().length ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_REJECT});
const visCache = new Map();
let n;
while ((n = walker.nextNode())) {
  const p = n.parentElement;
  if (!p || p.closest('script,style,noscript,code,pre,textarea,svg,kbd,samp,var')) continue;
  let v = visCache.get(p);
  if (v === undefined) { v = __vis(p); visCache.set(p, v); }
  if (!v) continue;
  const b = blockOf(p);
  if (!blocks.has(b)) blocks.set(b, {text: '', section: __section(b), tag: b.tagName.toLowerCase(),
    landmark: b.closest('header,nav,footer,[role=navigation],[role=contentinfo]') ? 'chrome' : 'main'});
  blocks.get(b).text += n.nodeValue;
}
const textBlocks = Array.from(blocks.values()).map(b => ({...b, text: b.text.replace(/\s+/g, ' ').trim()})).filter(b => b.text);
const extraText = [];
document.querySelectorAll('input[placeholder],textarea[placeholder]').forEach(i => { if (__vis(i)) extraText.push({kind: 'Placeholder', text: i.getAttribute('placeholder'), section: __section(i)}); });
document.querySelectorAll('input[type=submit],input[type=button]').forEach(i => { if (__vis(i) && i.value) extraText.push({kind: 'Button', text: i.value, section: __section(i)}); });
// button-like elements and their styles
const btnEls = Array.from(document.querySelectorAll('button,[role=button],input[type=submit],input[type=button],a')).filter(el => {
  if (!__vis(el)) return false;
  if (el.tagName !== 'A') return true;
  const cs = getComputedStyle(el);
  const bg = cs.backgroundColor;
  const cls = (typeof el.className === 'string' ? el.className : '').toLowerCase();
  return /btn|button|cta/.test(cls) || ((bg && bg !== 'rgba(0, 0, 0, 0)' && bg !== 'transparent') && parseFloat(cs.paddingLeft) >= 6) ||
    (cs.borderStyle !== 'none' && parseFloat(cs.borderTopWidth) > 0 && parseFloat(cs.paddingLeft) >= 8);
});
const buttons = btnEls.slice(0, 200).map(el => {
  const cs = getComputedStyle(el); const r = el.getBoundingClientRect();
  return { text: __txt(el, 50), sel: __sel(el), tag: el.tagName.toLowerCase(), href: el.tagName === 'A' ? el.href : '',
    rawHref: el.getAttribute('href') || '', bg: cs.backgroundColor, color: cs.color, radius: cs.borderRadius, fontSize: cs.fontSize,
    weight: cs.fontWeight, border: cs.borderStyle !== 'none' ? cs.borderTopWidth + ' ' + cs.borderColor : 'none',
    aboveFold: r.top + window.scrollY < __vh, section: __section(el), w: Math.round(r.width), h: Math.round(r.height),
    inNav: !!el.closest('nav,[role=navigation]') };
});
// typography
const fam = {}, sizes = {};
for (const b of blocks.keys()) {
  const cs = getComputedStyle(b);
  const f = cs.fontFamily.split(',')[0].replace(/["']/g, '').trim();
  const len = (b.innerText || '').length;
  fam[f] = (fam[f] || 0) + len;
  if (b.tagName === 'P') sizes[cs.fontSize] = (sizes[cs.fontSize] || 0) + 1;
}
// visual headings without heading markup
const pseudo = [];
for (const el of document.querySelectorAll('div,span,p,strong,b')) {
  if (pseudo.length >= 8) break;
  if (el.closest('h1,h2,h3,h4,h5,h6,a,button,label,nav,footer,[role=heading]')) continue;
  let t = ''; for (const c of el.childNodes) { if (c.nodeType === 3) t += c.nodeValue; }
  t = t.trim().replace(/\s+/g, ' ');
  if (t.length < 3 || t.length > 80) continue;
  const cs = getComputedStyle(el); const fs = parseFloat(cs.fontSize); const fw = parseInt(cs.fontWeight) || 400;
  if (!(fs >= 26 || (fs >= 22 && fw >= 600))) continue;
  if (!__vis(el)) continue;
  pseudo.push({ text: t.slice(0, 80), sel: __sel(el), fontSize: Math.round(fs), section: __section(el) });
}
// duplicate ids
const ids = {}; document.querySelectorAll('[id]').forEach(e => { ids[e.id] = (ids[e.id] || 0) + 1; });
const dupIds = Object.entries(ids).filter(([k, v]) => v > 1).map(([k, v]) => k + ' (x' + v + ')');
// large empty vertical gaps
const H = document.documentElement.scrollHeight;
const covered = [];
for (const el of document.querySelectorAll('body *')) {
  if (el.children.length > 0 && !['IMG', 'VIDEO', 'IFRAME', 'SVG', 'CANVAS', 'INPUT', 'BUTTON'].includes(el.tagName)) {
    let direct = false; for (const c of el.childNodes) { if (c.nodeType === 3 && c.nodeValue.trim()) { direct = true; break; } }
    if (!direct) continue;
  }
  const r = el.getBoundingClientRect(); if (r.height < 2 || r.width < 2) continue;
  if (!__vis(el)) continue;
  covered.push([r.top + window.scrollY, r.bottom + window.scrollY]);
}
covered.sort((a, b) => a[0] - b[0]);
const gaps = []; let end = 0;
for (const [s, e] of covered) { if (s - end > __vh * 1.2 && end > 0) gaps.push({ from: Math.round(end), to: Math.round(s), px: Math.round(s - end) }); end = Math.max(end, e); }
if (H - end > __vh * 1.2 && end > 0) gaps.push({ from: Math.round(end), to: Math.round(H), px: Math.round(H - end) });
const vis = (s) => Array.from(document.querySelectorAll(s)).filter(__vis).length;
return {
  url: location.href, title: document.title, lang: document.documentElement.getAttribute('lang') || '',
  headings, images, links, forms, textBlocks, extraText, buttons, fontFamilies: fam, paragraphFontSizes: sizes,
  pseudoHeadings: pseudo, dupIds, gaps: gaps.slice(0, 5), docHeight: H,
  landmarks: { main: document.querySelectorAll('main,[role=main]').length, header: document.querySelectorAll('header,[role=banner]').length,
    nav: document.querySelectorAll('nav,[role=navigation]').length, footer: document.querySelectorAll('footer,[role=contentinfo]').length,
    article: document.querySelectorAll('article').length, section: document.querySelectorAll('section').length,
    navVisible: vis('nav,[role=navigation]'), footerVisible: vis('footer,[role=contentinfo]') },
  bodyText: (document.body ? document.body.innerText : '').slice(0, 60000)
};
`);

// ---------------------------------------------------------------- layout checks
export const HSCROLL = fn(String.raw`
const px = window.scrollX, py = window.scrollY;
window.scrollTo(100000, py);
const sx = window.scrollX;
window.scrollTo(px, py);
const sw = document.documentElement.scrollWidth;
const widened = window.innerWidth > __vw + 1 && sw > __vw + 1;
if (sx < 2 && !widened) return {scrollable: false, vw: __vw, sw};
const cul = [];
for (const el of document.querySelectorAll('body *')) {
  if (['SCRIPT', 'STYLE', 'NOSCRIPT', 'BR', 'TEMPLATE'].includes(el.tagName)) continue;
  const r = el.getBoundingClientRect();
  if (r.width < 1 || r.height < 1) continue;
  const right = r.right + window.scrollX;
  if (right <= __vw + 1) continue;
  const p = el.parentElement;
  if (p && p !== document.body) { const pr = p.getBoundingClientRect(); if (pr.right + window.scrollX > __vw + 1) continue; }
  if (__clippedByInner(el) || __fixedAnc(el)) continue;
  if (!__vis(el)) continue;
  cul.push({desc: __desc(el), sel: __sel(el), tag: el.tagName.toLowerCase(), section: __section(el), over: Math.round(right - __vw), rect: __drect(r)});
}
cul.sort((a, b) => b.over - a.over);
return {scrollable: true, vw: __vw, sw, culprits: cul.slice(0, 4)};
`);

export const CUTOFF = fn(String.raw`
const sel = 'a,button,input,select,textarea,img,video,iframe,form,h1,h2,h3,h4,h5,h6,p,li,label,[role=button]';
const out = [];
for (const el of document.querySelectorAll(sel)) {
  if (out.length >= 5) break;
  if (out.some(o => o.el.contains(el))) continue;
  const r = el.getBoundingClientRect();
  if (r.width < 2 || r.height < 2) continue;
  const right = r.right > __vw + 2 && r.left < __vw - 4;
  const left = r.left < -2 && r.right > 4;
  if (!right && !left) continue;
  if (!__vis(el) || __clippedByInner(el)) continue;
  out.push({el, desc: __desc(el), sel: __sel(el), tag: el.tagName.toLowerCase(), section: __section(el),
            px: right ? Math.round(r.right - __vw) : Math.round(-r.left), side: right ? 'right' : 'left',
            interactive: el.matches('a,button,input,select,textarea,[role=button]'), rect: __drect(r)});
}
return out.map(o => { const c = Object.assign({}, o); delete c.el; return c; });
`);

export const TEXT_OVERLAP = fn(String.raw`
const sx = window.scrollX, sy = window.scrollY;
const items = [];
const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT,
  {acceptNode: n => n.nodeValue.trim().length ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_REJECT});
const visCache = new Map();
const range = document.createRange();
let n;
while ((n = walker.nextNode()) && items.length < 8000) {
  const p = n.parentElement;
  if (!p || ['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEXTAREA', 'OPTION', 'TITLE'].includes(p.tagName)) continue;
  let v = visCache.get(p);
  if (v === undefined) { v = __vis(p) && __effOpacity(p) >= 0.35 && !__fixedAnc(p); visCache.set(p, v); }
  if (!v) continue;
  range.selectNodeContents(n);
  for (const r of range.getClientRects()) {
    if (r.width < 2 || r.height < 2 || r.right < 0 || r.left > __vw) continue;
    items.push({el: p, node: n, x1: r.left + sx, y1: r.top + sy, x2: r.right + sx, y2: r.bottom + sy});
  }
}
items.sort((a, b) => a.y1 - b.y1);
const found = [];
outer: for (let i = 0; i < items.length; i++) {
  const a = items[i];
  for (let j = i + 1; j < items.length; j++) {
    const b = items[j];
    if (b.y1 >= a.y2) break;
    if (a.node === b.node || a.el === b.el || a.el.contains(b.el) || b.el.contains(a.el)) continue;
    const ix = Math.min(a.x2, b.x2) - Math.max(a.x1, b.x1);
    const iy = Math.min(a.y2, b.y2) - Math.max(a.y1, b.y1);
    if (ix <= 0 || iy <= 0) continue;
    const ha = a.y2 - a.y1, hb = b.y2 - b.y1;
    const amin = Math.min((a.x2 - a.x1) * ha, (b.x2 - b.x1) * hb);
    if (ix * iy < 40 || ix * iy < 0.25 * amin || iy < 0.4 * Math.min(ha, hb)) continue;
    if (found.some(f => (f.a.el === a.el && f.b.el === b.el) || (f.a.el === b.el && f.b.el === a.el))) continue;
    found.push({a, b, cx: (Math.max(a.x1, b.x1) + Math.min(a.x2, b.x2)) / 2, cy: (Math.max(a.y1, b.y1) + Math.min(a.y2, b.y2)) / 2});
    if (found.length > 60) break outer;
  }
}
const out = [];
for (const f of found) {
  if (out.length >= 6) break;
  window.scrollTo(0, Math.max(0, f.cy - __vh / 2));
  const t = document.elementFromPoint(f.cx - window.scrollX, f.cy - window.scrollY);
  if (!t) continue;
  if (!(t === f.a.el || t === f.b.el || f.a.el.contains(t) || f.b.el.contains(t))) continue;
  out.push({descA: __desc(f.a.el), descB: __desc(f.b.el), sel: __sel(f.a.el), section: __section(f.a.el),
            rects: [__drect(f.a.el.getBoundingClientRect()), __drect(f.b.el.getBoundingClientRect())]});
}
window.scrollTo(sx, sy);
return out;
`);

export const IMAGE_RENDER = fn(String.raw`
const out = {broken: [], overflow: []};
for (const img of document.images) {
  if (!__vis(img)) continue;
  const r = img.getBoundingClientRect();
  const src = img.currentSrc || img.src;
  if (src && img.complete && img.naturalWidth === 0) {
    out.broken.push({desc: __desc(img), sel: __sel(img), src, section: __section(img), rect: __drect(r)});
    continue;
  }
  const cs = getComputedStyle(img);
  if (cs.position === 'absolute' || cs.position === 'fixed') continue;
  let p = img.parentElement;
  while (p && (getComputedStyle(p).display.startsWith('inline') || getComputedStyle(p).display === 'contents')) p = p.parentElement;
  if (!p || p === document.body) continue;
  const pcs = getComputedStyle(p);
  if (pcs.overflowX !== 'visible' || pcs.overflow !== 'visible' || __clippedByInner(p)) continue;
  const pr = p.getBoundingClientRect();
  const over = r.right - pr.right;
  if (over > 4 && r.width > pr.width + 4) out.overflow.push({desc: __desc(img), sel: __sel(img), section: __section(img), px: Math.round(over), rect: __drect(r), prect: __drect(pr)});
}
out.broken = out.broken.slice(0, 10); out.overflow = out.overflow.slice(0, 6);
return out;
`);

export const TEXT_CLIP = fn(String.raw`
const out = [];
for (const el of document.querySelectorAll('body *')) {
  if (out.length >= 6) break;
  if (['INPUT', 'SELECT', 'TEXTAREA', 'SCRIPT', 'STYLE', 'OPTION', 'SVG', 'IFRAME'].includes(el.tagName)) continue;
  let direct = false;
  for (const c of el.childNodes) { if (c.nodeType === 3 && c.nodeValue.trim().length > 1) { direct = true; break; } }
  if (!direct) continue;
  const cs = getComputedStyle(el);
  const hidX = cs.overflowX === 'hidden' || cs.overflowX === 'clip';
  const hidY = cs.overflowY === 'hidden' || cs.overflowY === 'clip';
  if (!hidX && !hidY) continue;
  if (cs.textOverflow === 'ellipsis') continue;
  if (cs.webkitLineClamp && cs.webkitLineClamp !== 'none') continue;
  if (el.clientWidth <= 2 || el.clientHeight <= 2) continue;
  if (!__vis(el)) continue;
  const ox = el.scrollWidth - el.clientWidth, oy = el.scrollHeight - el.clientHeight;
  if ((hidX && ox > 3) || (hidY && oy > 3)) out.push({desc: __desc(el), sel: __sel(el), section: __section(el), ox, oy, rect: __drect(el.getBoundingClientRect())});
}
return out;
`);

export const SMALL_TEXT = fn(String.raw`
const out = []; let total = 0;
for (const el of document.querySelectorAll('body *')) {
  if (['SUP', 'SUB', 'SCRIPT', 'STYLE', 'OPTION'].includes(el.tagName)) continue;
  let t = ''; for (const c of el.childNodes) { if (c.nodeType === 3) t += c.nodeValue; }
  t = t.trim(); if (t.length < 2) continue;
  const fs = parseFloat(getComputedStyle(el).fontSize);
  if (!(fs < 12) || !__vis(el)) continue;
  const r = el.getBoundingClientRect(); if (r.right < 0 || r.left > __vw) continue;
  total++;
  if (out.length < 5) out.push({desc: __desc(el), sel: __sel(el), fs, section: __section(el), rect: __drect(r)});
}
return {total, examples: out};
`);

export const NAV_CHECK = fn(String.raw`
const navLinks = Array.from(document.querySelectorAll('nav a[href],[role=navigation] a[href]'));
if (navLinks.length < 2) return {applicable: false, domLinks: navLinks.length};
const visLinks = navLinks.filter(a => { if (!__vis(a)) return false; const r = a.getBoundingClientRect(); return r.left >= -1 && r.right <= __vw + 1 && r.top < __vh; }).length;
const cands = Array.from(document.querySelectorAll('button,[role=button],a,[aria-expanded],[aria-controls],[class*=toggle],[class*=hamburger],[class*=burger],[class*=menu]'));
let toggles = 0;
for (const e of cands) {
  if (!__vis(e)) continue;
  const r = e.getBoundingClientRect();
  if (r.top > 260 || r.left < -1 || r.right > __vw + 1) continue;
  const cls = (typeof e.className === 'string' ? e.className : '').toLowerCase();
  const lab = ((e.getAttribute('aria-label') || '') + ' ' + (e.innerText || '')).toLowerCase();
  if (e.hasAttribute('aria-expanded') || e.hasAttribute('aria-controls') || /toggle|hamburger|burger|menu/.test(cls) || /menu|navigation/.test(lab)) toggles++;
}
return {applicable: true, domLinks: navLinks.length, visLinks, toggles};
`);

export const FORM_WIDTH = fn(String.raw`
const out = [];
for (const el of document.querySelectorAll('form,input:not([type=hidden]),select,textarea')) {
  if (out.length >= 5) break;
  if (!__vis(el)) continue;
  const r = el.getBoundingClientRect();
  // a field placed entirely off-screen or only a few pixels in size is deliberately hidden (e.g. a spam-trap field):
  // visitors never see it, so it cannot make the form wider than the screen
  if (r.right <= 0 || r.left >= __vw || r.width < 8 || r.height < 8) continue;
  if (r.right > __vw + 2 || r.left < -2) out.push({desc: __desc(el), sel: __sel(el), section: __section(el), w: Math.round(r.width), rect: __drect(r)});
}
return out;
`);

/**
 * Horizontal alignment of each visible form's submit button. The reference is the column formed by the form's visible
 * fields (the form's content box when it has none). Inline forms (button on the same row as a field, e.g. a newsletter
 * or search bar) and forms in the header/navigation are skipped: centring does not apply to them.
 */
export const FORM_BUTTONS = fn(String.raw`
const fieldSel = 'input:not([type=hidden]):not([type=submit]):not([type=button]):not([type=image]):not([type=reset]):not([type=checkbox]):not([type=radio]),select,textarea';
// seen: what was inspected and why each form was not measured (evidence only; it never changes which forms qualify)
const seen = { total: 0, hidden: 0, nav: 0, noFields: 0, narrow: 0, noButton: 0, inline: 0, repeated: 0 };
const out = { forms: 0, items: [], seen };
const overlapRatio = (a, b) => {
  const w = Math.min(a.right, b.right) - Math.max(a.left, b.left), h = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
  return w > 0 && h > 0 ? (w * h) / Math.min(a.width * a.height, b.width * b.height) : 0;
};
for (const f of document.querySelectorAll('form')) {
  seen.total++;
  if (!__vis(f)) { seen.hidden++; continue; }
  if (f.closest('header,nav,[role=banner],[role=navigation],[role=search]') || f.getAttribute('role') === 'search') { seen.nav++; continue; }
  const fr0 = f.getBoundingClientRect();
  // real fields only: tiny helper inputs some plugins hide under the button (or move off-screen) are not part of the layout
  const fields = Array.from(f.querySelectorAll(fieldSel)).filter(x => {
    if (!__vis(x)) return false;
    const q = x.getBoundingClientRect();
    return q.width >= 40 && q.right > fr0.left && q.left < fr0.right;
  });
  if (!fields.length) { seen.noFields++; continue; }
  let btns = Array.from(f.querySelectorAll('button:not([type]),button[type=submit],input[type=submit],input[type=image]')).filter(__vis);
  if (!btns.length) btns = Array.from(f.querySelectorAll('button,input[type=button]')).filter(b => __vis(b) && b.getBoundingClientRect().width >= 60 && b.getBoundingClientRect().height >= 24);
  // one button per position (some plugins draw their own button exactly over the original one)
  const uniq = [];
  for (const b of btns) { const r = b.getBoundingClientRect(); if (!uniq.some(u => overlapRatio(u.r, r) > 0.5)) uniq.push({ b, r }); }
  const fr = f.getBoundingClientRect(), cs = getComputedStyle(f);
  const fl = Math.min(...fields.map(x => x.getBoundingClientRect().left)), frt = Math.max(...fields.map(x => x.getBoundingClientRect().right));
  const left = isFinite(fl) ? fl : fr.left + parseFloat(cs.paddingLeft), right = isFinite(frt) ? frt : fr.right - parseFloat(cs.paddingRight);
  const width = right - left;
  if (width < 40) { seen.narrow++; continue; }
  const heading = f.querySelector('h1,h2,h3,h4,h5,h6,legend,.form-title,[class*=form-title]');
  const ht = heading ? (heading.innerText || '').trim().replace(/\s+/g, ' ') : '';
  const name = ht ? 'form "' + (ht.length > 60 ? ht.slice(0, 60) + '…' : ht) + '"' : __sel(f) + ' (' + __section(f) + ')';
  let counted = false, inline = false;
  for (const { b, r } of uniq) {
    // the same form rendered twice at the same place (some plugins duplicate it) is reported once
    if (out.items.some(i => i.form === name && Math.abs(i.rect.x - (r.left + window.scrollX)) < 2 && Math.abs(i.rect.y - (r.top + window.scrollY)) < 2)) continue;
    // a field beside the button on the same row: an inline form (newsletter, search), not a centred button
    if (fields.some(x => { const q = x.getBoundingClientRect(); return q.top < r.bottom - 2 && q.bottom > r.top + 2 && overlapRatio(q, r) === 0; })) { inline = true; continue; }
    if (!counted) { out.forms++; counted = true; }
    const center = (left + right) / 2, bc = r.left + r.width / 2, off = Math.round(bc - center);
    const tol = Math.max(6, width * 0.03);
    const full = r.width >= width * 0.9;
    out.items.push({ form: name, button: __desc(b), sel: __sel(b), section: __section(f), off, aligned: full || Math.abs(off) <= tol,
      btnCenter: Math.round(bc + window.scrollX), formCenter: Math.round(center + window.scrollX), bw: Math.round(r.width), fw: Math.round(width),
      rect: __drect(r), frect: __drect({ left, top: Math.min(...fields.map(x => x.getBoundingClientRect().top)), width, height: r.bottom - Math.min(...fields.map(x => x.getBoundingClientRect().top)) }) });
  }
  if (!counted) { if (!uniq.length) seen.noButton++; else if (inline) seen.inline++; else seen.repeated++; }
}
return out;
`);

/**
 * Displayed sizes of images that belong to the same gallery, grid or carousel: 3+ images with the same markup structure
 * (the tags of the image and its two parents) under their nearest common container. Unrelated images are never compared.
 * Images in the header/navigation/footer, small icons, and carousel slides scrolled out of view are ignored.
 */
export const IMAGE_GROUPS = fn(String.raw`
// tag structure only: per-item classes (wide, active, lazyloaded…) must not split one gallery into several
const norm = (el) => (el && el.nodeType === 1 ? el.tagName.toLowerCase() : '');
// seen: what was inspected and why images were left out (evidence only; it never changes which images are compared)
const seen = { total: document.images.length, noSrc: 0, chrome: 0, hidden: 0, small: 0, eligible: 0, grouped: 0 };
const imgs = Array.from(document.images).filter(im => {
  if (!(im.currentSrc || im.src)) { seen.noSrc++; return false; }
  if (im.closest('header,nav,footer,[role=banner],[role=navigation],[role=contentinfo]')) { seen.chrome++; return false; }
  if (!__vis(im)) { seen.hidden++; return false; }
  const r = im.getBoundingClientRect(), cx = r.left + r.width / 2;
  const ok = r.width >= 80 && r.height >= 60 && cx >= 0 && cx <= __vw;
  if (!ok) seen.small++;
  return ok;
});
seen.eligible = imgs.length;
const sig = new Map(imgs.map(im => [im, [im, im.parentElement, im.parentElement && im.parentElement.parentElement].map(norm).join('>')]));
const groups = new Map();
for (const im of imgs) {
  const s = sig.get(im);
  let a = im.parentElement, depth = 0, box = null;
  while (a && a !== document.body && a !== document.documentElement && depth < 10) {
    const n = imgs.filter(o => sig.get(o) === s && a.contains(o)).length;
    if (n >= 3) { box = a; break; }
    a = a.parentElement; depth++;
  }
  if (!box) continue;
  if (!groups.has(box)) groups.set(box, new Map());
  const bySig = groups.get(box);
  if (!bySig.has(s)) bySig.set(s, { box, items: [] });
  const g = bySig.get(s);
  const src = im.currentSrc || im.src;
  if (g.items.some(x => x.src === src)) continue;
  const r = im.getBoundingClientRect();
  g.items.push({ src, w: Math.round(r.width), h: Math.round(r.height), rect: __drect(r) });
}
const med = (a) => { const s = a.slice().sort((x, y) => x - y); return s[Math.floor(s.length / 2)]; };
const out = [];
for (const g of Array.from(groups.values()).flatMap(m => Array.from(m.values()))) {
  if (g.items.length < 3) continue;
  const mw = med(g.items.map(i => i.w)), mh = med(g.items.map(i => i.h));
  const off = (v, m) => Math.abs(v - m) > Math.max(4, m * 0.05);
  const items = g.items.map(i => Object.assign(i, { odd: off(i.w, mw) || off(i.h, mh) }));
  out.push({ section: __section(g.box), container: __sel(g.box), mw, mh, total: items.length, items });
  seen.grouped += items.length;
}
return { groups: out, seen };
`);

/** Visibility of key elements, compared across viewports. */
export const KEY_ELEMENTS = fn(String.raw`
const out = {};
document.querySelectorAll('h1,h2,nav a[href],[role=navigation] a[href],form,button,a.btn,[class*=button] a').forEach(el => {
  const t = __txt(el, 40); if (!t) return;
  const key = el.tagName.toLowerCase() + '|' + t;
  out[key] = out[key] || __vis(el);
});
return out;
`);

export const COVER_CHECK = fn(String.raw`
const {isTop, isBottom} = args;
const out = [];
const check = (el, kind) => {
  if (!__vis(el)) return;
  const r = el.getBoundingClientRect();
  if (r.width < 4 || r.height < 4 || r.top < 0 || r.left < 0 || r.bottom > __vh || r.right > __vw) return;
  if (__fixedAnc(el)) return;
  const t = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
  if (!t || t === el || el.contains(t) || t.contains(el)) return;
  if (el.labels && Array.from(el.labels).some(l => l.contains(t))) return;
  if (t.closest && t.closest('[data-qa-overlay]')) return;
  const tf = __fixedAnc(t);
  const key = __sel(el) + '|' + __txt(el, 30);
  if (tf) {
    if (!isTop && !isBottom) return;
    // a bar at the bottom of the screen at the page top (or vice versa) can be scrolled clear
    const fr = tf.getBoundingClientRect();
    const atTopEdge = fr.top < __vh / 2, atBottomEdge = fr.bottom > __vh / 2;
    if (!((isTop && atTopEdge) || (isBottom && atBottomEdge))) return;
    out.push({type: 'fixed', kind, key, desc: __desc(el), sel: __sel(el), section: __section(el), cover: __desc(tf), coverKey: __sel(tf), rect: __drect(r), crect: __drect(tf.getBoundingClientRect())});
  } else if (kind === 'interactive') {
    out.push({type: 'overlap', kind, key, desc: __desc(el), sel: __sel(el), section: __section(el), cover: __desc(t), coverKey: __sel(t), rect: __drect(r), crect: __drect(t.getBoundingClientRect())});
  }
};
document.querySelectorAll('a[href],button,input:not([type=hidden]),select,textarea,[role=button]').forEach(e => check(e, 'interactive'));
if (isTop || isBottom) document.querySelectorAll('h1,h2,h3,h4,h5,h6,p,li').forEach(e => check(e, 'text'));
return out;
`);

/** The first visible link to args.url (fragment ignored): its document rect, text and place on the page; null if none is visible. */
export const LINK_RECT = fn(String.raw`
const key = (h) => { try { const u = new URL(h, location.href); u.hash = ''; return u.href; } catch { return ''; } };
const a = Array.from(document.querySelectorAll('a[href]')).find(x => key(x.href) === args.url && __vis(x));
if (!a) return null;
return { rect: __drect(a.getBoundingClientRect()), text: __txt(a, 80), section: __section(a) };
`);

export const OVERLAY_ADD = String.raw`(rects) => {
  const W = document.documentElement.scrollWidth;
  for (const r of rects) {
    const d = document.createElement('div');
    d.setAttribute('data-qa-overlay', '1');
    const x = Math.max(0, r.x - 3), y = Math.max(0, r.y - 3);
    const w = Math.min(r.w + 6, W - x);
    d.style.cssText = 'position:absolute;left:' + x + 'px;top:' + y + 'px;width:' + w + 'px;height:' + (r.h + 6) + 'px;' +
      'border:3px solid #ff0033;box-sizing:border-box;z-index:2147483647;pointer-events:none;background:rgba(255,0,51,0.08);margin:0;padding:0;';
    document.documentElement.appendChild(d);
  }
}`;

export const OVERLAY_REMOVE = "() => document.querySelectorAll('[data-qa-overlay]').forEach(d => d.remove())";
