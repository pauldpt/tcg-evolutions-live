// Cache versionne: les fichiers du jeu sont servis depuis le cache (instantane),
// puis mis a jour en arriere-plan. Les donnees (5 Mo) ne sont plus retelechargees a chaque visite.
const CACHE_VERSION = "tcg-evolutions-v74";
const APP_CACHE = `${CACHE_VERSION}-app`;
const IMAGE_CACHE = "tcg-evolutions-images-v1";
const IMAGE_CACHE_LIMIT = 1500;
const APP_ASSETS = [
  "./",
  "./index.html",
  "./styles.css",
  "./glass.css",
  "./noel.css",
  "./mutations.css",
  "./game.js",
  "./brand-logo.png",
  "./pokemon fond filli.png"
];

self.addEventListener("install", (event) => {
  event.waitUntil(caches.open(APP_CACHE).then((cache) => cache.addAll(APP_ASSETS)).catch(() => {}));
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    const old = keys.filter((key) => key !== APP_CACHE && key !== IMAGE_CACHE);
    await Promise.all(old.map((key) => caches.delete(key)));
    await self.clients.claim();
    // Mise a jour du jeu (une ancienne version etait en cache): on recharge tous les onglets ouverts,
    // pour que tout le monde joue avec la meme version (regles, cooldowns...).
    if (!old.some((key) => key.startsWith("tcg-evolutions-v"))) return;
    const windows = await self.clients.matchAll({ type: "window" });
    await Promise.all(windows.map((client) => client.navigate(client.url).catch(() => null)));
  })());
});

self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (request.method !== "GET") return;
  const url = new URL(request.url);

  if (url.pathname.startsWith("/api/") || url.pathname.includes("/api/ah")) return;

  if (url.origin === location.origin) {
    // Donnees versionnees (?v=...): cache d'abord. HTML/JS/CSS: reseau d'abord (mises a jour immediates).
    if (url.pathname.includes("/app_data/") && url.search) {
      event.respondWith(cacheFirst(request, APP_CACHE));
    } else {
      event.respondWith(networkFirst(request, APP_CACHE));
    }
    return;
  }

  if (request.destination === "image" || /\.(webp|png|jpg|jpeg|gif)$/i.test(url.pathname)) {
    event.respondWith(cacheFirst(request, IMAGE_CACHE, IMAGE_CACHE_LIMIT));
  }
});

async function networkFirst(request, cacheName) {
  const cache = await caches.open(cacheName);
  try {
    const response = await fetch(request);
    if (response && response.ok) cache.put(request, response.clone()).catch(() => {});
    return response;
  } catch {
    const cached = await cache.match(request, { ignoreSearch: true });
    if (cached) return cached;
    return new Response("Hors ligne", { status: 503 });
  }
}

async function cacheFirst(request, cacheName, limit = 0) {
  const cache = await caches.open(cacheName);
  const cached = await cache.match(request);
  if (cached) return cached;
  const response = await fetch(request);
  if (response && (response.ok || response.type === "opaque")) {
    cache.put(request, response.clone()).then(() => limit && trimCache(cache, limit)).catch(() => {});
  }
  return response;
}

let trimming = false;
async function trimCache(cache, limit) {
  if (trimming) return;
  trimming = true;
  try {
    const keys = await cache.keys();
    const extra = keys.length - limit;
    for (let i = 0; i < extra; i += 1) await cache.delete(keys[i]);
  } finally {
    trimming = false;
  }
}
