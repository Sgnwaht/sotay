/* =========================================================
   Sổ Tay – Service Worker (sw.js)
   - Lưu sẵn (cache) toàn bộ file của app → mở tức thì, chạy offline 100%
   - Xử lý nút bấm trên thông báo nhắc hẹn (Hoàn thành / Hoãn)
   Khi sửa code app, hãy tăng số VERSION để điện thoại tải bản mới.
   ========================================================= */
const VERSION = 'v1.2.1';
const FONT_CACHE = 'sotay-fonts'; // font Google đã tải, dùng lại khi offline
const CACHE = 'sotay-' + VERSION;
const ASSETS = [
  './',
  './index.html',
  './style.css',
  './app.js',
  './manifest.json',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './icons/maskable-512.png',
  './icons/apple-touch-icon.png',
  './icons/badge-96.png',
];

/* Cài đặt: tải và lưu toàn bộ file vào cache */
self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE)
      .then((cache) => cache.addAll(ASSETS))
      .then(() => self.skipWaiting())
  );
});

/* Kích hoạt: xoá cache của các phiên bản cũ */
self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k.startsWith('sotay-') && k !== CACHE && k !== FONT_CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

/* Lấy file: trả ngay bản trong cache (nhanh, offline), đồng thời cập nhật ngầm từ mạng */
self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  // Font Google: lưu lần đầu, sau đó dùng offline (cache-first)
  if (url.hostname === 'fonts.googleapis.com' || url.hostname === 'fonts.gstatic.com') {
    event.respondWith(caches.open(FONT_CACHE).then(async (cache) => {
      const hit = await cache.match(req);
      if (hit) return hit;
      try { const res = await fetch(req); if (res && (res.ok || res.type === 'opaque')) cache.put(req, res.clone()); return res; }
      catch (e) { return new Response('', { status: 503 }); }
    }));
    return;
  }
  if (url.origin !== self.location.origin) return; // API đồng bộ (GitHub, Google) luôn đi thẳng ra mạng

  event.respondWith((async () => {
    const cache = await caches.open(CACHE);
    const isPage = req.mode === 'navigate';
    const cached = await cache.match(isPage ? './index.html' : req, { ignoreSearch: true });

    const network = fetch(req)
      .then((res) => {
        if (res && res.ok && res.type === 'basic') cache.put(isPage ? './index.html' : req, res.clone());
        return res;
      })
      .catch(() => null);

    if (cached) {
      event.waitUntil(network); // cập nhật ngầm cho lần mở sau
      return cached;
    }
    const res = await network;
    if (res) return res;
    return new Response('Đang offline và chưa có bản lưu của file này.', { status: 503, headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
  })());
});

/* Bấm vào thông báo hoặc nút trên thông báo */
self.addEventListener('notificationclick', (event) => {
  const n = event.notification;
  const action = event.action || 'open';
  const id = n.data && n.data.id;
  n.close();
  event.waitUntil((async () => {
    const all = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    if (all.length) {
      // App đang mở → đưa lên trước và gửi lệnh cho app xử lý
      const client = all.find((c) => c.focused) || all[0];
      try { await client.focus(); } catch (e) { /* một số máy không cho focus */ }
      client.postMessage({ type: 'notif-action', action, id });
      return;
    }
    // App đã đóng → mở app kèm lệnh trên địa chỉ
    const url = new URL('./?notif=' + encodeURIComponent(action) + '&id=' + encodeURIComponent(id || ''), self.registration.scope).href;
    await self.clients.openWindow(url);
  })());
});
