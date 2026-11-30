// Tiny static server for tests: node tests/fixtures/server.mjs [port]
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "site");
const types = { ".html": "text/html; charset=utf-8", ".jpg": "image/jpeg", ".png": "image/png" };
/**
 * /shop/… is a small multi-page website for Full Website Testing E2E tests: 6 linked pages, one slow page and one page
 * that answers HTTP 500 until POST /shop-control/heal is called (to exercise Retry).
 */
const SHOP_PAGES = { "": "Home", about: "About Us", contact: "Contact Us", products: "Products", services: "Services", blog: "Blog", broken: "Special Offers" };
const shop = { healed: false };
const shopHtml = (slug, title) => `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title} | Fixture Shop — quality handmade furniture</title><meta name="description" content="${title} page of the Fixture Shop, a small test website used to check full website testing of every page.">
</head><body><header><nav>${Object.entries(SHOP_PAGES).map(([s, t]) => `<a href="/shop/${s}">${t}</a>`).join(" ")}</nav></header>
<main><h1>${title}</h1><p>Welcome to the ${title.toLowerCase()} page. We build sturdy tables, chairs and shelves from local wood and deliver them across the region.</p>
${slug === "products" ? '<img src="/img/hero.jpg"><img src="/img/team.jpg" alt="">' : '<img src="/img/logo.png" alt="Fixture Shop logo">'}
<h2>Why choose us</h2><p>Every piece is made to order, finished by hand and covered by a ten year guarantee.</p></main></body></html>`;

/** onRequest (optional) sees every request, so tests can count exactly what was fetched. */
export function start(port = 4599, onRequest) {
  const server = http.createServer((req, res) => {
    const p = decodeURIComponent(new URL(req.url, "http://x").pathname);
    onRequest?.(req.method, p);
    if (p === "/shop-control/heal") { shop.healed = true; res.writeHead(204); return res.end(); }
    if (p === "/shop-control/break") { shop.healed = false; res.writeHead(204); return res.end(); }
    const m = p.match(/^\/shop\/([a-z]*)$/);
    if (m && m[1] in SHOP_PAGES) {
      if (m[1] === "broken" && !shop.healed) { res.writeHead(500, { "Content-Type": "text/html" }); return res.end("<title>Error</title>Internal Server Error"); }
      const send = () => { res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" }); res.end(req.method === "HEAD" ? undefined : shopHtml(m[1], SHOP_PAGES[m[1]])); };
      return m[1] === "products" && req.method === "GET" ? setTimeout(send, 5000) : send();
    }
    // slow-loading pages: /slow/page.html?html=MS (the server is slow to send the HTML), &block=MS (a render-blocking
    // script in <head> that takes MS), &third=MS (an async script and an image that take MS: delayed third-party files)
    if (p === "/slow/page.html" || p === "/slow/script.js" || p === "/slow/img.png") {
      const q = new URL(req.url, "http://x").searchParams;
      const ms = (k) => Math.min(Number(q.get(k)) || 0, 300000);
      if (p === "/slow/script.js") return setTimeout(() => { res.writeHead(200, { "Content-Type": "text/javascript" }); res.end("window.__slow = (window.__slow || 0) + 1;"); }, ms("ms"));
      if (p === "/slow/img.png") return setTimeout(() => { res.writeHead(200, { "Content-Type": "image/png" }); fs.createReadStream(path.join(root, "img", "logo.png")).pipe(res); }, ms("ms"));
      const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Slow Page — fixture</title><meta name="description" content="A page whose files load slowly, used to test page-readiness handling.">
${ms("block") ? `<script src="/slow/script.js?ms=${ms("block")}"></script>` : ""}
${ms("third") ? `<script async src="/slow/script.js?ms=${ms("third")}&third=1"></script>` : ""}
</head><body><main><h1>Slow Page Heading</h1><p>We will recieve your message and reply soon.</p>
<img src="/img/team.jpg" width="200">${ms("third") ? `<img src="/slow/img.png?ms=${ms("third")}" alt="Delayed image">` : ""}</main></body></html>`;
      return setTimeout(() => { res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" }); res.end(html); }, ms("html"));
    }
    if (p === "/redirect") { res.writeHead(301, { Location: "/good.html" }); return res.end(); }
    // answers only after 25 s (longer than the link check waits) and then with 404: a timeout is never reported as a 404
    if (p === "/hang") { setTimeout(() => { if (!res.writableEnded) { res.writeHead(404); res.end("late"); } }, 25000).unref(); return; }
    if (p === "/forbidden") { res.writeHead(403); return res.end("Forbidden"); }
    if (p === "/error") { res.writeHead(500); return res.end("Server error"); }
    if (p === "/php-version") { res.writeHead(200, { "Content-Type": "text/html", "X-Powered-By": "PHP/8.2.15" }); return res.end("<title>PHP</title>ok"); }
    if (p === "/php-indicators") { res.writeHead(200, { "Content-Type": "text/html", "X-Powered-By": "Express", "Set-Cookie": "PHPSESSID=fixture; path=/" }); return res.end("<title>Indicators</title>ok"); }
    if (p === "/php-redirect") { res.writeHead(301, { Location: "/php-redirect-target", "X-Powered-By": "PHP/8.1.27" }); return res.end(); }
    if (p === "/php-redirect-target") { res.writeHead(200, { "Content-Type": "text/html", Server: "LiteSpeed" }); return res.end("<title>Target</title>ok"); }
    const f = path.join(root, path.normalize(p).replace(/^(\.\.[/\\])+/, ""));
    if (!f.startsWith(root) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { res.writeHead(404, { "Content-Type": "text/html" }); return res.end("<title>404 Not Found</title>Not found"); }
    res.writeHead(200, { "Content-Type": types[path.extname(f)] || "application/octet-stream", "Cache-Control": "no-cache" });
    fs.createReadStream(f).pipe(res);
  });
  // reject (instead of hanging) if the port cannot be bound, e.g. EADDRINUSE
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", () => {
      server.off("error", reject);
      resolve(server);
    });
  });
}
if (process.argv[1] === fileURLToPath(import.meta.url)) start(Number(process.argv[2]) || 4599).then(() => console.log("fixture server on", process.argv[2] || 4599));
