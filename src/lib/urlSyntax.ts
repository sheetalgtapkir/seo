/** Client-safe URL check used by the form before submitting. The server re-validates fully. */
export function checkUrlInput(input: string): { ok: true; url: string } | { ok: false; error: string } {
  const raw = (input || "").trim();
  if (!raw) return { ok: false, error: "Please enter a URL." };
  if (/\s/.test(raw)) return { ok: false, error: "The URL must not contain spaces." };
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return { ok: false, error: "This is not a valid URL. Include http:// or https://, e.g. https://example.com/about-us/" };
  }
  if (u.protocol !== "http:" && u.protocol !== "https:") return { ok: false, error: "Only http:// and https:// URLs are supported." };
  if (!u.hostname) return { ok: false, error: "The URL has no host name." };
  if (u.username || u.password) return { ok: false, error: "URLs containing a username or password are not allowed." };
  return { ok: true, url: u.toString() };
}
