// 画面の動作確認（Playwright）: node tests/e2e.mjs [スクショ保存先] [--only=mobile|desktop|ai|move]
// ローカルで静的配信 → 画像を読み込み → Canvas モードで処理 → 結果・保存名・貼り付け・スマホ幅を検証。
// AI モードは小さな画像でソフトウェアWebGL上の実推論まで行う（実GPUでの速度は対象外）。
// --only を付けた4つを同時に走らせると速い。
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { chromium } = require('playwright');

const root = path.resolve(new URL('..', import.meta.url).pathname);
const shotDir = process.argv.slice(2).find(a => !a.startsWith('--'));
const only = (process.argv.find(a => a.startsWith('--only=')) || '').slice(7);
const types = { '.html': 'text/html', '.js': 'text/javascript', '.png': 'image/png', '.webmanifest': 'application/manifest+json', '.css': 'text/css' };
const server = http.createServer((req, res) => {
  let p = path.join(root, decodeURIComponent(new URL(req.url, 'http://x').pathname));
  if (p === root + '/') p += 'index.html';   // GitHub Pages と同じく / は index.html
  if (!p.startsWith(root) || !fs.existsSync(p) || fs.statSync(p).isDirectory()) { res.writeHead(404); return res.end(); }
  res.writeHead(200, { 'content-type': types[path.extname(p)] || 'application/octet-stream' });
  fs.createReadStream(p).pipe(res);
});
await new Promise(r => server.listen(0, r));
const base = `http://127.0.0.1:${server.address().port}/`;

const browser = await chromium.launch({ args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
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

for (const vp of [{ name: 'mobile', width: 375, height: 812 }, { name: 'desktop', width: 1280, height: 900 }].filter(v => !only || v.name === only)) {
  const ctx = await browser.newContext({ viewport: { width: vp.width, height: vp.height }, deviceScaleFactor: 1, serviceWorkers: 'block' });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  page.on('console', m => { if (/AI失敗|WebGPU/.test(m.text())) console.log('   #', m.text()); });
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
  await check(`${vp.name}: 比較画面の左が Before・右が After`, async () => {
    await page.waitForFunction(() => document.getElementById('imgAfter').style.width);
    const r = await page.evaluate(() => {
      const w = document.getElementById('compWrap').getBoundingClientRect();
      const clip = getComputedStyle(document.getElementById('compAfterClip')).clipPath;
      const x = s => document.querySelector(s).getBoundingClientRect().left - w.left;
      return { clip, before: x('.label-before') < w.width / 2, after: x('.label-after') > w.width / 2 };
    });
    assert.ok(/50%\)$/.test(r.clip) && r.before && r.after, JSON.stringify(r));   // After は左50%を切り取り＝右側だけ見える
  });
  await check(`${vp.name}: 等倍・2倍表示と移動`, async () => {
    await page.click('.zoom-btn[data-zoom="2"]');
    const t = () => page.evaluate(() => [imgBefore.style.transform, imgAfter.style.transform]);
    const a = await t(); assert.equal(a[0], a[1]); 
    await page.click('.zoom-btn[data-zoom="0"]'); assert.deepEqual(await t(), ['', '']);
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
    await page.waitForFunction(() => /完了！/.test(document.getElementById('log').textContent), null, { timeout: 120000 });
    assert.match(await page.textContent('#modeUsed'), /Real-ESRGAN/);   // Canvas代替に落ちていないこと
  });
  await check(`${vp.name}: コンソールエラーなし`, async () => { assert.deepEqual(errors, []); });
  await ctx.close();
}

if (!only || only === 'ai') {
  // AI: 外部通信なし・透過保持・中止・2回目はオフライン動作
  const ctx = await browser.newContext({ viewport: { width: 1000, height: 800 } });
  await ctx.route(/fonts\./, r => r.abort());
  const page = await ctx.newPage(), outside = [];
  page.on('request', r => { if (/^https?:/.test(r.url()) && !r.url().startsWith(base) && !/fonts\./.test(r.url())) outside.push(r.url()); });
  await page.goto(base + 'index.html');
  await page.waitForFunction(() => navigator.serviceWorker.controller);
  const file = { name: 't.png', mimeType: 'image/png', buffer: Buffer.from(await makeImage(page)) };
  const runAI = async () => {
    await page.setInputFiles('#fileInput', file); await page.click('#tabAI'); await page.selectOption('#scaleSelect', '3');
    await page.fill('#sharpAmt', '0'); await page.click('#btnProcess');
    await page.waitForFunction(() => !busy, null, { timeout: 100000 });
    return page.evaluate(async () => {
      const i = new Image(); i.src = afterURL; await i.decode(); const c = document.createElement('canvas'); c.width = i.naturalWidth; c.height = i.naturalHeight;
      const g = c.getContext('2d'); g.drawImage(i, 0, 0); const at = (x, y) => Array.from(g.getImageData(x, y, 1, 1).data);
      return { w: c.width, h: c.height, clear: at(20, 70)[3], red: at(180, 10), mode: modeUsed.textContent, log: log.textContent };
    });
  };
  const good = r => assert.ok(r.w === 192 && r.h === 144 && r.clear === 0 && r.red[3] === 255 && r.red[0] > 190 && r.red[1] < 90 && /Real-ESRGAN ×3/.test(r.mode), JSON.stringify(r));
  await check('AI: ×3 の寸法・色・透過が正しい', async () => good(await runAI()));
  await check('AI: 外部サイトに接続しない', async () => assert.deepEqual(outside, []));
  await check('AI: 中止するとすぐ次の操作に戻れる', async () => {
    await page.click('#btnProcess'); await page.click('#btnCancel');
    await page.waitForFunction(() => !busy, null, { timeout: 60000 });
    assert.match(await page.textContent('#log'), /中止しました/);
    assert.equal(await page.isDisabled('#btnProcess'), false);
    assert.ok(!(await page.evaluate(() => learn.aiCrashPx)), '中止が失敗として学習された');
  });
  await check('AI: 2回目以降はオフラインでも動く', async () => {
    await page.waitForFunction(async () => (await (await caches.open('ai-enhancer-ai-v2')).keys()).length >= 2);
    await ctx.setOffline(true); server.closeAllConnections(); server.close();
    await page.reload(); good(await runAI());
  });
  await ctx.close();
}

if (!only || only === 'move') {
  // 引き継ぎ: 古いアプリ → 入れ直した空の新しいアプリ（別々の保存場所）
  const open = async home => {
    const c = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, serviceWorkers: 'block' });
    await c.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: base.slice(0, -1) });
    await c.route(/fonts\./, r => r.abort());
    if (home) await c.addInitScript(() => Object.defineProperty(navigator, 'standalone', { value: true }));
    const p = await c.newPage(); await p.goto(base + 'index.html'); return p;
  };
  const old = await open(true);
  await old.selectOption('#kindSelect', 'anime'); await old.selectOption('#scaleSelect', '3');
  await old.evaluate(() => { learn.rate = 4321; lsSave(); localStorage.setItem('other_app', 'x'); });
  await old.click('#btnMoveCopy');
  await old.waitForFunction(() => /コピーしました/.test(moveMsg.textContent));
  const code = await old.evaluate(() => navigator.clipboard.readText());
  await check('引き継ぎ: 使っているアプリには案内が出ない', async () => { await old.reload(); assert.equal(await old.locator('#movebar .movecard').count(), 0); });
  await check('引き継ぎ: Safariで見ているだけの人には案内が出ない', async () => { const p = await open(false); assert.equal(await p.locator('#movebar .movecard').count(), 0); });
  await check('引き継ぎ: 新しいアプリに設定と学習データが戻る', async () => {
    const p = await open(true); await p.evaluate(t => navigator.clipboard.writeText(t), code);
    assert.equal(await p.locator('#movebar .movecard').count(), 1);
    assert.ok(await p.evaluate(() => document.documentElement.scrollWidth) <= 390, '横にはみ出している');
    if (shotDir) await p.screenshot({ path: `${shotDir}/move-new.png`, fullPage: true });
    await Promise.all([p.waitForEvent('load'), p.click('#movebar [data-move=paste]')]);
    assert.deepEqual(await p.evaluate(() => [kindSelect.value, scaleSelect.value, learn.rate, localStorage.getItem('other_app')]), ['anime', '3', 4321, null]);
    assert.equal(await p.evaluate(() => navigator.clipboard.readText()), '', 'クリップボードが空になっていない');
    assert.equal(await p.locator('#movebar .movecard').count(), 0);
  });
  await check('引き継ぎ: 自動で読めない時は欄に貼り付けて引き継げる', async () => {
    const p = await open(true); await p.evaluate(() => navigator.clipboard.writeText('別の文章'));
    await p.click('#btnMovePaste'); await p.waitForSelector('#movepaste_s', { state: 'visible' });
    await p.fill('#movepaste_s', code); await Promise.all([p.waitForEvent('load'), p.click('#btnMovePaste')]);
    assert.equal(await p.evaluate(() => kindSelect.value), 'anime');
  });
}

await browser.close();
server.close();
console.log(failed ? `\n${failed} 件失敗` : '\nすべて合格');
process.exit(failed ? 1 : 0);
