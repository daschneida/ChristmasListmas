// Supabase Edge Function: fetch-product
// Given { url }, fetches the shop page server-side (browsers cannot, because
// of CORS) and returns { title, price, currency, image, host }.
//
// Access control: the caller must be a signed-in household member. The
// function forwards the caller's Authorization header to the database and
// asks is_household_member(), the same check the app uses everywhere else.
// Deploy with JWT verification off (see SETUP.md); this check replaces it.

import { createClient } from "npm:@supabase/supabase-js@2";
import { parseProduct } from "./parse.ts";

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...CORS, "Content-Type": "application/json" } });

const MAX_BYTES = 2_000_000;
const TIMEOUT_MS = 9000;
const UA = "Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1";

function isPublicHttpUrl(u: URL): boolean {
  if (u.protocol !== "http:" && u.protocol !== "https:") return false;
  const h = u.hostname.toLowerCase();
  if (h === "localhost" || h.endsWith(".local") || h.endsWith(".internal")) return false;
  if (/^(\d+)\.(\d+)\.(\d+)\.(\d+)$/.test(h)) {
    const [a, b] = h.split(".").map(Number);
    if (a === 10 || a === 127 || a === 0 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168)) return false;
  }
  if (h.includes(":")) return false; // IPv6 literals
  return true;
}

async function readLimited(res: Response): Promise<string> {
  const reader = res.body?.getReader();
  if (!reader) return await res.text();
  const chunks: Uint8Array[] = [];
  let total = 0;
  while (total < MAX_BYTES) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    total += value.byteLength;
  }
  reader.cancel().catch(() => {});
  const all = new Uint8Array(total);
  let off = 0;
  for (const c of chunks) { all.set(c, off); off += c.byteLength; }
  return new TextDecoder("utf-8", { fatal: false }).decode(all);
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (req.method !== "POST") return json({ error: "POST only" }, 405);

  const authHeader = req.headers.get("Authorization") || "";
  const apikey = req.headers.get("apikey") || Deno.env.get("SUPABASE_ANON_KEY") || "";
  if (!authHeader.startsWith("Bearer ")) return json({ error: "Sign in first" }, 401);

  const supabase = createClient(Deno.env.get("SUPABASE_URL")!, apikey, {
    global: { headers: { Authorization: authHeader } },
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { data: member, error: memberErr } = await supabase.rpc("is_household_member");
  if (memberErr || member !== true) return json({ error: "Not allowed" }, 403);

  let url: URL;
  try {
    const body = await req.json();
    url = new URL(String(body?.url || "").trim());
  } catch {
    return json({ error: "That is not a valid link" }, 400);
  }
  if (!isPublicHttpUrl(url)) return json({ error: "That is not a valid link" }, 400);

  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
  try {
    const res = await fetch(url.toString(), {
      signal: ctrl.signal,
      redirect: "follow",
      headers: {
        "User-Agent": UA,
        "Accept": "text/html,application/xhtml+xml;q=0.9,*/*;q=0.8",
        "Accept-Language": "en-US,en;q=0.9",
      },
    });
    const finalHost = new URL(res.url || url.toString()).hostname;
    const type = res.headers.get("content-type") || "";
    if (!res.ok) return json({ error: `The store answered ${res.status}`, host: finalHost }, 200);
    if (!/html|xml|text/i.test(type)) return json({ error: "That link is not a web page", host: finalHost }, 200);
    const html = await readLimited(res);
    const product = parseProduct(html, finalHost);
    if (product.title && /^(just a moment|access denied|robot check|are you a human|attention required|security check)/i.test(product.title)) {
      return json({ error: "That store blocks automatic lookups", host: finalHost }, 200);
    }
    return json({ ...product, host: finalHost });
  } catch (err) {
    const msg = err instanceof Error && err.name === "AbortError" ? "The store took too long to answer" : "Could not reach that link";
    return json({ error: msg, host: url.hostname }, 200);
  } finally {
    clearTimeout(timer);
  }
});
