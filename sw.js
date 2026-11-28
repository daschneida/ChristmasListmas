// Service worker: makes the home-screen app start instantly and work offline
// for the shell. Network first, so a new deploy is picked up on the next open;
// the cache is only the fallback. Gift data itself always comes from Supabase.
const VERSION = "v1";
const CACHE = `listmas-${VERSION}`;
const SHELL = ["./", "./index.html", "./styles.css", "./app.js", "./config.js", "./env.js", "./manifest.webmanifest", "./icons/icon-192.png"];

self.addEventListener("install", (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).catch(() => {}));
  self.skipWaiting();
});

self.addEventListener("activate", (e) => {
  e.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k)))));
  self.clients.claim();
});

self.addEventListener("fetch", (e) => {
  const req = e.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  const sameOrigin = url.origin === self.location.origin;
  const cdn = url.hostname === "cdn.jsdelivr.net";
  if (!sameOrigin && !cdn) return; // Supabase API calls go straight through
  e.respondWith(
    fetch(req)
      .then((res) => {
        if (res.ok) caches.open(CACHE).then((c) => c.put(req, res.clone())).catch(() => {});
        return res;
      })
      .catch(async () => {
        const hit = await caches.match(req, { ignoreSearch: sameOrigin });
        if (hit) return hit;
        if (req.mode === "navigate") return caches.match("./index.html");
        throw new Error("offline");
      }),
  );
});
