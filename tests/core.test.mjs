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
const ctx = { Math, Float32Array, Uint8ClampedArray, Array, Number, String, isFinite, Infinity };
vm.createContext(ctx);
vm.runInContext(section('/* ====== 画像処理コア', '/* ====== Worker'), ctx);
vm.runInContext(section('/* ====== iOS/ブラウザ Canvas 上限対策', '/* ====== 画像処理コア'), ctx);
vm.runInContext(section('/* ====== 文字列ユーティリティ', '/* ====== /文字列ユーティリティ'), ctx);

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
  const dst = ctx.resizeSeparable(src, W, H, oW, oH, 3);
  let maxDev = 0;
  for (let x = 6; x < oW - 6; x++) maxDev = Math.max(maxDev, Math.abs(dst[(4 * oW + x) * 4] - 127.5));
  assert.ok(maxDev < 20, `縞が残っています（中間灰からの最大ずれ ${maxDev.toFixed(1)}）`);
});

test('拡大は従来どおり（平坦な画像は平坦のまま・端で値が崩れない）', () => {
  const W = 10, H = 10;
  const src = gray(W, H, () => 77);
  const dst = ctx.resizeSeparable(src, W, H, 40, 40, 3);
  for (let i = 0; i < dst.length; i += 4) assert.equal(dst[i], 77);
});

test('アンシャープ: 量0なら入力をそのまま返す', () => {
  const src = gray(4, 4, (x, y) => x * 10 + y);
  assert.equal(ctx.unsharp(src, 4, 4, 0, 1), src);
});

test('safeSize: iOS の上限（1辺4096・面積16.7M）を超えない', () => {
  for (const [W, H, s] of [[8064, 6048, 2], [4032, 3024, 4], [100, 5000, 4], [300, 200, 4]]) {
    const r = ctx.safeSize(W, H, s);
    assert.ok(Math.max(r.oW, r.oH) <= 4096 && r.oW * r.oH <= 16777216, `${W}x${H}x${s} → ${r.oW}x${r.oH}`);
  }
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
