const STATIC_CACHE = "tdrive-shell-v1";
const SHELL_ASSETS = ["/favicon.svg", "/manifest.json"];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(STATIC_CACHE).then((cache) => cache.addAll(SHELL_ASSETS)).catch(() => {})
  );
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys.filter((k) => k !== STATIC_CACHE).map((k) => caches.delete(k))
        )
      )
      .then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  // Never cache authenticated API calls or HTML navigations
  if (
    url.pathname.startsWith("/file-service") ||
    url.pathname.startsWith("/folder-service") ||
    url.pathname.startsWith("/user-service") ||
    url.pathname.startsWith("/shared-drive-service") ||
    req.mode === "navigate"
  ) {
    return;
  }
  if (url.pathname.startsWith("/assets/") || SHELL_ASSETS.includes(url.pathname)) {
    event.respondWith(
      caches.match(req).then(
        (cached) =>
          cached ||
          fetch(req).then((resp) => {
            if (resp && resp.ok && resp.type === "basic") {
              const copy = resp.clone();
              caches.open(STATIC_CACHE).then((cache) => cache.put(req, copy));
            }
            return resp;
          })
      )
    );
  }
});
