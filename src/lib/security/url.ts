import dns from "node:dns/promises";
import net from "node:net";
import { config } from "../config";

export type UrlValidation = { ok: true; url: string } | { ok: false; error: string };

const ALLOWED_PORTS_NOTE = "Only http:// and https:// URLs are supported.";

/**
 * Client- and server-safe syntactic validation (no DNS). Trims spaces, requires http/https,
 * rejects credentials and obviously internal host names.
 */
export function validateUrlSyntax(input: unknown): UrlValidation {
  if (typeof input !== "string") return { ok: false, error: "Please enter a URL." };
  const raw = input.trim();
  if (!raw) return { ok: false, error: "Please enter a URL." };
  if (raw.length > 2048) return { ok: false, error: "The URL is too long (maximum 2048 characters)." };
  if (/\s/.test(raw)) return { ok: false, error: "The URL must not contain spaces." };
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return { ok: false, error: "This is not a valid URL. Include the protocol, e.g. https://example.com/about-us/" };
  }
  if (u.protocol !== "http:" && u.protocol !== "https:") return { ok: false, error: ALLOWED_PORTS_NOTE };
  if (u.username || u.password) return { ok: false, error: "URLs containing a username or password are not allowed." };
  const host = u.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (!host) return { ok: false, error: "The URL has no host name." };
  if (!net.isIP(host)) {
    if (!host.includes(".") && !config.allowPrivateNetworkForTesting) return { ok: false, error: "Enter a public website address with a domain, e.g. https://example.com/" };
    if (!/^[a-z0-9.-]+$/i.test(host) && !/^xn--/i.test(host)) {
      // IDN hosts are already punycoded by URL(); anything else is malformed
      return { ok: false, error: "The host name contains invalid characters." };
    }
    if (/(^|\.)(localhost|local|internal|intranet|lan|home|corp|localdomain)$/i.test(host) && !config.allowPrivateNetworkForTesting) {
      return { ok: false, error: "Local or internal host names cannot be tested." };
    }
  }
  if (u.port && !/^\d{1,5}$/.test(u.port)) return { ok: false, error: "Invalid port." };
  u.hash = "";
  return { ok: true, url: u.toString() };
}

function ipv4ToInt(ip: string): number {
  return ip.split(".").reduce((acc, o) => (acc << 8) + Number(o), 0) >>> 0;
}

const V4_BLOCKS: [string, number][] = [
  ["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8], ["169.254.0.0", 16],
  ["172.16.0.0", 12], ["192.0.0.0", 24], ["192.0.2.0", 24], ["192.88.99.0", 24], ["192.168.0.0", 16],
  ["198.18.0.0", 15], ["198.51.100.0", 24], ["203.0.113.0", 24], ["224.0.0.0", 4], ["240.0.0.0", 4],
  ["255.255.255.255", 32],
];

function blockedV4(ip: string): boolean {
  const n = ipv4ToInt(ip);
  return V4_BLOCKS.some(([base, bits]) => {
    const mask = bits === 0 ? 0 : (~0 << (32 - bits)) >>> 0;
    return (n & mask) === (ipv4ToInt(base) & mask);
  });
}

function expandV6(ip: string): number[] | null {
  let s = ip.toLowerCase();
  const zone = s.indexOf("%");
  if (zone >= 0) s = s.slice(0, zone);
  const v4 = s.match(/(\d+\.\d+\.\d+\.\d+)$/);
  if (v4) {
    const n = ipv4ToInt(v4[1]);
    s = s.slice(0, -v4[1].length) + ((n >>> 16) & 0xffff).toString(16) + ":" + (n & 0xffff).toString(16);
  }
  const parts = s.split("::");
  if (parts.length > 2) return null;
  const h = parts[0] ? parts[0].split(":") : [];
  const r = parts.length === 2 && parts[1] ? parts[1].split(":") : [];
  const fill = parts.length === 2 ? 8 - h.length - r.length : 0;
  if (fill < 0) return null;
  const groups = [...h, ...Array(fill).fill("0"), ...r];
  const nums = groups.map((g) => (/^[0-9a-f]{1,4}$/.test(g) ? parseInt(g, 16) : NaN));
  if (nums.length !== 8 || nums.some((x) => !Number.isFinite(x))) return null;
  return nums;
}

function blockedV6(ip: string): boolean {
  const g = expandV6(ip);
  if (!g) return true; // unparsable -> treat as unsafe
  const allZeroPrefix = g.slice(0, 5).every((x) => x === 0);
  if (allZeroPrefix && g[5] === 0xffff) {
    // IPv4-mapped ::ffff:a.b.c.d
    return blockedV4(`${g[6] >> 8}.${g[6] & 255}.${g[7] >> 8}.${g[7] & 255}`);
  }
  if (g.every((x) => x === 0)) return true; // ::
  if (g.slice(0, 7).every((x) => x === 0) && g[7] === 1) return true; // ::1
  if (g.slice(0, 6).every((x) => x === 0)) return true; // IPv4-compatible (deprecated)
  if ((g[0] & 0xfe00) === 0xfc00) return true; // fc00::/7 unique local (incl. fd00:ec2::254 metadata)
  if ((g[0] & 0xffc0) === 0xfe80) return true; // fe80::/10 link local
  if ((g[0] & 0xffc0) === 0xfec0) return true; // fec0::/10 site local
  if ((g[0] & 0xff00) === 0xff00) return true; // multicast
  if (g[0] === 0x2001 && g[1] === 0x0db8) return true; // documentation
  if (g[0] === 0x0064 && g[1] === 0xff9b && g.slice(2, 6).every((x) => x === 0)) {
    // NAT64 well-known prefix 64:ff9b::/96 (RFC 6052): DNS64 networks give every IPv4-only public site such an address.
    // It is checked like 6to4: the embedded IPv4 address decides (64:ff9b::a00:1 = 10.0.0.1 stays blocked).
    return blockedV4(`${g[6] >> 8}.${g[6] & 255}.${g[7] >> 8}.${g[7] & 255}`);
  }
  if (g[0] === 0x0064 && g[1] === 0xff9b) return true; // other NAT64 prefixes, e.g. local-use 64:ff9b:1::/48 (can reach internal v4)
  if (g[0] === 0x2002) {
    // 6to4 embeds an IPv4 address
    return blockedV4(`${g[1] >> 8}.${g[1] & 255}.${g[2] >> 8}.${g[2] & 255}`);
  }
  return false;
}

/** True when the IP is private, loopback, link-local (incl. cloud metadata), reserved or otherwise non-public. */
export function isBlockedIp(ip: string): boolean {
  const kind = net.isIP(ip);
  if (kind === 4) return blockedV4(ip);
  if (kind === 6) return blockedV6(ip);
  return true;
}

export class BlockedTargetError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "BlockedTargetError";
  }
}

const dnsCache = new Map<string, { at: number; addrs: string[] }>();

/** Resolves a host name and throws BlockedTargetError if any resolved address is non-public. */
export async function assertPublicHost(hostname: string): Promise<string[]> {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (config.allowPrivateNetworkForTesting) return [host];
  if (net.isIP(host)) {
    if (isBlockedIp(host)) throw new BlockedTargetError(`Access to the private or reserved address ${host} is not allowed.`);
    return [host];
  }
  if (/(^|\.)localhost$/i.test(host)) throw new BlockedTargetError("Access to localhost is not allowed.");
  const cached = dnsCache.get(host);
  let addrs: string[];
  if (cached && Date.now() - cached.at < 60_000) {
    addrs = cached.addrs;
  } else {
    let res: { address: string }[];
    try {
      res = await dns.lookup(host, { all: true, verbatim: true });
    } catch {
      throw new Error(`The domain "${host}" could not be resolved (DNS lookup failed).`);
    }
    addrs = res.map((r) => r.address);
    dnsCache.set(host, { at: Date.now(), addrs });
  }
  if (!addrs.length) throw new Error(`The domain "${host}" did not resolve to any address.`);
  const bad = addrs.find(isBlockedIp);
  if (bad) throw new BlockedTargetError(`"${host}" resolves to a private or reserved address (${bad}); it cannot be tested.`);
  return addrs;
}

/** Full server-side validation: syntax + DNS resolution to public addresses only. */
export async function validateTargetUrl(input: unknown): Promise<UrlValidation> {
  const syn = validateUrlSyntax(input);
  if (!syn.ok) return syn;
  try {
    await assertPublicHost(new URL(syn.url).hostname);
  } catch (e) {
    return { ok: false, error: (e as Error).message };
  }
  return syn;
}
