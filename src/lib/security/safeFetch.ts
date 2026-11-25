import dns from "node:dns";
import net from "node:net";
import { Agent, request } from "undici";
import { config } from "../config";
import { assertPublicHost, BlockedTargetError, isBlockedIp } from "./url";

/**
 * DNS lookup used for every outgoing socket. It rejects private/reserved addresses at connect
 * time, which also defeats DNS-rebinding between validation and connection.
 */
function guardedLookup(
  hostname: string,
  options: dns.LookupOptions,
  cb: (err: NodeJS.ErrnoException | null, address: string | dns.LookupAddress[], family?: number) => void,
) {
  dns.lookup(hostname, { ...options, all: true, verbatim: true }, (err, addresses) => {
    if (err) return cb(err, "", 4);
    const list = addresses as dns.LookupAddress[];
    if (!config.allowPrivateNetworkForTesting) {
      const bad = list.find((a) => isBlockedIp(a.address));
      if (bad) {
        const e = new BlockedTargetError(`Blocked connection to private/reserved address ${bad.address}`) as unknown as NodeJS.ErrnoException;
        e.code = "EBLOCKED";
        return cb(e, "", 4);
      }
    }
    if ((options as { all?: boolean }).all) return cb(null, list);
    return cb(null, list[0].address, list[0].family);
  });
}

const agent = new Agent({
  connect: { lookup: guardedLookup as unknown as never, timeout: 10_000 },
  headersTimeout: 20_000,
  bodyTimeout: 20_000,
});

export const USER_AGENT =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/129.0.0.0 Safari/537.36 AIWebsiteQA/1.0";

export interface SafeResponse {
  url: string;
  finalUrl: string;
  status: number;
  headers: Record<string, string>;
  redirects: { url: string; status: number; location: string }[];
  /** Response headers of each redirect hop (same order as `redirects`). Used for PHP detection only; not stored in reports. */
  redirectHeaders?: { url: string; status: number; headers: Record<string, string> }[];
  body: Buffer;
  truncated: boolean;
  ttfbMs: number;
  totalMs: number;
}

export interface SafeFetchOptions {
  method?: "GET" | "HEAD";
  maxBytes?: number;
  timeoutMs?: number;
  maxRedirects?: number;
  /** false = return 3xx responses instead of following them (the caller checks each target first). Default true. */
  followRedirects?: boolean;
  /** Aborts the request (e.g. cancellation or a per-page time limit). */
  signal?: AbortSignal;
  /** Read the body only when the Content-Type matches (e.g. HTML); other bodies (images, video, files) are not downloaded. */
  bodyTypes?: RegExp;
}

/** Fetch that only talks to public hosts, revalidates every redirect hop, and enforces timeouts and size limits. */
export async function safeFetch(url: string, opts: SafeFetchOptions = {}): Promise<SafeResponse> {
  const method = opts.method || "GET";
  const maxBytes = opts.maxBytes ?? config.maxHtmlBytes;
  const timeoutMs = opts.timeoutMs ?? config.fetchTimeoutMs;
  const maxRedirects = opts.maxRedirects ?? 5;
  const redirects: SafeResponse["redirects"] = [];
  const redirectHeaders: NonNullable<SafeResponse["redirectHeaders"]> = [];
  let current = url;
  const started = Date.now();
  for (let hop = 0; hop <= maxRedirects; hop++) {
    const u = new URL(current);
    if (u.protocol !== "http:" && u.protocol !== "https:") throw new BlockedTargetError(`Redirect to unsupported protocol ${u.protocol}`);
    if (u.username || u.password) throw new BlockedTargetError("Redirect to a URL with credentials was blocked.");
    if (opts.signal?.aborted) throw new Error("Request cancelled");
    await assertPublicHost(u.hostname);
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), timeoutMs);
    const onAbort = () => ac.abort();
    opts.signal?.addEventListener("abort", onAbort, { once: true });
    const t0 = Date.now();
    try {
      const res = await request(current, {
        method,
        dispatcher: agent,
        signal: ac.signal,
        headers: {
          "user-agent": USER_AGENT,
          accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
          "accept-encoding": "identity",
          "accept-language": "en-US,en;q=0.9",
        },
      });
      const ttfb = Date.now() - t0;
      const headers: Record<string, string> = {};
      for (const [k, v] of Object.entries(res.headers)) headers[k.toLowerCase()] = Array.isArray(v) ? v.join(", ") : String(v ?? "");
      if (res.statusCode >= 300 && res.statusCode < 400 && headers.location && opts.followRedirects !== false) {
        await res.body.dump();
        const next = new URL(headers.location, current).toString();
        redirects.push({ url: current, status: res.statusCode, location: next });
        redirectHeaders.push({ url: current, status: res.statusCode, headers });
        current = next;
        continue;
      }
      const chunks: Buffer[] = [];
      let size = 0;
      let truncated = false;
      const skipBody = !!opts.bodyTypes && !!headers["content-type"] && !opts.bodyTypes.test(headers["content-type"]);
      if (skipBody) {
        res.body.destroy();
      } else if (method !== "HEAD") {
        for await (const chunk of res.body) {
          size += chunk.length;
          if (size > maxBytes) {
            truncated = true;
            ac.abort();
            break;
          }
          chunks.push(chunk as Buffer);
        }
      } else {
        await res.body.dump();
      }
      return {
        url, finalUrl: current, status: res.statusCode, headers, redirects, redirectHeaders,
        body: Buffer.concat(chunks), truncated, ttfbMs: ttfb, totalMs: Date.now() - started,
      };
    } catch (e) {
      if (opts.signal?.aborted) throw new Error("Request cancelled");
      if ((e as Error).name === "AbortError" || ac.signal.aborted) {
        throw new Error(`Request timed out after ${Math.round(timeoutMs / 1000)}s`);
      }
      const err = e as NodeJS.ErrnoException & { cause?: NodeJS.ErrnoException };
      if (err.code === "EBLOCKED" || err.cause?.code === "EBLOCKED" || e instanceof BlockedTargetError) {
        throw new BlockedTargetError(err.message || "Blocked connection to a private address");
      }
      throw new Error(describeNetError(err));
    } finally {
      clearTimeout(timer);
      opts.signal?.removeEventListener("abort", onAbort);
    }
  }
  throw new Error(`Too many redirects (more than ${maxRedirects})`);
}

export function describeNetError(e: NodeJS.ErrnoException & { cause?: NodeJS.ErrnoException }): string {
  const code = e.cause?.code || e.code || "";
  const map: Record<string, string> = {
    ENOTFOUND: "Domain name could not be resolved",
    ECONNREFUSED: "Connection refused by the server",
    ECONNRESET: "Connection was reset by the server",
    ETIMEDOUT: "Connection timed out",
    UND_ERR_CONNECT_TIMEOUT: "Connection timed out",
    CERT_HAS_EXPIRED: "The site's SSL certificate has expired",
    DEPTH_ZERO_SELF_SIGNED_CERT: "The site uses a self-signed SSL certificate",
    ERR_TLS_CERT_ALTNAME_INVALID: "The SSL certificate does not match the domain",
    UNABLE_TO_VERIFY_LEAF_SIGNATURE: "The SSL certificate chain could not be verified",
    SELF_SIGNED_CERT_IN_CHAIN: "The SSL certificate chain contains a self-signed certificate",
  };
  const msg = e.cause?.message || e.message || "";
  if (/SSL routines|wrong version number|packet length too long|EPROTO/i.test(msg + code)) return "TLS/SSL handshake failed — HTTPS is not available on this address";
  return map[code] ? `${map[code]} (${code})` : (e.cause?.message || e.message || "Network error").slice(0, 200);
}

export const isIpLiteral = (h: string) => net.isIP(h.replace(/^\[|\]$/g, "")) !== 0;
