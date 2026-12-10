// Lifts: caches the app shell only. Never touches Apps Script (data) requests.
// Shell files are served from the cache instantly and refreshed in the background
// (stale-while-revalidate), so opening the app never waits on GitHub Pages. The
// background fetch bypasses the HTTP cache (GitHub Pages sends max-age=600, which once
// kept a home-screen phone on an old index.html). When the page changed, open windows
// get a 'shell-updated' message and the page reloads once if it was only just opened.
var CACHE = 'lifts-shell-v6';
/* plan.js?v= must match the <script src> in index.html. The page and this cache
   move together, so a new index.html never runs against a cached older plan.js. */
var SHELL = ['./', 'index.html', 'plan.js?v=6', 'manifest.webmanifest', 'icon-180.png', 'icon-512.png'];
self.addEventListener('install', function (e) {
  e.waitUntil(caches.open(CACHE).then(function (c) {
    return Promise.all(SHELL.map(function (u) { return c.add(new Request(u, { cache: 'reload' })); }));
  }).then(function () { return self.skipWaiting(); }));
});
self.addEventListener('activate', function (e) {
  e.waitUntil(caches.keys().then(function (ks) {
    return Promise.all(ks.filter(function (k) { return k !== CACHE; }).map(function (k) { return caches.delete(k); }));
  }).then(function () { return self.clients.claim(); }).then(function () {
    return self.clients.matchAll({ type: 'window' }).then(function (cs) {
      return Promise.all(cs.map(function (c) {
        if (!c.navigate || !c.url) return null;
        return c.navigate(c.url).catch(function () { return null; });
      }));
    });
  }));
});
function tell(msg) {
  return self.clients.matchAll({ type: 'window' }).then(function (cs) { cs.forEach(function (c) { c.postMessage(msg); }); });
}
function fresh(url) { return fetch(url, { cache: 'reload', credentials: 'same-origin', redirect: 'follow' }); }
function refreshShell(c) {
  // The page changed: pull every shell file fresh first so a reload never mixes versions.
  return Promise.all(SHELL.map(function (u) {
    return fresh(u).then(function (r) { return r && r.ok ? c.put(new Request(u), r) : null; }).catch(function () { return null; });
  }));
}
function refresh(req, hit, shellDoc) {
  var net = fresh(req.url);
  return net.then(function (res) {
    if (!res || !res.ok) return res;
    var copy = res.clone();
    return caches.open(CACHE).then(function (c) {
      var changed = Promise.resolve(false);
      if (hit && shellDoc) {
        changed = Promise.all([hit.clone().text(), res.clone().text()]).then(function (t) { return t[0] !== t[1]; }).catch(function () { return false; });
      }
      return changed.then(function (diff) {
        return c.put(req, copy).then(function () {
          if (diff) return refreshShell(c).then(function () { return tell({ type: 'shell-updated' }); });
        });
      });
    }).then(function () { return res; });
  });
}
self.addEventListener('fetch', function (e) {
  var req = e.request;
  if (req.method !== 'GET') return;
  var url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  if (/\/sw\.js$/.test(url.pathname)) return; // the browser must see worker updates itself
  var shellDoc = req.mode === 'navigate' || /\/(index\.html)?$/.test(url.pathname);
  e.respondWith(caches.match(req, { ignoreSearch: true }).then(function (hit) {
    var net = refresh(req, hit && hit.clone(), shellDoc); // clone now: the page consumes `hit`
    if (hit) { e.waitUntil(net.catch(function () { return null; })); return hit; }
    return net.catch(function () { return caches.match('./') || caches.match('index.html'); });
  }));
});
