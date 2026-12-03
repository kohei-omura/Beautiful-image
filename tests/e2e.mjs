// 画面の動作確認（Playwright）: node tests/e2e.mjs [スクショ保存先]
// ローカルで静的配信 → 画像を読み込み → Canvas モードで処理 → 結果・保存名・貼り付け・スマホ幅を検証。
// AI モードはCDNと長い推論時間が必要なため対象外（未確認として扱う）。
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { chromium } = require('playwright');

const root = path.resolve(new URL('..', import.meta.url).pathname);
const shotDir = process.argv[2];
const types = { '.html': 'text/html', '.js': 'text/javascript', '.png': 'image/png', '.webmanifest': 'application/manifest+json', '.css': 'text/css' };
const server = http.createServer((req, res) => {
  const p = path.join(root, decodeURIComponent(new URL(req.url, 'http://x').pathname));
  if (!p.startsWith(root) || !fs.existsSync(p) || fs.statSync(p).isDirectory()) { res.writeHead(404); return res.end(); }
  res.writeHead(200, { 'content-type': types[path.extname(p)] || 'application/octet-stream' });
  fs.createReadStream(p).pipe(res);
});
await new Promise(r => server.listen(0, r));
const base = `http://127.0.0.1:${server.address().port}/`;

const browser = await chromium.launch();
let failed = 0;
async function check(name, fn) {
  try { await fn(); console.log('ok -', name); } catch (e) { failed++; console.log('not ok -', name, '\n   ', e.message); }
}

// 透過のある小さなテスト画像（左半分透明・右半分赤）を画面内で作る
async function makeImage(page) {
  return page.evaluate(async () => {
    const c = document.createElement('canvas'); c.width = 64; c.height = 48;
    const g = c.getContext('2d'); g.fillStyle = '#e33'; g.fillRect(32, 0, 32, 48);
    g.fillStyle = '#fff'; g.font = 'bold 20px sans-serif'; g.fillText('Ab', 36, 30);
    const b = await new Promise(r => c.toBlob(r, 'image/png'));
    return Array.from(new Uint8Array(await b.arrayBuffer()));
  });
}

for (const vp of [{ name: 'mobile', width: 375, height: 812 }, { name: 'desktop', width: 1280, height: 900 }]) {
  const ctx = await browser.newContext({ viewport: { width: vp.width, height: vp.height }, deviceScaleFactor: 1, serviceWorkers: 'block' });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  page.on('console', m => { if (m.type() === 'error' && !/fonts\.(googleapis|gstatic)/.test(m.text())) errors.push(m.text()); });
  await page.goto(base + 'index.html');
  if (shotDir) await page.screenshot({ path: `${shotDir}/${vp.name}-initial.png`, fullPage: true });

  await check(`${vp.name}: 横スクロールが出ない（初期）`, async () => {
    const sw = await page.evaluate(() => document.documentElement.scrollWidth);
    assert.ok(sw <= vp.width, `scrollWidth ${sw} > ${vp.width}`);
  });

  const bytes = await makeImage(page);
  await page.setInputFiles('#fileInput', { name: '<b>test</b>.png', mimeType: 'image/png', buffer: Buffer.from(bytes) });
  await check(`${vp.name}: ファイル名がHTMLとして解釈されない`, async () => {
    assert.equal(await page.locator('#log b').count(), 0);
    assert.match(await page.textContent('#log'), /<b>test<\/b>\.png/);
  });

  // JPEG・×2 で手動実行
  await page.selectOption('#fmtSelect', 'image/jpeg');
  await page.selectOption('#scaleSelect', '2');
  await page.click('#btnProcess');
  await page.waitForSelector('#resultSection.show', { timeout: 30000 });
  await check(`${vp.name}: Canvas ×2 の出力サイズ`, async () => {
    assert.equal((await page.textContent('#outSize')).trim(), '128 × 96 px');
  });
  await check(`${vp.name}: JPEG の透過部分が黒くならず白になる`, async () => {
    const px = await page.evaluate(async () => {
      const i = document.getElementById('imgAfter'); await i.decode();
      const c = document.createElement('canvas'); c.width = i.naturalWidth; c.height = i.naturalHeight;
      const g = c.getContext('2d'); g.drawImage(i, 0, 0); return Array.from(g.getImageData(10, 40, 1, 1).data);
    });
    assert.ok(px[0] > 240 && px[1] > 240 && px[2] > 240, `左上の透過部分の色 ${px}`);
  });
  await check(`${vp.name}: 保存名が元ファイル名＋倍率`, async () => {
    const n = await page.evaluate(() => currentFile && currentFile.name);
    assert.equal(n, '_b_test__b__x2.jpg');
  });
  await check(`${vp.name}: 比較スライダーをキーボードで動かせる`, async () => {
    await page.focus('#compWrap');
    await page.keyboard.press('Home');
    assert.equal(await page.getAttribute('#compWrap', 'aria-valuenow'), '2');
    await page.keyboard.press('ArrowRight');
    assert.equal(await page.getAttribute('#compWrap', 'aria-valuenow'), '7');
  });
  await check(`${vp.name}: 横スクロールが出ない（結果表示）`, async () => {
    const sw = await page.evaluate(() => document.documentElement.scrollWidth);
    assert.ok(sw <= vp.width, `scrollWidth ${sw} > ${vp.width}`);
  });
  if (shotDir) await page.screenshot({ path: `${shotDir}/${vp.name}-result.png`, fullPage: true });

  await check(`${vp.name}: クリップボード貼り付けで読み込める`, async () => {
    await page.evaluate(async (arr) => {
      const f = new File([new Uint8Array(arr)], 'image.png', { type: 'image/png' });
      const dt = new DataTransfer(); dt.items.add(f);
      document.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true }));
    }, bytes);
    assert.equal(await page.evaluate(() => originalFile && originalFile.name), 'pasted.png');
    assert.equal(await page.isDisabled('#btnAuto'), false);
  });
  await check(`${vp.name}: おまかせ実行が完走する`, async () => {
    await page.click('#btnAuto');
    await page.waitForFunction(() => /完了/.test(document.getElementById('log').textContent), null, { timeout: 120000 });
  });
  await check(`${vp.name}: コンソールエラーなし`, async () => { assert.deepEqual(errors, []); });
  await ctx.close();
}

await browser.close();
server.close();
console.log(failed ? `\n${failed} 件失敗` : '\nすべて合格');
process.exit(failed ? 1 : 0);
