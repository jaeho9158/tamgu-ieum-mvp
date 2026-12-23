/* 인터넷이 없을 때 앱을 여는 용도. 늘 새 파일을 먼저 받고, 4초 안에 못 받으면 간직한 것을 씀.
   그래서 새로 올린 화면이 옛 파일에 가려지지 않음. 학생이 적은 기록은 여기 담지 않음(localStorage에만 있음).
   끄고 싶으면 이 파일을 self.registration.unregister()만 하는 것으로 바꿔 올리면 됨 */
const C = 'engram-1';
const CORE = ['./', 'classify.js', 'sky-art.js', 'topic-detail.js', 'convert.js', 'manifest.webmanifest', 'icons/icon-192.png',
  ...['med', 'care', 'pharm', 'bio', 'chem', 'math', 'phys', 'earth', 'ai', 'eng', 'plan', 'test', 'write', 'next'].map((x) => `icons/sky/${x}.webp`)];
self.addEventListener('install', (e) => { self.skipWaiting(); e.waitUntil(caches.open(C).then((c) => c.addAll(CORE))); });
self.addEventListener('activate', (e) => e.waitUntil(caches.keys().then((k) => Promise.all(k.filter((x) => x.startsWith('engram-') && x !== C).map((x) => caches.delete(x)))).then(() => self.clients.claim())));
self.addEventListener('fetch', (e) => {
  const u = new URL(e.request.url);
  if (e.request.method !== 'GET' || u.origin !== location.origin || !u.href.startsWith(self.registration.scope)) return;
  const key = u.origin + u.pathname.replace(/index\.html$/, '');
  e.respondWith((async () => {
    const old = await caches.open(C).then((c) => c.match(key));
    const net = fetch(e.request).then((r) => { if (r.ok && r.type === 'basic') { const k = r.clone(); e.waitUntil(caches.open(C).then((c) => c.put(key, k)).catch(() => {})); } return r; });
    if (!old) return net;
    net.catch(() => {});
    return Promise.race([net.catch(() => old), new Promise((ok) => setTimeout(() => ok(old), 4000))]);
  })());
});
