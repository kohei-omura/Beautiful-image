// AI Image Enhancer Service Worker
const CACHE = 'ai-enhancer-v2';
const SHELL = [
  './',
  './index.html',
  './manifest.webmanifest',
  './enh-icon-192.png',
  './enh-icon-512.png',
  './enh-icon-maskable-512.png',
  './enh-apple-touch-icon.png'
];

self.addEventListener('install', e => {
  self.skipWaiting();
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(SHELL).catch(() => {})));
});

self.addEventListener('activate', e => {
  e.waitUntil(
    caches.keys()
      .then(keys => Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', e => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);

  // 正常な応答だけを保存する（404 やエラーを保存すると以後ずっと壊れたまま表示される）
  const save = res => {
    if (res && res.ok && res.type === 'basic') {
      const copy = res.clone();
      caches.open(CACHE).then(c => c.put(req, copy));
    }
    return res;
  };

  // ページ遷移: ネット優先 → オフライン時は同じページのキャッシュ → 無ければアプリ本体
  if (req.mode === 'navigate') {
    e.respondWith(
      fetch(req).then(save).catch(() =>
        caches.match(req).then(hit => hit || caches.match('./index.html')))
    );
    return;
  }

  // 同一オリジン静的: キャッシュを即返しつつ裏で更新（stale-while-revalidate）
  // 以前のキャッシュ優先だと、一度保存したCSSやアイコンが更新されなかった。
  if (url.origin === location.origin) {
    e.respondWith(
      caches.match(req).then(hit => {
        const net = fetch(req).then(save).catch(() => hit || Response.error());
        return hit || net;
      })
    );
    return;
  }

  // Googleフォント: stale-while-revalidate
  if (url.host.includes('fonts.googleapis.com') || url.host.includes('fonts.gstatic.com')) {
    e.respondWith(
      caches.match(req).then(hit => {
        const net = fetch(req).then(res => {
          if (res && (res.ok || res.type === 'opaque')) {
            const copy = res.clone();
            caches.open(CACHE).then(c => c.put(req, copy));
          }
          return res;
        }).catch(() => hit || Response.error());
        return hit || net;
      })
    );
    return;
  }

  // AIモードのCDN(TensorFlow.js / UpscalerJS)等は常にネットワーク取得（キャッシュしない）
});
