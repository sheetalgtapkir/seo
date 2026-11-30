/**
 * Server-only Supabase client (service role / secret key). The secret key bypasses Row Level Security, so this module
 * must never reach a client bundle: `server-only` makes the Next build fail if a client component imports it, and the
 * variables have no NEXT_PUBLIC_ prefix, so Next never inlines them. The key is never logged or returned in responses.
 */
import "server-only";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";

function supabaseEnv(): { url: string; key: string } | null {
  const url = (process.env.SUPABASE_URL || "").trim();
  const key = (process.env.SUPABASE_SECRET_KEY || "").trim();
  return url && key ? { url, key } : null;
}

/** True when both SUPABASE_URL and SUPABASE_SECRET_KEY are set. Without them the app keeps jobs in memory (local development). */
export const isSupabaseConfigured = () => supabaseEnv() !== null;

const g = globalThis as unknown as { __qaSupabase?: { url: string; key: string; client: SupabaseClient } };

/** The shared server client. Throws when Supabase is not configured; callers check isSupabaseConfigured() first. */
export function getSupabaseAdmin(): SupabaseClient {
  const env = supabaseEnv();
  if (!env) throw new Error("Supabase is not configured.");
  const c = g.__qaSupabase;
  if (c && c.url === env.url && c.key === env.key) return c.client;
  const client = createClient(env.url, env.key, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
  });
  g.__qaSupabase = { ...env, client };
  return client;
}
