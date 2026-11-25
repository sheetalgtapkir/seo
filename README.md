# AI Website QA & SEO Audit Tool

A web app that audits **one exact webpage URL** (Single Page Testing) or **a whole website** (Full Website Testing) and produces client-ready **Microsoft Word (.docx)** and JSON reports.

The audit covers SEO, H1 tag, image alt tags, spelling, PHP version, page speed, UI/UX and mobile/tablet/desktop views. It also gives prioritised recommendations and explains its testing limitations.

Only the requested checks are run and reported. No heading-hierarchy, readability, image size or subjective content checks are made:

- **SEO**: meta title, meta description, canonical URL, indexability (noindex) and structured data.
- **H1 Tag**: is an H1 tag present or missing.
- **Image Alt Tags**: which images are missing alt text, with the image URLs as evidence.
- **Spelling**: suspected spelling mistakes only.
- **UI/UX**: the manual-testing requirements only — **form button alignment** (every visible form's submit button must sit on the centre line of the form, checked at mobile, tablet and desktop sizes, on every form of the page) and **image size consistency** (images of the same gallery, grid or carousel must have the same displayed size; unrelated images are never compared). No generic accessibility, colour-contrast, label, field-size or design-opinion warnings.
- **Page Speed**: three results only — **Mobile Speed**, **Tablet Speed** and **Desktop Speed** — the measured load time in seconds: from opening the page until the browser's load event (page, images, styles and scripts loaded), read from the browser's Navigation Timing in Chromium at 375 × 812, 768 × 1024 and 1366 × 768, each on a fresh visit with an empty cache and the test server's own connection (no throttling); desktop is timed on its own visit after the other sizes, so the browser's start-up time is never counted. Up to 3 sec is a pass, up to 5 sec a warning (slow), more a fail (very slow). A time that was not measured is NOT TESTED. No other speed metrics are run or shown.
- **Mobile / Tablet / Desktop View**: verified layout problems only, observed in the browser, never guessed.
- **Plain language**: every result is one short sentence a website owner understands, with a simple solution. Technical details (element selectors, measurements) and the screenshot are under **View Evidence**; the same problem at several screen sizes is one row.
- **PHP Version**: the version only when a response header states it. A WordPress site is recognised as using PHP from its HTML; a hidden version is shown as informational (*Version not publicly detectable*), never as a WARNING or FAIL, and is never guessed.

- **Single Page Testing** tests one page only. It never crawls the site or requests the pages it links to.
- **Full Website Testing** discovers the site's URLs and has two testing levels: a **Fast Website Scan** of every selected URL (HTTP + HTML parsing, no browser) and optional **Deep Testing** (the full single-page audit) on pages you select. See *Full Website Testing* below.
- **Strict validation.** Every check is `PASS`, `FAIL`, `WARNING`, `NOT TESTED` or `NOT APPLICABLE` (the client report also shows `INFO` for informational results such as a hidden PHP version), and is labelled with where its evidence came from: source code, browser-observed, network, measured, tool estimate, heuristic or AI-assisted. Anything that could not be measured is reported as **Not tested — measurement unavailable**. Nothing is invented.
- **Real rendering.** Visual and mobile checks run in headless Chromium at 320×568, 375×812, 390×844, 768×1024 and 1366×768. Each confirmed visual issue gets a screenshot with the problem outlined in red, and the screenshots are embedded in the Word report.
- **Safe by design.** Forms are never submitted, buttons are never clicked, and there is no login, payment or account creation. SSRF protection blocks private, loopback, link-local and metadata addresses, both on the server and inside the browser.

---

## 1. Requirements

- Node.js **20.18+** (22 LTS recommended)
- About 500 MB of disk space for Chromium
- A server or PC that can reach the websites you want to test
- Linux hosts also need Chromium's system libraries. Install them with `npx playwright-core install-deps chromium`, which needs sudo.

## 2. Install

```bash
npm install
npm run setup:browser        # downloads Chromium for Playwright
cp .env.example .env.local   # optional – adjust settings / API keys
```

## 3. Run

```bash
npm run dev                  # development: http://localhost:3000
# or production
npm run build
npm start                    # http://localhost:3000
```

1. Open the app and enter a URL, e.g. `https://example.com/about-us/`.
2. Click **Start Testing**. Progress messages are shown while the audit runs, which usually takes 1–4 minutes.
3. Review the report preview: status, score, issue counts, category summary, detailed findings with screenshots, and recommendations.
4. Click **Download Word Report** to get `Website_QA_Report_YYYY-MM-DD.docx`.

**Command-line alternative** (no web UI). This writes the `.docx`, `report.json` and screenshots to `audit-output/`:

```bash
npm run audit -- https://example.com/about-us/ audit-output
```

## 4. Configuration (`.env.local`)

All keys are read only on the server and are never sent to the browser. See `.env.example` for the full list.

| Variable | Purpose |
|---|---|
| `SPELLING_ALLOWLIST` | Comma-separated brand or jargon words that are never flagged. |
| `MAX_CONCURRENT_AUDITS`, `FETCH_TIMEOUT_MS`, `MAX_HTML_BYTES` | Resource limits. |
| `SITE_DEFAULT_MAX_PAGES`, `SITE_MAX_PAGES_LIMIT` | Full Website Testing page selection: default `all` (every discovered URL) and the hard safety limit per job (default 500). |
| `SITE_CONCURRENCY`, `SITE_FAST_MAX_CONCURRENT` | Pages tested at the same time per website job (default 3; a robots.txt Crawl-delay forces 1) and the server-wide cap on Fast Scan pages (default 6). |
| `SITE_PAGE_RETRIES`, `SITE_RETRY_DELAY_MS`, `SITE_SLOT_WAIT_MINUTES` | Automatic retries after a temporary failure (network error, timeout, HTTP 5xx/429; default 1), the pause before a retry, and the longest a page may wait for a free slot (waiting never counts towards its time limit). |
| `SITE_FAST_DELAY_MS`, `SITE_FAST_PAGE_TIMEOUT_SECONDS` | Fast Website Scan minimum gap between page starts (robots.txt Crawl-delay wins when larger), per-page time limit (default 60 s, counted from when the page starts testing). |
| `SITE_DEEP_MAX_PAGES`, `SITE_AUDIT_DELAY_MS`, `SITE_PAGE_TIMEOUT_MINUTES` | Deep Testing: most pages per run (default 10), pause between pages, per-page time limit. |
| `SITE_BATCH_SIZE`, `SITE_DATA_DIR`, `SITE_RESULTS_TTL_HOURS` | Saved website results: batch size (25), folder (default `./.data/site-jobs`), how long they are kept (48 h). |
| `CHROMIUM_SANDBOX` | Set to `true` on hosts where the Chromium sandbox works, i.e. when the app does not run as root. Recommended. |

## 5. Tests

```bash
npm test                     # all tests (unit + engine integration with real Chromium, ~2 min)
npm run test:unit            # fast: URL validation/SSRF, safe fetch, spelling, scoring
npm run typecheck && npm run lint
```

**End-to-end UI test.** This needs three terminals:

```bash
npm run fixture                                                     # terminal 1: local test site on :4599
ALLOW_PRIVATE_NETWORK_FOR_TESTING=true npm run build && \
ALLOW_PRIVATE_NETWORK_FOR_TESTING=true npm start -- -p 3100         # terminal 2 (testing only!)
npm run test:e2e -- http://localhost:3100 e2e-output                # terminal 3: single page + website basics
npm run test:e2e:site -- http://localhost:3100 e2e-output           # terminal 3: Full Website Testing (6-page fixture site)
```

The e2e test covers:

- URL input and trimming, and error messages for invalid URLs.
- Duplicate-submission prevention.
- Progress display and the report preview.
- All nine summary rows.
- Download of a valid `.docx` with the correct file name.
- No secrets in API responses.
- No horizontal overflow on a 375 px mobile screen.

## 6. Architecture

```
src/app/page.tsx                    UI (heading, URL input, Start Testing, progress, preview, download)
src/components/ReportPreview.tsx    report preview
src/app/api/audit/route.ts          POST: validate URL (syntax + DNS → public IPs only), queue job
src/app/api/audit/[id]/route.ts     GET: progress + report JSON
src/app/api/audit/[id]/docx         GET: Word report
src/app/api/audit/[id]/screenshot   GET: screenshot (strict file-name whitelist)
src/lib/security/url.ts             URL validation, private/reserved IP detection (IPv4/IPv6/mapped/NAT64/6to4)
src/lib/security/safeFetch.ts       HTTP client: connect-time IP check (anti DNS-rebinding), per-redirect revalidation,
                                    timeouts, response-size limit
src/lib/audit/engine.ts             orchestrator (one failing category never stops the audit)
src/lib/audit/collect.ts            data collection: HTTP, Chromium render, network/console, 5 viewports, form buttons, galleries
src/lib/audit/browser.ts            guarded Chromium contexts (every request + WebSocket checked), screenshots
src/lib/audit/pageScripts.ts        read-only in-page inspection scripts
src/lib/audit/categories/*.ts       the category checks
src/lib/audit/scoring.ts            documented scoring + recommendations derived from findings
src/lib/report/docx.ts              Word reports: single page, and the Full Website report (buildSiteDocx)
src/lib/site/discover.ts            Full Website Testing: URL discovery (robots.txt, sitemaps, internal links)
src/lib/site/robots.ts, urls.ts     robots.txt rules (RFC 9309), URL normalisation, de-duplication, scope, selection order
src/lib/audit/fast.ts               Fast Website Scan of one page: one HTTP response + HTML parsing, existing category checks, no browser
src/lib/site/jobs.ts                website jobs: rate limits, page queue with bounded concurrency, Fast Scan / Deep Testing, per-page timeouts, retries, cancel, resume
src/lib/site/pageReport.ts          client-friendly page report: 11 sections, PASS/FAIL/WARNING/NOT TESTED/ERROR, issues with URL, evidence, fix, severity
src/lib/site/downloads.ts           page report downloads: one page, selected pages (ZIP), all pages + summary (ZIP); Word or JSON
src/lib/report/zip.ts               minimal ZIP writer for multi-page downloads
src/lib/site/store.ts               saved website results (JSON files, one per finished page, in batches)
src/lib/site/aggregate.ts           website report: page table, category summary, PHP summary, deduplicated issues
src/app/api/site/...                POST start · GET status (?report=1 for the live report) · POST cancel · POST resume · POST retry · POST deep · GET page/[no] · GET download · GET docx · GET json
```

**Jobs:** Single Page Testing jobs are kept in memory and run in the same process, up to `MAX_CONCURRENT_AUDITS` at a time, with the rest queued. Every full page audit, whether from Single Page Testing or one page of a Full Website test, needs one of these shared audit slots.

**Full Website Testing:**

1. **Discovery.** Discovery reads `robots.txt`. If it is missing (4xx), all paths are allowed. If it returns 5xx or cannot be fetched, nothing is crawled (RFC 9309). It then reads the XML sitemaps listed there, or `/sitemap.xml`, including sitemap indexes, nested sitemaps and gzipped sitemaps. Finally it follows `<a href>` links from the starting page, breadth-first, up to `SITE_CRAWL_DEPTH`. Only GET requests are made, through the SSRF-guarded client, one at a time with a delay. robots.txt `Crawl-delay` is honoured, capped at `SITE_MAX_CRAWL_DELAY_SECONDS`. Redirects are followed manually and only while they stay on the website.
2. **Scope.** Only the same host (with or without `www.`) and the same port are in scope. Other subdomains and domains, files and assets, URLs disallowed by robots.txt, and URLs that might change state (logout, delete, cart actions) are excluded and counted.
3. **Normalisation and selection.** Fragments and tracking parameters are removed and query parameters are sorted. URLs are de-duplicated ignoring scheme, `www.` and a trailing slash. A canonical tag only merges a URL that differs from its canonical by query string. The starting URL is tested first, then the others by path depth, then alphabetically. The user chooses 25, 50, 100, 250, **All discovered URLs** (the default) or a custom count. One job tests at most `SITE_MAX_PAGES_LIMIT` URLs (default 500); when more are discovered, the UI and report show the total, how many this job tests, and list every remaining URL as needing another job. Nothing is dropped silently.
4. **Testing — two levels.**
   - **Fast Website Scan (default).** Each selected URL gets **one** GET (SSRF-guarded, redirects followed only within the website, size- and time-limited; non-HTML bodies are not downloaded). The HTML is parsed once and reused by the existing SEO, H1, image alt, spelling and PHP checks. Linked pages, images, fonts, scripts and media are never requested. No Chromium: UI/UX, mobile/tablet/desktop views, page speed and screenshots are reported **NOT TESTED** with the reason, never PASS. Typical local measurement: well under a second per page (plus the pause between pages).
   - **Deep Testing (optional).** After the Fast Scan (or directly, in Deep Testing mode, after discovery), the user selects pages — individually, all pages with issues, or the first N — up to `SITE_DEEP_MAX_PAGES` per run. Each selected page gets the full Single Page Testing audit (Chromium, viewports, screenshots, page load times). Deep Testing never runs automatically on every page.
   - **Controlled concurrency.** Each page is an independent job with its own status, time limit and result. Up to `SITE_CONCURRENCY` pages (default 3) are tested at once; as soon as one finishes, the next pending page starts, so a slow page never holds up the others. Page starts are at least `SITE_FAST_DELAY_MS` / `SITE_AUDIT_DELAY_MS` apart, and a robots.txt Crawl-delay means one page at a time with that gap. Fast Scan pages use their own slot pool (`SITE_FAST_MAX_CONCURRENT`) — they never wait behind a Chromium audit. Deep Testing pages and Single Page Testing audits share the `MAX_CONCURRENT_AUDITS` browser slots.
   - **Time limits, retries, final status.** A page's time limit starts when the page actually starts testing; time spent waiting for a slot never counts. A temporary failure (network error, timeout, HTTP 5xx/429) is retried automatically (`SITE_PAGE_RETRIES`); HTTP 4xx is final. Every page ends as **Completed**, **Failed** (with the exact reason), **Not tested** (with the reason) or **Cancelled** — never silently skipped, never shown as passed. Failed, untested and cancelled pages can be retried individually or all at once; other pages keep their results.
   - **Results while testing.** Each page's report can be viewed and downloaded as soon as that page finishes.

   **Root cause of the earlier 90-second timeouts (fixed):** Fast Scan pages used to need the same single global audit slot as multi-minute Chromium audits (`MAX_CONCURRENT_AUDITS=1`), and the 90 s page timer started *before* the slot was free. While a browser audit was running, pages waited in the queue for the whole 90 s and were reported as "timed out" without ever being tested; pages ran strictly one after another, so these waits added up.
5. **Abuse limits.** Each browser session (an httpOnly `qa_sid` cookie) may have one active website job. Each client may start at most `SITE_MAX_JOBS_PER_CLIENT_PER_HOUR` jobs per hour; the client is the IP from `X-Forwarded-For` / `X-Real-IP` when a reverse proxy sets it, otherwise the session. The server runs at most `SITE_MAX_ACTIVE_JOBS` website jobs at once. The app has no login, so these are fairness limits, not strong identity; the server-wide limits always apply.
6. **Storage and recovery.** Each page result is written to disk as soon as that page finishes (`SITE_DATA_DIR/<job>/fast/batch-NNN/NNNNN.json`, batches of `SITE_BATCH_SIZE`; atomic temp-file + rename), and the job state is saved at every batch boundary. Results therefore survive a browser refresh (the UI reconnects via `localStorage`) and a server restart: a job that was running is reloaded as *interrupted*, and **Resume** continues from the first unfinished URL without re-testing finished pages. Saved results are deleted after `SITE_RESULTS_TTL_HOURS`. Limitations: plain JSON files on one server's disk — no database — so this supports a single app process (several instances would need a shared database), and `SITE_DATA_DIR` must be on persistent storage (not an ephemeral container layer or a serverless function). Deploy as a long-running Node server (`npm start`, Docker, a VM, Render or Railway).

**Security notes:**

- Website JavaScript runs only inside the sandboxed headless Chromium, never in the Node.js process.
- Downloads, service workers and permissions are disabled in the browser.
- Requests to non-public addresses are aborted, and so are responses served from private IPs.

## 7. Scoring

The overall score is a weighted average of the category scores:

| Category | Weight |
|---|---|
| SEO | 20 |
| Page Speed | 20 |
| UI/UX | 15 |
| Mobile | 15 |
| Image Alt Tags | 10 |
| H1 | 5 |
| Spelling | 5 |

- Only completed checks count. NOT TESTED and NOT APPLICABLE checks are excluded.
- A FAIL or WARNING loses points according to its severity.
- Page Speed is scored from its three measured load times (pass ≤ 3 sec, warning ≤ 5 sec, fail above).
- UI/UX counts with at least one completed check (it holds only the requirement checks); a category with nothing to test on the page (e.g. UI/UX on a page without forms or galleries) is not applicable and is left out of the weight.
- The overall score is shown only when at least one page load time was measured and the scored categories cover at least 70% of the weight of the applicable categories. Otherwise the report says **"Overall score unavailable — insufficient test data."**
- The full method is printed in every report.
