const cacheName = "offlinesync-gate-__BUILD__";
const shell = [
  "/gate",
  "/pickup",
  "/assets/operations.js",
  "/assets/operations.css",
  "/assets/gate-policy.wasm",
];
self.addEventListener("install", (event) =>
  event.waitUntil(
    caches
      .open(cacheName)
      .then((cache) => cache.addAll(shell))
      .then(() => self.skipWaiting()),
  ),
);
self.addEventListener("activate", (event) =>
  event.waitUntil(
    (async () => {
      for (const name of await caches.keys())
        if (name.startsWith("offlinesync-gate-") && name !== cacheName)
          await caches.delete(name);
      await self.clients.claim();
    })(),
  ),
);
self.addEventListener("fetch", (event) => {
  const u = new URL(event.request.url);
  if (
    event.request.method !== "GET" ||
    u.origin !== self.location.origin ||
    !shell.includes(u.pathname)
  )
    return;
  event.respondWith(
    (async () => {
      const cache = await caches.open(cacheName);
      return (await cache.match(u.pathname)) || fetch(event.request);
    })(),
  );
});
