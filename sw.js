/* LX Music Web Shell — conservative service worker (PWA).
   Safety rules:
   - Page navigation: NETWORK-FIRST (always get the latest index.html → references latest ?v= assets),
     cached fallback only for offline.  → no stale-shell across deploys.
   - Same-origin static assets (.js/.css/.png/.svg/.json/.webmanifest): cache-first + background
     refresh. These are versioned (?v=...) so they're safe to cache.
   - Audio, cross-origin, API, and edge-proxy responses: NETWORK ONLY, NEVER cached.
     (Service workers only intercept same-origin GETs, so cross-origin audio bypasses it anyway.)
   This keeps the ammo edge proxy "ammo-isolated": the SW never stores/returns media or API data. */

const CACHE = "lx-shell-v2";
const STATIC_EXT = /\.(js|css|png|svg|json|webmanifest|woff2?|ico)$/i;

self.addEventListener("install", () => {
  // skipWaiting: activate immediately (no wait-for-next-tab).
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      const keys = await caches.keys();
      await Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k)));
      await self.clients.claim();
    })(),
  );
});

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;
  let url;
  try { url = new URL(req.url); } catch { return; }
  const isAudio = /\.(mp3|m4a|aac|flac|ogg|opus|wav)(\?|$)/i.test(url.pathname + url.search);
  const isCross = url.origin !== location.origin;

  // 1) Page navigation → network-first, offline fallback to cached shell.
  if (req.mode === "navigate" && !isAudio) {
    event.respondWith(
      (async () => {
        try {
          const res = await fetch(req);
          const cache = await caches.open(CACHE);
          cache.put(req, res.clone()).catch(() => {});
          return res;
        } catch (err) {
          const hit = (await caches.match(req)) || (await caches.match("/"));
          if (hit) return hit;
          throw err;
        }
      })(),
    );
    return;
  }

  // 2) Audio / cross-origin / API / proxy → network only, never cached.
  if (isAudio || isCross) return;

  // 3) Same-origin static assets → cache-first + background refresh.
  if (STATIC_EXT.test(url.pathname)) {
    event.respondWith(
      (async () => {
        const cache = await caches.open(CACHE);
        const hit = await cache.match(req);
        if (hit) {
          fetch(req)
            .then((res) => { if (res && res.ok) cache.put(req, res.clone()).catch(() => {}); })
            .catch(() => {});
          return hit;
        }
        const res = await fetch(req);
        if (res && res.ok) cache.put(req, res.clone()).catch(() => {});
        return res;
      })(),
    );
  }
});
