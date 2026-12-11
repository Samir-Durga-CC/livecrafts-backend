// Livecrafts service worker: makes the app installable and shows notifications from the installed app.
// It caches nothing - every request goes to the network as before, so a deploy is never hidden by an old copy.
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (e) => e.waitUntil(self.clients.claim()));
self.addEventListener("fetch", () => { /* network only */ });
// Clicking a notification brings the app forward and opens the chat or tab it is about.
self.addEventListener("notificationclick", (e) => {
  e.notification.close();
  const url = (e.notification.data && e.notification.data.url) || "/";
  e.waitUntil((async () => {
    const all = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    for (const c of all) { if ("focus" in c) { await c.focus(); c.postMessage({ type: "lc-open", url }); return; } }
    await self.clients.openWindow(url);
  })());
});
