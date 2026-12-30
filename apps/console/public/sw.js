/* Noodlecup Mobile Connect v2 Service Worker.
 * Cache hygiene per docs/mobile-connect-blueprint.md §2:
 * - Only cache same-origin GET static responses with res.ok && res.type === "basic".
 * - Never intercept /api/, /ws, /mcp, /sw.js, /site, or non-GET requests.
 * - Navigations use network-first with cached /index.html fallback.
 * - Push uses event.data (standard PushEvent) and handles dismiss + showNotification.
 */

const CACHE_NAME = "noodlecup-shell-v2";
const SHELL = [
  "/",
  "/index.html",
  "/manifest.webmanifest",
  "/icon-192.png",
  "/icon-512.png",
];

const STATIC_ASSET_RE = /\.(js|mjs|css|png|svg|ico|webmanifest|woff2?)$/i;

function isNetworkOnlyPath(pathname) {
  return (
    pathname === "/api" ||
    pathname.startsWith("/api/") ||
    pathname === "/ws" ||
    pathname.startsWith("/ws/") ||
    pathname === "/mcp" ||
    pathname.startsWith("/mcp/") ||
    pathname === "/sw.js" ||
    pathname === "/site" ||
    pathname.startsWith("/site/")
  );
}

function isStaticAssetPath(pathname) {
  return pathname.startsWith("/assets/") || STATIC_ASSET_RE.test(pathname);
}

function sanitizeTargetUrl(rawUrl, threadId) {
  if (
    typeof rawUrl === "string" &&
    rawUrl.startsWith("/") &&
    !rawUrl.startsWith("//") &&
    !rawUrl.startsWith("/\\")
  ) {
    return rawUrl;
  }
  if (typeof threadId === "string" && threadId.length > 0) {
    return `/threads/${encodeURIComponent(threadId)}`;
  }
  return "/";
}

function parsePushPayload(event) {
  if (!event.data) return {};
  try {
    const parsed = event.data.json();
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    try {
      const text = event.data.text();
      return text ? { body: text } : {};
    } catch {
      return {};
    }
  }
}

async function closeNotificationsByTag(tag) {
  if (!tag) return;
  const list = await self.registration.getNotifications({ tag: String(tag) });
  for (const notification of list) {
    notification.close();
  }
}

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then(async (cache) => {
      await Promise.allSettled(
        SHELL.map(async (url) => {
          try {
            const res = await fetch(url, { cache: "no-cache" });
            if (res && res.ok && res.type === "basic") {
              await cache.put(url, res);
            }
          } catch {
            // Keep install resilient if an optional shell entry fails transiently.
          }
        }),
      );
    }),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys.filter((key) => key !== CACHE_NAME).map((key) => caches.delete(key)),
        ),
      )
      .then(() => self.clients.claim()),
  );
});

self.addEventListener("fetch", (event) => {
  const { request } = event;
  if (request.method !== "GET") return;

  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  if (isNetworkOnlyPath(url.pathname)) return;

  if (isStaticAssetPath(url.pathname)) {
    event.respondWith(
      caches.open(CACHE_NAME).then(async (cache) => {
        const cached = await cache.match(request);
        if (cached) return cached;
        const res = await fetch(request);
        if (res.ok && res.type === "basic") {
          await cache.put(request, res.clone());
        }
        return res;
      }),
    );
    return;
  }

  if (request.mode === "navigate") {
    event.respondWith(
      fetch(request).catch(async () => {
        const cache = await caches.open(CACHE_NAME);
        return (
          (await cache.match("/index.html")) ||
          (await cache.match("/")) ||
          Response.error()
        );
      }),
    );
  }
});

self.addEventListener("push", (event) => {
  const data = parsePushPayload(event);

  if (data.action === "dismiss") {
    event.waitUntil(closeNotificationsByTag(data.tag));
    return;
  }

  const threadId = typeof data.threadId === "string" && data.threadId ? data.threadId : null;
  const title = typeof data.title === "string" && data.title.trim() ? data.title : "Noodlecup";
  const body = typeof data.body === "string" ? data.body : "";
  const tag =
    typeof data.tag === "string" && data.tag
      ? data.tag
      : threadId
        ? `noodlecup-thread-${threadId}`
        : "noodlecup";
  const targetUrl = sanitizeTargetUrl(data.url, threadId);

  event.waitUntil(
    self.registration.showNotification(title, {
      body,
      tag,
      renotify: false,
      icon: "/icon-192.png",
      badge: "/icon-192.png",
      data: { threadId, url: targetUrl },
    }),
  );
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const data = event.notification.data && typeof event.notification.data === "object"
    ? event.notification.data
    : {};
  const target = sanitizeTargetUrl(data.url, data.threadId);
  const fullTarget = new URL(target, self.location.origin).href;

  event.waitUntil(
    self.clients
      .matchAll({ type: "window", includeUncontrolled: true })
      .then(async (clientList) => {
        const existing = clientList.find((client) => {
          try {
            return new URL(client.url).origin === self.location.origin;
          } catch {
            return false;
          }
        });

        if (existing) {
          // Prefer SPA message navigation to avoid full page reload; fall back to navigate only if postMessage fails.
          let messaged = false;
          if (typeof existing.postMessage === "function") {
            try {
              existing.postMessage({ type: "nc_navigate", url: target });
              messaged = true;
            } catch {
              messaged = false;
            }
          }
          if (!messaged && existing.url !== fullTarget && typeof existing.navigate === "function") {
            try {
              await existing.navigate(fullTarget);
            } catch {
              // Ignore navigation failures on uncontrolled or closing clients.
            }
          }
          if (typeof existing.focus === "function") {
            try {
              await existing.focus();
            } catch {
              // Ignore focus failures if browser blocks refocusing.
            }
          }
          return;
        }

        if (typeof self.clients.openWindow === "function") {
          await self.clients.openWindow(target);
        }
      }),
  );
});

self.addEventListener("message", (event) => {
  const data = event.data;
  if (!data || typeof data !== "object") return;

  if (data.type === "dismiss") {
    event.waitUntil(closeNotificationsByTag(data.tag));
    return;
  }

  if (data.type === "skip_waiting") {
    self.skipWaiting();
  }
});
