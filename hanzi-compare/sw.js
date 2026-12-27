// HanziCompare Offline-First PWA Service Worker
// BUILD_STAMP (app shell + JS/CSS) and DATA_STAMP (topology JSON + stroke shards) are stamped
// automatically by install.sh so UI-only deploys preserve the 13 MB offline dictionary cache
// and installed iOS/mobile apps launch instantaneously without mid-session forced reloads.
const BUILD_STAMP = "03b3dc9f45a3";
const DATA_STAMP = "30b10ddd876a";
const SCOPE_SLUG = (() => {
  try {
    const p = new URL(self.registration.scope).pathname.replace(/^\/+|\/+$/g, "");
    return p ? p.replace(/[^a-zA-Z0-9_-]/g, "-") : "root";
  } catch {
    return "hanzi-compare";
  }
})();
const CACHE_PREFIX = `${SCOPE_SLUG}-`;
const SHELL_CACHE = `${CACHE_PREFIX}shell-${BUILD_STAMP}`;
const DATA_CACHE = `${CACHE_PREFIX}data-${DATA_STAMP}`;

const CORE_SHELL_ASSETS = [
  "./",
  "./index.html",
  "./manifest.json",
  "./favicon.svg",
  "./favicon.ico",
  "./apple-touch-icon.png",
  "./icon-192.png",
  "./icon-512.png",
];

// Populated by install.sh with every content-hashed JS/CSS bundle in dist/assets/
const LAZY_CHUNK_ASSETS = ["./assets/GraphEdgeFocusDock-CVAwNgRH.js", "./assets/GraphFiltersPopover-mGRv56S_.js", "./assets/GraphHelpPopover-BDPg3uS4.js", "./assets/TutorialOverlay-DVbu7WWk.js", "./assets/VisualDiffModal-CbiqrKkr.js", "./assets/WordDiffModal-CH5P8Hvn.js", "./assets/index-DNl-bxs-.css", "./assets/index-DlLSLtKE.js", "./assets/vendor-icons-CyD9upBQ.js", "./assets/vendor-react-BqH9RPIO.js"];

const CORE_DATA_ASSETS = [
  "./static-data/home-bootstrap.json",
];

const BACKGROUND_DATA_ASSETS = [
  "./static-data/topology-chars.json",
  "./static-data/topology-words-core.json",
  "./static-data/topology-words-ext.json",
];

const NUM_STROKE_SHARDS = 64;

function shouldSaveData() {
  try {
    const conn = self.navigator && self.navigator.connection;
    return Boolean(conn && conn.saveData);
  } catch {
    return false;
  }
}

async function warmOfflineDatasets() {
  if (shouldSaveData()) return;
  try {
    const dataCache = await caches.open(DATA_CACHE);

    // 1. Warm core character & word topology files first (skip if already cached under DATA_STAMP)
    for (const rel of [...CORE_DATA_ASSETS, ...BACKGROUND_DATA_ASSETS]) {
      const req = new Request(rel);
      const existing = await dataCache.match(req);
      if (!existing) {
        try {
          const res = await fetch(new Request(rel, { cache: "no-cache" }));
          if (res && res.ok) {
            await dataCache.put(req, res);
          }
        } catch {
          return; // Offline or transient error — stop background warm gracefully
        }
      }
    }

    // 2. Gently warm the 64 stroke shards in small sequential batches of 4 for 100% offline stroke diffs
    for (let base = 0; base < NUM_STROKE_SHARDS; base += 4) {
      const batch = [];
      let failed = false;
      for (let i = base; i < Math.min(NUM_STROKE_SHARDS, base + 4); i++) {
        const hex = i.toString(16).padStart(2, "0");
        const rel = `./static-data/strokes/shard-${hex}.json`;
        batch.push(
          (async () => {
            const req = new Request(rel);
            const hit = await dataCache.match(req);
            if (!hit) {
              try {
                const res = await fetch(req);
                if (res && res.ok) {
                  await dataCache.put(req, res);
                }
              } catch {
                failed = true;
              }
            }
          })()
        );
      }
      await Promise.all(batch);
      if (failed) return;
    }
  } catch {
    // Ignore background warm errors when offline
  }
}

// Atomic install: precache the complete app shell + ALL JS/CSS chunks + home-bootstrap
// BEFORE this worker is eligible to activate. Never call skipWaiting() here so an active
// iOS/desktop session is never forcibly reloaded mid-use with a black screen.
self.addEventListener("install", (event) => {
  event.waitUntil(
    (async () => {
      const shellCache = await caches.open(SHELL_CACHE);
      const requiredShell = ["./index.html", ...LAZY_CHUNK_ASSETS];
      await Promise.all(
        requiredShell.map(async (url) => {
          const req = new Request(url, { cache: "reload" });
          const res = await fetch(req);
          if (!res || !res.ok) {
            throw new Error(`Precache failed for ${url} (${res?.status})`);
          }
          await shellCache.put(new Request(url), res);
        })
      );

      // Best-effort secondary icons/manifest (never block install if an icon hiccups)
      await Promise.all(
        CORE_SHELL_ASSETS.filter((u) => u !== "./index.html").map(async (url) => {
          try {
            const res = await fetch(new Request(url, { cache: "reload" }));
            if (res && res.ok) {
              await shellCache.put(new Request(url), res);
            }
          } catch {
            // ignore optional icon failure
          }
        })
      );

      // Ensure home-bootstrap.json is present in DATA_CACHE for instant first paint
      const dataCache = await caches.open(DATA_CACHE);
      for (const rel of CORE_DATA_ASSETS) {
        if (!(await dataCache.match(rel))) {
          try {
            const res = await fetch(new Request(rel, { cache: "reload" }));
            if (res && res.ok) {
              await dataCache.put(new Request(rel), res);
            }
          } catch {
            // allow install if offline
          }
        }
      }
    })()
  );
});

self.addEventListener("message", (event) => {
  if (event.data && event.data.type === "SKIP_WAITING") {
    self.skipWaiting();
  }
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      const keys = await caches.keys();
      await Promise.all(
        keys
          .filter(
            (k) => k.startsWith(CACHE_PREFIX) && k !== SHELL_CACHE && k !== DATA_CACHE
          )
          .map((k) => caches.delete(k))
      );
      // Warm any missing dictionary/shard files in the background without blocking activation
      warmOfflineDatasets();
    })()
  );
});

self.addEventListener("fetch", (event) => {
  const { request } = event;
  if (request.method !== "GET") return;

  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname.endsWith("/sw.js")) return;

  // 1. HTML Navigation: Cache-First (0ms instant launch offline & on flaky iOS cellular).
  //    New deployments are picked up silently via sw.js registration updates without blocking launch.
  if (request.mode === "navigate") {
    event.respondWith(
      (async () => {
        const shellCache = await caches.open(SHELL_CACHE);
        const cached =
          (await shellCache.match("./index.html")) ||
          (await shellCache.match("./")) ||
          (await shellCache.match(request, { ignoreSearch: true }));
        if (cached) return cached;

        try {
          const netRes = await fetch(request);
          if (netRes && netRes.ok) {
            shellCache.put("./index.html", netRes.clone()).catch(() => {});
          }
          return netRes;
        } catch {
          return Response.error();
        }
      })()
    );
    return;
  }

  // 2. Content-hashed Vite JS/CSS bundles (/assets/*): Cache-First (immutable content hashes)
  if (url.pathname.includes("/assets/")) {
    event.respondWith(
      (async () => {
        const shellCache = await caches.open(SHELL_CACHE);
        const cached = await shellCache.match(request);
        if (cached) return cached;
        try {
          const netRes = await fetch(request);
          if (netRes && netRes.ok) {
            shellCache.put(request, netRes.clone()).catch(() => {});
          }
          return netRes;
        } catch {
          return Response.error();
        }
      })()
    );
    return;
  }

  // 3. Static topology JSON & stroke shards (/static-data/*): Cache-First within DATA_STAMP
  //    (never re-downloads 13+ MB on every launch when DATA_STAMP is unchanged!)
  if (url.pathname.includes("/static-data/")) {
    event.respondWith(
      (async () => {
        const dataCache = await caches.open(DATA_CACHE);
        const cached = await dataCache.match(request);
        if (cached) return cached;
        try {
          const netRes = await fetch(request);
          if (netRes && netRes.ok) {
            dataCache.put(request, netRes.clone()).catch(() => {});
          }
          return netRes;
        } catch {
          return Response.error();
        }
      })()
    );
    return;
  }

  // 4. Other same-origin static assets (manifest, icons): Cache-First with network fallback
  event.respondWith(
    (async () => {
      const shellCache = await caches.open(SHELL_CACHE);
      const cached = await shellCache.match(request);
      if (cached) return cached;
      try {
        const netRes = await fetch(request);
        if (netRes && netRes.ok) {
          shellCache.put(request, netRes.clone()).catch(() => {});
        }
        return netRes;
      } catch {
        return Response.error();
      }
    })()
  );
});
