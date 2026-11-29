// Service worker SimpleChat: menerima Web Push dan menampilkan notifikasi.

self.addEventListener("install", () => {
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(self.clients.claim());
});

self.addEventListener("push", (event) => {
  let data = {};

  try {
    data = event.data ? event.data.json() : {};
  } catch {
    data = {};
  }

  const title = data.title || "SimpleChat";

  const options = {
    body: data.body || "Pesan baru",
    icon: "SimpleChat.png",
    tag: data.tag || "simplechat",
    renotify: true,
    data: { url: data.url || "./" }
  };

  event.waitUntil(
    (async () => {
      const isIOS = /iPad|iPhone|iPod/.test(self.navigator.userAgent);

      const windows = await self.clients.matchAll({
        type: "window",
        includeUncontrolled: true
      });

      // Aplikasi sedang terbuka & terlihat: tidak perlu notifikasi.
      // (iOS mewajibkan setiap push ditampilkan, jadi dikecualikan.)
      const appVisible = windows.some(
        (client) => client.visibilityState === "visible" && client.focused
      );

      if (appVisible && !isIOS) return;

      await self.registration.showNotification(title, options);
    })()
  );
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();

  const target = new URL(
    event.notification.data?.url || "./",
    self.registration.scope
  ).href;

  event.waitUntil(
    (async () => {
      const windows = await self.clients.matchAll({
        type: "window",
        includeUncontrolled: true
      });

      for (const client of windows) {
        if (client.url.startsWith(self.registration.scope) && "focus" in client) {
          return client.focus();
        }
      }

      return self.clients.openWindow(target);
    })()
  );
});
