/* sw.js — Offline cache for the packaged TurboWarp app.
   Place this file in the SAME folder as index.html.
   Strategy: answer from the cache at once, then refresh from the network
   so the NEXT launch gets any update. */

const CACHE_PREFIX = "turbowarp-offline-";
const CACHE_NAME = CACHE_PREFIX + "v2";
const SHELL_URL = new URL("./index.html", self.location).href;
const SHELL_PATHS = [
  new URL("./", self.location).pathname,
  new URL(SHELL_URL).pathname,
];

// Fetch from the network and store a good response under `key`.
async function fetchAndCache(url, key, cacheMode) {
  let response = await fetch(url, { cache: cacheMode });
  // A redirected response can't be used to answer a navigation, so rewrap it
  if (response.redirected) {
    response = new Response(response.body, {
      status: response.status,
      statusText: response.statusText,
      headers: response.headers,
    });
  }
  // Never replace a good copy with an error page or a partial (206) response
  if (response.status === 200) {
    const copy = response.clone();
    try {
      const cache = await caches.open(CACHE_NAME);
      await cache.put(key, copy);
    } catch (err) {
      console.warn("Could not cache", url, err); // e.g. storage is full
    }
  }
  return response;
}

self.addEventListener("install", (event) => {
  // If this fails, the install fails and the browser retries on a later visit
  event.waitUntil(
    fetchAndCache(SHELL_URL, SHELL_URL, "reload").then((response) => {
      if (!response.ok) throw new Error("App shell unavailable");
      return self.skipWaiting();
    })
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            // Only delete this app's old caches, not others on the same origin
            .filter((key) => key.startsWith(CACHE_PREFIX) && key !== CACHE_NAME)
            .map((key) => caches.delete(key))
        )
      )
      .then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", (event) => {
  const request = event.request;
  const url = new URL(request.url);

  if (request.method !== "GET") return;
  if (url.origin !== self.location.origin) return;
  if (request.headers.has("range")) return; // let media seeking use the network

  const isShell =
    request.mode === "navigate" && SHELL_PATHS.includes(url.pathname);
  // Other pages in this folder are left to the browser
  if (request.mode === "navigate" && !isShell) return;

  const key = isShell ? SHELL_URL : request;
  const cached = caches
    .open(CACHE_NAME)
    .then((cache) => cache.match(key));
  // "no-cache" checks with the server instead of trusting the HTTP cache
  const refresh = fetchAndCache(
    isShell ? SHELL_URL : request.url,
    key,
    "no-cache"
  );

  // Keep the worker alive until the background update finishes
  event.waitUntil(refresh.catch(() => {}));
  event.respondWith(cached.then((hit) => hit || refresh));
});
