// Pulls a product name and price out of a shop page's HTML.
// Pure function, no Deno APIs, so it can be unit-tested under Node too.

export interface Product {
  title: string | null;
  price: number | null;
  currency: string | null;
  image: string | null;
}

const decode = (s: string): string =>
  s
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#0*39;|&apos;/g, "'")
    .replace(/&nbsp;/g, " ")
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/\s+/g, " ")
    .trim();

const toPrice = (v: unknown): number | null => {
  if (v == null) return null;
  if (typeof v === "number") return v > 0 ? Math.round(v * 100) / 100 : null;
  const m = String(v).replace(/,/g, "").match(/\d+(?:\.\d{1,2})?/);
  if (!m) return null;
  const n = Number(m[0]);
  return n > 0 ? Math.round(n * 100) / 100 : null;
};

// <meta property="og:title" content="…"> in either attribute order.
function meta(html: string, key: string): string | null {
  const k = key.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const re1 = new RegExp(`<meta[^>]+(?:property|name|itemprop)=["']${k}["'][^>]*content=["']([^"']*)["']`, "i");
  const re2 = new RegExp(`<meta[^>]+content=["']([^"']*)["'][^>]*(?:property|name|itemprop)=["']${k}["']`, "i");
  const m = html.match(re1) || html.match(re2);
  return m ? decode(m[1]) : null;
}

function jsonLdProducts(html: string): Record<string, unknown>[] {
  const out: Record<string, unknown>[] = [];
  const re = /<script[^>]+type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi;
  let m: RegExpExecArray | null;
  const visit = (node: unknown) => {
    if (!node || typeof node !== "object") return;
    if (Array.isArray(node)) { node.forEach(visit); return; }
    const obj = node as Record<string, unknown>;
    const type = obj["@type"];
    const types = Array.isArray(type) ? type : [type];
    if (types.some((t) => typeof t === "string" && /product/i.test(t))) out.push(obj);
    for (const key of ["@graph", "mainEntity", "itemListElement", "item"]) if (obj[key]) visit(obj[key]);
  };
  while ((m = re.exec(html))) {
    try { visit(JSON.parse(m[1].trim())); } catch { /* ignore malformed blocks */ }
  }
  return out;
}

function offerPrice(product: Record<string, unknown>): { price: number | null; currency: string | null } {
  const offers = product.offers;
  const list = Array.isArray(offers) ? offers : offers ? [offers] : [];
  for (const o of list as Record<string, unknown>[]) {
    const spec = o.priceSpecification as Record<string, unknown> | Record<string, unknown>[] | undefined;
    const specs = Array.isArray(spec) ? spec : spec ? [spec] : [];
    const candidates = [o.price, o.lowPrice, ...specs.map((s) => s.price)];
    for (const c of candidates) {
      const p = toPrice(c);
      if (p) return { price: p, currency: (o.priceCurrency as string) || (specs[0]?.priceCurrency as string) || null };
    }
  }
  return { price: null, currency: null };
}

// "Lego Friends Treehouse - Target" → "Lego Friends Treehouse"
function cleanTitle(raw: string, siteName: string | null, host: string): string {
  let t = decode(raw);
  t = t.replace(/^amazon\.com\s*:\s*/i, "");
  const site = (siteName || "").toLowerCase();
  const brand = host.replace(/^www\./, "").split(".")[0].toLowerCase();
  const parts = t.split(/\s+(?:\||–|—|-|:|·|»)\s+/);
  while (parts.length > 1) {
    const last = parts[parts.length - 1].toLowerCase();
    if ((site && (last === site || last.includes(site))) || last.includes(brand) || /^(buy|shop) /.test(last)) parts.pop();
    else break;
  }
  return parts.join(" - ").trim().slice(0, 200);
}

export function parseProduct(html: string, host: string): Product {
  const siteName = meta(html, "og:site_name");
  let title: string | null = null;
  let price: number | null = null;
  let currency: string | null = null;

  for (const p of jsonLdProducts(html)) {
    if (!title && typeof p.name === "string") title = decode(p.name);
    if (!price) ({ price, currency } = offerPrice(p));
    if (title && price) break;
  }

  if (!title) {
    const amazon = html.match(/id=["']productTitle["'][^>]*>([\s\S]*?)<\/span>/i);
    if (amazon) title = decode(amazon[1]);
  }
  title = title || meta(html, "og:title") || meta(html, "twitter:title");
  if (!title) {
    const t = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
    if (t) title = decode(t[1]);
  }
  if (title) title = cleanTitle(title, siteName, host);

  if (!price) {
    for (const key of ["product:price:amount", "og:price:amount", "price", "twitter:data1"]) {
      price = toPrice(meta(html, key));
      if (price) { currency = meta(html, "product:price:currency") || meta(html, "og:price:currency") || meta(html, "priceCurrency") || currency; break; }
    }
  }
  if (!price) {
    const m = html.match(/itemprop=["']price["'][^>]*content=["']([^"']+)["']/i);
    if (m) price = toPrice(m[1]);
  }
  if (!price) {
    // Amazon renders the buy-box price in a hidden span.
    const m = html.match(/class=["']a-offscreen["'][^>]*>\s*\$?([\d,]+\.\d{2})/);
    if (m) price = toPrice(m[1]);
  }
  if (!price) {
    // Embedded JSON blobs: "price":"24.99" or "price":24.99 or "current_retail":24.99
    const m = html.match(/"(?:price|current_retail|currentPrice|salePrice|sale_price|offerPrice)"\s*:\s*"?\$?([\d]+(?:\.\d{1,2})?)"?/);
    if (m) price = toPrice(m[1]);
  }

  const image = meta(html, "og:image");
  return { title: title || null, price, currency, image };
}
