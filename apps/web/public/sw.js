/* Keeps the app itself available offline, and receives what other phone apps share. */
const SHELL = "hub-shell-v2";
const SHARED = "hub-shared";

self.addEventListener("install", (event) => {
  event.waitUntil(caches.open(SHELL).then((cache) => cache.addAll(["/", "/theme.js", "/icon.svg"])));
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((names) => Promise.all(names.filter((name) => name !== SHELL && name !== SHARED).map((name) => caches.delete(name))))
      .then(() => self.clients.claim()),
  );
});

const receiveShare = async (request) => {
  const form = await request.formData();
  const cache = await caches.open(SHARED);
  const text = ["title", "text", "url"].map((name) => form.get(name)).filter((value) => typeof value === "string" && value !== "");
  await cache.put("/shared/text", new Response([...new Set(text)].join(" ")));
  const pictures = form.getAll("pictures").filter((value) => value instanceof File);
  await Promise.all(pictures.map((picture, index) => cache.put(`/shared/picture/${index}`, new Response(picture))));
  return Response.redirect("/?shared=1", 303);
};

const fresh = async (request) => {
  const cache = await caches.open(SHELL);
  try {
    const response = await fetch(request);
    if (response.ok) await cache.put("/", response.clone());
    return response;
  } catch {
    return (await cache.match("/")) ?? Response.error();
  }
};

const once = async (request) => {
  const cache = await caches.open(SHELL);
  const known = await cache.match(request);
  if (known !== undefined) return known;
  const response = await fetch(request);
  if (response.ok) await cache.put(request, response.clone());
  return response;
};

self.addEventListener("fetch", (event) => {
  const { request } = event;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin || url.pathname.startsWith("/api/")) return;
  // A shared document isn't the app. Kept as a page, it would be what the app starts with.
  if (url.pathname.startsWith("/s/")) return;
  // Nor is the frame around an HTML document.
  if (request.destination === "iframe") return;
  if (request.method === "POST" && url.pathname === "/share") event.respondWith(receiveShare(request));
  else if (request.method !== "GET") return;
  else if (request.mode === "navigate") event.respondWith(fresh(request));
  // Built files carry a hash in their name, so they never change.
  else if (url.pathname.startsWith("/assets/")) event.respondWith(once(request));
});
