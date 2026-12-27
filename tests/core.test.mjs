// 画像処理コアの単体テスト（依存なし: node --test tests/）
// index.html の「画像処理コア」区間をそのまま取り出して実行するので、画面と同じ関数を検証できる。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const html = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8');
function section(start, end) {
  const a = html.indexOf(start), b = html.indexOf(end, a);
  assert.ok(a >= 0 && b > a, `区間が見つかりません: ${start}`);
  return html.slice(a, b);
}
const ctx = { Math, Float32Array, Uint8ClampedArray, Int32Array, Uint16Array, Array, Number, String, isFinite, Infinity, NaN };
vm.createContext(ctx);
vm.runInContext(section('/* ====== 画像処理コア', '/* ====== Worker'), ctx);
vm.runInContext(section('/* ====== iOS/ブラウザ Canvas 上限対策', '/* ====== 画像処理コア'), ctx);
vm.runInContext(section('/* ====== 文字列ユーティリティ', '/* ====== /文字列ユーティリティ'), ctx);
vm.runInContext(fs.readFileSync(new URL('../ai-engine.js', import.meta.url), 'utf8'), ctx);
const AI = vm.runInContext('AIEngine', ctx), T = AI._t;
// 1枚まるごと処理（帯分割なし）
const full = (src, W, H, oW, oH, o = {}) =>
  ctx.enhanceRows({ src, W, H, sy0: 0, oW, oH, y0: 0, y1: oH, sharp: 0, denoise: 0, alpha: false, ...o });

function gray(W, H, f) {
  const d = new Uint8ClampedArray(W * H * 4);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const v = f(x, y), o = (y * W + x) * 4;
    d[o] = d[o + 1] = d[o + 2] = v; d[o + 3] = 255;
  }
  return d;
}

test('縮小時（出力上限で縮む時）にエイリアシングしない', () => {
  // 1px 周期の縞（ナイキスト）を 0.6 倍に縮小 → 正しいローパスなら平均 127.5 付近の灰色になる
  const W = 200, H = 8, oW = 120, oH = 8;
  const src = gray(W, H, x => (x & 1) ? 255 : 0);
  const dst = full(src, W, H, oW, oH);
  let maxDev = 0;
  for (let x = 6; x < oW - 6; x++) maxDev = Math.max(maxDev, Math.abs(dst[(4 * oW + x) * 4] - 127.5));
  assert.ok(maxDev < 20, `縞が残っています（中間灰からの最大ずれ ${maxDev.toFixed(1)}）`);
});

test('拡大は従来どおり（平坦な画像は平坦のまま・端で値が崩れない）', () => {
  const W = 10, H = 10;
  const src = gray(W, H, () => 77);
  const dst = full(src, W, H, 40, 40);
  for (let i = 0; i < dst.length; i += 4) assert.equal(dst[i], 77);
});

// 再現性のある疑似乱数の画像（色つき・透過つき）
function noisy(W, H, alpha) {
  const d = new Uint8ClampedArray(W * H * 4); let s = 7;
  for (let i = 0; i < d.length; i++) { s = (s * 1103515245 + 12345) & 0x7fffffff; d[i] = (i & 3) === 3 ? (alpha ? (s >> 16) & 255 : 255) : (s >> 16) & 255; }
  return d;
}

test('等倍・効果なしなら1画素も変わらない', () => {
  const src = noisy(31, 17);
  assert.deepEqual(full(src, 31, 17, 31, 17), src);
});

test('帯に分けて並列処理しても、まとめて処理した結果と完全に一致する', () => {
  const W = 40, H = 37;
  for (const [oW, oH] of [[80, 74], [120, 111], [25, 23]]) for (const alpha of [false, true]) for (const [sharp, denoise] of [[0, 0], [1.5, 2]]) {
    const src = noisy(W, H, alpha), want = full(src, W, H, oW, oH, { alpha, sharp, denoise }), got = new Uint8ClampedArray(want.length);
    for (let y0 = 0; y0 < oH; y0 += 11) {
      const y1 = Math.min(oH, y0 + 11), [a, b] = ctx.srcRows(H, oH, y0, y1, sharp, denoise);
      got.set(ctx.enhanceRows({ src: src.slice(a * W * 4, b * W * 4), W, H, sy0: a, oW, oH, y0, y1, sharp, denoise, alpha }), y0 * oW * 4);
    }
    assert.deepEqual(got, want, `${oW}x${oH} alpha=${alpha} sharp=${sharp} denoise=${denoise}`);
  }
});

test('シャープを強くしても輪郭に大きな白黒フチが出ない', () => {
  const src = gray(20, 8, x => x < 10 ? 60 : 180), dst = full(src, 20, 8, 80, 32, { sharp: 5 });
  let lo = 255, hi = 0; for (let i = 0; i < dst.length; i += 4) { lo = Math.min(lo, dst[i]); hi = Math.max(hi, dst[i]); }
  assert.ok(lo >= 40 && hi <= 200, `範囲 ${lo}〜${hi}`);
});

test('ノイズ除去: ザラつきを減らし、輪郭は残す', () => {
  const n = noisy(40, 20), W = 40, H = 20, src = gray(W, H, (x, y) => (x < 20 ? 60 : 190) + (n[(y * W + x) * 4] % 17) - 8);
  const dst = ctx.denoiseEdge(src, W, H, 2), sd = (d, x0, x1) => { let s = 0, q = 0, c = 0; for (let y = 3; y < H - 3; y++) for (let x = x0; x < x1; x++) { const v = d[(y * W + x) * 4]; s += v; q += v * v; c++; } return Math.sqrt(q / c - (s / c) ** 2); };
  assert.ok(sd(dst, 3, 17) < sd(src, 3, 17) * 0.5, 'ノイズが半減していない');
  assert.ok(dst[(10 * W + 20) * 4] - dst[(10 * W + 19) * 4] > 100, '輪郭がぼけた');
});

test('透過画像: 透明部分の黒が縁に滲まない', () => {
  const W = 12, H = 6, src = new Uint8ClampedArray(W * H * 4);
  for (let y = 0; y < H; y++) for (let x = 6; x < W; x++) src.set([200, 200, 200, 255], (y * W + x) * 4);
  const dst = full(src, W, H, 48, 24, { alpha: true });
  for (let i = 0; i < dst.length; i += 4) if (dst[i + 3] > 8) assert.ok(dst[i] > 180, `縁の明るさ ${dst[i]}`);
});

test('AI: モデルファイルの大きさと値が正しい', () => {
  for (const m of Object.values(AI.MODELS)) {
    const b = fs.readFileSync(new URL('../' + m.file, import.meta.url));
    assert.equal(b.length, T.weightCount(m.convs) * 2, m.file);
    const w = T.decodeF16(b.buffer.slice(b.byteOffset, b.byteOffset + b.length));
    assert.ok(w.every(v => Number.isFinite(v)), m.file);
  }
  assert.deepEqual([...T.decodeF16(new Uint16Array([0x3c00, 0xc000, 0x3555, 0]).buffer)].map(v => +v.toFixed(3)), [1, -2, 0.333, 0]);
});

test('AI: タイル分割→貼り戻しで抜け・継ぎ目が出ない（×4・×2・上限での縮小）', () => {
  // 推論の代わりに「なめらかな斜めグラデーション」を4倍で返す偽タイルを使う
  const W = 70, H = 45, pad = 16, { tiles, cw, ch } = T.planTiles(W, H, 32), w4 = (cw + pad * 2) * 4, h4 = (ch + pad * 2) * 4;
  assert.equal(tiles.reduce((s, t) => s + t.w * t.h, 0), W * H);
  const f = (x, y) => 0.2 + 0.4 * x / (W * 4) + 0.3 * y / (H * 4);
  for (const [oW, oH] of [[280, 180], [140, 90], [210, 135], [51, 33]]) {
    const dst = new Uint8ClampedArray(oW * oH * 4), wx = T.axisWeights(W * 4, oW), wy = T.axisWeights(H * 4, oH);
    for (const t of tiles) {
      const tile = new Float32Array(w4 * h4 * 3);
      for (let y = 0; y < h4; y++) for (let x = 0; x < w4; x++) tile.fill(f((t.x - pad) * 4 + x, (t.y - pad) * 4 + y), (y * w4 + x) * 3, (y * w4 + x) * 3 + 3);
      T.pasteTile(tile, w4, h4, pad, t, wx, wy, dst, oW, oH);
    }
    for (let y = 0; y < oH; y++) for (let x = 0; x < oW; x++) {
      const o = (y * oW + x) * 4, want = 255 * f((x + .5) * W * 4 / oW - .5, (y + .5) * H * 4 / oH - .5);
      assert.ok(dst[o + 3] === 255 && Math.abs(dst[o] - want) <= 1.01, `${oW}x${oH} (${x},${y}) ${dst[o]} ≠ ${want.toFixed(1)}`);
    }
  }
});

test('引き継ぎ: 自分の設定だけを運び、壊れたコードや他アプリのコードは入れない', () => {
  const mk = () => { const m = new Map(); return { get length() { return m.size; }, key: i => [...m.keys()][i] ?? null, getItem: k => m.get(k) ?? null, setItem: (k, v) => m.set(k, String(v)) }; };
  const g = {}; new Function('window', fs.readFileSync(new URL('../move.js', import.meta.url), 'utf8'))(g);
  const make = (storage, codePrefix = 'AIENH-MOVE1:') => g.createMove({ codePrefix, keyPrefixes: ['aie_prefs', 'aie_learn_v2'], storage });
  const a = mk(), b = mk(); a.setItem('aie_prefs', '{"kindSelect":"anime","メモ":"椿🌺"}'); a.setItem('aie_learn_v2', '{"rate":1234}'); a.setItem('fxnavi_token', 'secret');
  const code = make(a).code();
  assert.equal(make(b).apply('コード: ' + code + '\n'), 2);
  assert.equal(b.getItem('aie_prefs'), a.getItem('aie_prefs')); assert.equal(b.getItem('fxnavi_token'), null);
  for (const bad of ['', 'ただの文章', 'AIENH-MOVE1:壊れた', make(a, 'OTHER-MOVE1:').code()]) assert.equal(make(mk()).apply(bad), 0);
});

test('オフライン用に保存するファイル・アイコンがすべて実在する', () => {
  const at = f => new URL('../' + f.replace(/\?.*$/, ''), import.meta.url);
  const shell = [...fs.readFileSync(at('sw.js'), 'utf8').match(/const SHELL = \[([\s\S]*?)\]/)[1].matchAll(/'\.\/([^']+)'/g)].map(m => m[1]);
  const icons = JSON.parse(fs.readFileSync(at('manifest.webmanifest'), 'utf8')).icons.map(i => i.src);
  const links = [...html.matchAll(/<link rel="(?:icon|apple-touch-icon)"[^>]*href="([^"]+)"/g)].map(m => m[1]);
  assert.ok(shell.length >= 8 && icons.length === 3 && links.length === 3);
  for (const f of [...shell, ...icons, ...links]) assert.ok(fs.existsSync(at(f)), f);
  for (const f of [...icons, ...links]) assert.ok(shell.includes(f), 'オフライン保存の対象外: ' + f);
});

test('おまかせ: 初回はAIを試し、実測後は種類ごとの速度で判定する', () => {
  const c = { Math, isFinite, Infinity, learn: {}, navigator: {}, deviceProfile: () => ({ mobile: true, webgl: true, mem: 0 }), aiCapFromLearn: () => Infinity };
  vm.createContext(c); vm.runInContext(section('// AIを許可する入力px上限', 'async function autoEnhance'), c);
  const mode = kind => { const d = c.autoDecide(1152, 2048, kind); return [d.mode, d.scale]; };
  assert.deepEqual(mode('photo'), ['ai', 2]);                       // 未計測
  c.learn = { rates: { anime: 63000 } };                            // iPhone実測に近い値（236万画素 37秒）
  assert.deepEqual(mode('anime'), ['ai', 2]); assert.deepEqual(mode('photo'), ['ai', 2]);
  assert.ok(Math.abs(c.aiRate('photo') - 32267) < 5);
  c.learn = { rates: { photo: 9000 } };                             // 遅い端末: 写真は262秒の見込み
  assert.deepEqual(mode('photo'), ['canvas', 2]); assert.match(c.autoDecide(1152, 2048, 'photo').reason, /約262秒/);
  c.learn = { rate: 63000 }; assert.deepEqual(mode('anime'), ['ai', 2]);   // 旧形式の記録も使える
});

test('safeSize: iOS の上限（1辺4096・面積16.7M）を超えない', () => {
  for (const [W, H, s] of [[8064, 6048, 2], [4032, 3024, 4], [100, 5000, 4], [300, 200, 4]]) {
    const r = ctx.safeSize(W, H, s);
    assert.ok(Math.max(r.oW, r.oH) <= 4096 && r.oW * r.oH <= 16777216, `${W}x${H}x${s} → ${r.oW}x${r.oH}`);
  }
  const r = ctx.safeSize(4000, 3000, 4, { area: 67108864, side: 8192 });   // メモリの多いPC
  assert.ok(r.oW === 8192 && r.oW * r.oH <= 67108864);
  assert.deepEqual({ ...ctx.safeSize(300, 200, 4) }, { oW: 1200, oH: 800, capped: false });
});

test('escapeHTML: ファイル名経由のHTML注入を無害化', () => {
  assert.equal(ctx.escapeHTML('<img src=x onerror=alert(1)>&"\''), '&lt;img src=x onerror=alert(1)&gt;&amp;&quot;&#39;');
});

test('outName: 元のファイル名から保存名を作る', () => {
  assert.equal(ctx.outName('IMG_0001.HEIC', 4, 'png'), 'IMG_0001_x4.png');
  assert.equal(ctx.outName('写真.jpeg', 2, 'jpg'), '写真_x2.jpg');
  assert.equal(ctx.outName('', 3, 'webp'), 'enhanced_x3.webp');
  assert.equal(ctx.outName('a/b\\c:d*?.png', 2, 'png'), 'a_b_c_d___x2.png');
});
