/* Service Worker — يخلّي التطبيق يفتح ويشتغل من غير نت */
var CACHE = 'mysat-v4';
var ASSETS = ['./', './index.html', './manifest.webmanifest',
  './icon-192.png', './icon-512.png'];

self.addEventListener('install', function (e) {
  e.waitUntil(caches.open(CACHE).then(function (c) { return c.addAll(ASSETS); })
    .then(function () { return self.skipWaiting(); }));
});

self.addEventListener('activate', function (e) {
  e.waitUntil(caches.keys().then(function (ks) {
    return Promise.all(ks.filter(function (k) { return k !== CACHE; })
      .map(function (k) { return caches.delete(k); }));
  }).then(function () { return self.clients.claim(); }));
});

self.addEventListener('fetch', function (e) {
  var req = e.request;
  if (req.method !== 'GET') return;
  // صفحات: جرّب النت الأول، ولو مفيش نت هات من الكاش
  if (req.mode === 'navigate') {
    e.respondWith(fetch(req, { cache: 'reload' }).then(function (r) {
      var cp = r.clone();
      caches.open(CACHE).then(function (c) { c.put('./index.html', cp); });
      return r;
    }).catch(function () {
      return caches.match('./index.html').then(function (r) { return r || caches.match('./'); });
    }));
    return;
  }
  // بيانات الترددات: دايماً من النت (عشان التحديثات توصل) — مفيش كاش
  if (req.url.indexOf('/data/') !== -1) {
    e.respondWith(fetch(req).catch(function () { return caches.match(req); }));
    return;
  }
  e.respondWith(caches.match(req).then(function (r) {
    return r || fetch(req).then(function (res) {
      if (res && res.status === 200 && res.type === 'basic') {
        var cp = res.clone();
        caches.open(CACHE).then(function (c) { c.put(req, cp); });
      }
      return res;
    }).catch(function () { return r; });
  }));
});
