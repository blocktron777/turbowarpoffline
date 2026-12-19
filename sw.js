/* sw.js — Offline cache for the packaged TurboWarp app.
   Every cached response is stored as a .zip archive (DEFLATE level 9)
   and transparently decompressed when served.

   Setup: download https://cdn.jsdelivr.net/npm/fflate@0.8.2/umd/index.js
   and save it as "fflate.umd.js" in the SAME folder as this file and index.html.
   (Keeping it local means installation never depends on the network.) */

importScripts("./fflate.umd.js"); // exposes global `fflate`

const { zipSync, unzipSync, strToU8, strFromU8 } = fflate;

const CACHE_NAME = "turbowarp-offline-v2"; // bumped so old uncompressed entries get purged
const APP_SHELL = ["./", "./index.html"];
const ZIP_LEVEL = 9;

/* ---------- compression helpers ---------- */

// Response -> Response whose body is a .zip containing "body" + "meta.json"
async function compressResponse(response) {
  const body = new Uint8Array(await response.clone().arrayBuffer());

  const headers = {};
  response.headers.forEach((value, key) => {
    // The body was already decoded by the browser, so these would be wrong on replay
    if (key === "content-encoding" || key === "content-length") return;
    headers[key] = value;
  });

  const meta = {
    status: response.status,
    statusText: response.statusText,
    headers,
  };

  const zipped = zipSync({
    body: [body, { level: ZIP_LEVEL }],
    "meta.json": [strToU8(JSON.stringify(meta)), { level: ZIP_LEVEL }],
  });

  return new Response(zipped, {
    headers: {
      "Content-Type": "application/zip",
      "Content-Length": String(zipped.byteLength),
    },
  });
}

// Zipped Response -> original Response
async function decompressResponse(zippedResponse) {
  const files = unzipSync(new Uint8Array(await zippedResponse.arrayBuffer()));
  const meta = JSON.parse(strFromU8(files["meta.json"]));

  return new Response(files.body, {
    status: meta.status,
    statusText: meta.statusText,
    headers: meta.headers,
  });
}

/* ---------- cache helpers ---------- */

async function putCompressed(key, response) {
  // Only cache complete, successful, non-opaque responses
  if (!response || response.status !== 200 || response.type === "opaque") return;
  const cache = await caches.open(CACHE_NAME);
  await cache.put(key, await compressResponse(response));
}

async function matchDecompressed(key) {
  const cache = await caches.open(CACHE_NAME);
  const zipped = await cache.match(key);
  if (!zipped) return undefined;
  try {
    return await decompressResponse(zipped);
  } catch (err) {
    // Corrupt entry: drop it so it gets re-fetched next time
    await cache.delete(key);
    return undefined;
  }
}

/* ---------- lifecycle ---------- */

self.addEventListener("install", (event) => {
  event.waitUntil(
    Promise.all(
      APP_SHELL.map((url) =>
        fetch(url, { cache: "reload" })
          .then((response) => putCompressed(url, response))
          .catch(() => {}) // don't fail install if one entry is missing
      )
    )
  );
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter((key) => key !== CACHE_NAME)
            .map((key) => caches.delete(key))
        )
      )
      .then(() => self.clients.claim())
  );
});

/* ---------- fetch ---------- */

self.addEventListener("fetch", (event) => {
  const request = event.request;

  // Only handle GET requests
  if (request.method !== "GET") return;

  // Navigations (page loads): network first, fall back to the cached app
  if (request.mode === "navigate") {
    event.respondWith(
      fetch(request)
        .then((response) => {
          // Keep the freshest (compressed) copy for next offline launch
          event.waitUntil(putCompressed("./index.html", response.clone()));
          return response;
        })
        .catch(async () => {
          return (
            (await matchDecompressed("./index.html")) ||
            (await matchDecompressed("./")) ||
            Response.error()
          );
        })
    );
    return;
  }

  // Same-origin assets (scripts, styles, images): cache-first
  if (new URL(request.url).origin === self.location.origin) {
    event.respondWith(
      (async () => {
        const cached = await matchDecompressed(request);
        if (cached) return cached;

        try {
          const response = await fetch(request);
          event.waitUntil(putCompressed(request, response.clone()));
          return response;
        } catch (err) {
          return Response.error();
        }
      })()
    );
  }
});
