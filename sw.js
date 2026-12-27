// AI Image Enhancer Service Worker
const CACHE = 'ai-enhancer-v6';
// AIライブラリとモデル（約8MB）。中身を変える時はファイル名を変えるので、本体の更新では消さない。
const AI_CACHE = 'ai-enhancer-ai-v2';
const SHELL = [
  './',
  './index.html',
  './ai-engine.js?v=6',
  './move.js',
  './manifest.webmanifest',
  './enh-icon-192.png?v=2',
  './enh-icon-512.png?v=2',
  './enh-icon-maskable-512.png?v=2',
  './enh-apple-touch-icon.png?v=2',
  './enh-favicon-32.png?v=2'
];

self.addEventListener('install', e => {
  self.skipWaiting();
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(SHELL).catch(() => {})));
});

self.addEventListener('activate', e => {
  e.waitUntil(
    caches.keys()
      .then(keys => Promise.all(keys
        // 同じドメインの他アプリのキャッシュには触らない
        .filter(k => k.startsWith('ai-enhancer-') && k !== CACHE && k !== AI_CACHE)
        .map(k => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', e => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);

  // AIライブラリ・モデル: 一度取得したら保存分を使う（オフライン可・再ダウンロードなし）
  if (url.origin === location.origin && /\/(vendor|models)\//.test(url.pathname)) {
    e.respondWith(
      caches.open(AI_CACHE).then(async c => {
        const hit = await c.match(req);
        if (hit) return hit;
        const res = await fetch(req);
        if (res.ok) e.waitUntil(c.put(req, res.clone()).catch(() => {}));
        return res;
      })
    );
    return;
  }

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
});
