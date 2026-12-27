/* ============================================================
   AI超解像エンジン（Real-ESRGAN 小型版 / SRVGGNetCompact ×4）
   - 推論は TensorFlow.js の標準演算だけで構成（vendor/ に同梱・外部通信なし）
   - 画像を重なりつきタイルに分けて処理するので、使用メモリは画像サイズに依存しない
   - 4倍で復元してから目的の倍率へ Lanczos-3 で縮める（×2・×3 は高密度化で滑らかになる）
   - 逆投影: 結果を縮めると元画像に戻るように補正し、色ずれと「作り物感」を抑える
   ============================================================ */
(function(root){
'use strict';
const UP=4;
// pad: タイルの重なり（元画像px）。まとめて処理した時との差が見えない最小値を実測で決めた。
// 層の浅い anime は 10 で十分（最大誤差 約3/255）。写真用は 16 より減らすと継ぎ目の誤差が増える。
const MODELS={
  wdn:    {file:'models/general-wdn-x4v3.f16.bin', convs:32, pad:16},   // 質感を残す（ノイズ除去 弱）
  general:{file:'models/general-x4v3.f16.bin',     convs:32, pad:16},   // ノイズをしっかり消す
  anime:  {file:'models/animevideo-v3.f16.bin',    convs:16, pad:10},   // イラスト・アニメ・ゲーム画面
};
// ノイズ除去の段階 → 2モデルの混合率と逆投影の強さ（ノイズを消す時は元画像へ戻しすぎない）
const LEVELS=[{mix:0,bp:.8},{mix:.35,bp:.4},{mix:.7,bp:.1},{mix:1,bp:0}];

/* ---------- 純粋関数（単体テスト対象） ---------- */
function decodeF16(buf){
  const h=new Uint16Array(buf), out=new Float32Array(h.length);
  for(let i=0;i<h.length;i++){
    const v=h[i], e=(v>>10)&31, m=v&1023, s=(v&0x8000)?-1:1;
    out[i]= e===0 ? s*m*Math.pow(2,-24) : e===31 ? (m?NaN:s*Infinity) : s*(1+m/1024)*Math.pow(2,e-15);
  }
  return out;
}
function weightCount(convs){ const c=(i,o)=>9*i*o+o; return c(3,64)+64+convs*(c(64,64)+64)+c(64,48); }
// タイル分割: core 以下で画像をちょうど等分する大きさを選ぶ（端数のタイルで計算を無駄にしない）。
// 全タイル同じ大きさなのでGPUの準備は1回で済む。必ず全体を1回ずつ覆う。
function planTiles(W,H,core){
  const nx=Math.ceil(W/core), ny=Math.ceil(H/core), cw=Math.ceil(W/nx), ch=Math.ceil(H/ny), t=[];
  for(let y=0;y<H;y+=ch) for(let x=0;x<W;x+=cw) t.push({x,y,w:Math.min(cw,W-x),h:Math.min(ch,H-y)});
  return {tiles:t,cw,ch};
}
function mirror(i,n){ if(n===1) return 0; const p=2*(n-1); i=((i%p)+p)%p; return i<n?i:p-i; }
// タイル＋重なりを RGB(0..1) で切り出す。画像の外側は鏡像で埋める（端の暗い縁を防ぐ）。
function cutTile(src,W,H,tx,ty,tw,th,pad){
  const out=new Float32Array(tw*th*3), xs=new Int32Array(tw);
  for(let i=0;i<tw;i++) xs[i]=mirror(tx-pad+i,W)*4;
  for(let j=0,o=0;j<th;j++){
    const row=mirror(ty-pad+j,H)*W*4;
    for(let i=0;i<tw;i++){ const s=row+xs[i]; out[o++]=src[s]/255; out[o++]=src[s+1]/255; out[o++]=src[s+2]/255; }
  }
  return out;
}
// 4倍画像(長さ n4)→出力(長さ nOut)の Lanczos-3 重み。縮小なので窓を比率倍に広げる。
function axisWeights(n4,nOut){
  const r=n4/nOut, fs=Math.max(1,r), sup=3*fs, cnt=Math.ceil(sup*2)+1;
  const start=new Int32Array(nOut), w=new Float32Array(nOut*cnt);
  const L=x=>{ if(x===0) return 1; if(Math.abs(x)>=3) return 0; const p=Math.PI*x; return 3*Math.sin(p)*Math.sin(p/3)/(p*p); };
  for(let i=0;i<nOut;i++){
    const c=(i+.5)*r-.5, s=Math.floor(c-sup)+1; start[i]=s; let sum=0;
    for(let k=0;k<cnt;k++){ const v=L((c-(s+k))/fs); w[i*cnt+k]=v; sum+=v; }
    for(let k=0;k<cnt;k++) w[i*cnt+k]/=sum;
  }
  return {start,w,cnt,r};
}
// 出力iの中心がどのタイルに属するか（境界の重複・抜けが起きないよう1か所で決める）
function outRange(t0,len,r,nOut){
  const f=p=>Math.max(0,Math.min(nOut,Math.ceil(p*UP/r-.5)));
  return [f(t0),f(t0+len)];
}
// 推論済みタイル(4倍・重なりつき)を、出力画像の担当範囲へ直接書き込む
function pasteTile(tile,w4,h4,pad,t,wx,wy,dst,oW,oH){
  const [x0,x1]=outRange(t.x,t.w,wx.r,oW), [y0,y1]=outRange(t.y,t.h,wy.r,oH);
  const nx=x1-x0, ny=y1-y0; if(nx<=0||ny<=0) return;
  const offX=(t.x-pad)*UP, offY=(t.y-pad)*UP;
  const cx=v=>v<0?0:v>=w4?w4-1:v, cl=v=>v<0?0:v>=h4?h4-1:v;
  const ry0=cl(wy.start[y0]-offY), ry1=cl(wy.start[y1-1]+wy.cnt-1-offY), rows=ry1-ry0+1;
  const tmp=new Float32Array(rows*nx*3);
  for(let i=0;i<nx;i++){
    const s=wx.start[x0+i]-offX, wb=(x0+i)*wx.cnt;
    for(let k=0;k<wx.cnt;k++){
      const q=wx.w[wb+k]; if(q<1e-6&&q>-1e-6) continue;
      let a=(ry0*w4+cx(s+k))*3, o=i*3;
      for(let y=0;y<rows;y++,a+=w4*3,o+=nx*3){ tmp[o]+=tile[a]*q; tmp[o+1]+=tile[a+1]*q; tmp[o+2]+=tile[a+2]*q; }
    }
  }
  const line=new Float32Array(nx*3);
  for(let y=y0;y<y1;y++){
    line.fill(0); const s=wy.start[y]-offY;
    for(let k=0;k<wy.cnt;k++){
      const q=wy.w[y*wy.cnt+k]; if(q<1e-6&&q>-1e-6) continue;
      const b=(cl(s+k)-ry0)*nx*3; for(let i=0;i<line.length;i++) line[i]+=tmp[b+i]*q;
    }
    for(let i=0,o=(y*oW+x0)*4;i<line.length;i+=3,o+=4){ dst[o]=line[i]*255; dst[o+1]=line[i+1]*255; dst[o+2]=line[i+2]*255; dst[o+3]=255; }
  }
}
// 結果の健全性チェック: タイル中心部の平均色が入力とかけ離れていたらGPU側の計算異常とみなす
function looksBroken(inp,w,h,out){
  const m=(a,w,h)=>{ const s=[0,0,0]; let c=0; for(let y=h>>2;y<h-(h>>2);y+=3) for(let x=w>>2;x<w-(w>>2);x+=3){ const o=(y*w+x)*3; s[0]+=a[o]; s[1]+=a[o+1]; s[2]+=a[o+2]; c++; } return s.map(v=>v/c); };
  const a=m(inp,w,h), b=m(out,w*UP,h*UP);
  return b.some((v,i)=>!isFinite(v)||Math.abs(v-a[i])>.15);
}

/* ---------- 推論 ---------- */
const raw={};
async function loadWeights(key,base){
  if(raw[key]) return raw[key];
  const m=MODELS[key], r=await fetch(base+m.file);
  if(!r.ok) throw new Error('AIモデルを取得できません（'+r.status+'）');
  const w=decodeF16(await r.arrayBuffer());
  if(w.length!==weightCount(m.convs)) throw new Error('AIモデルのファイルが壊れています');
  return raw[key]=w;
}
async function getWeights(kind,mix,base){
  if(kind==='anime') return {w:await loadWeights('anime',base),convs:MODELS.anime.convs};
  if(mix<=0) return {w:await loadWeights('wdn',base),convs:32};
  if(mix>=1) return {w:await loadWeights('general',base),convs:32};
  const [a,b]=await Promise.all([loadWeights('wdn',base),loadWeights('general',base)]), w=new Float32Array(a.length);
  for(let i=0;i<w.length;i++) w[i]=a[i]*(1-mix)+b[i]*mix;
  return {w,convs:32};
}
function buildNet(tf,{w,convs}){
  let p=0; const take=s=>{ const n=s.reduce((a,b)=>a*b,1), t=tf.tensor(w.subarray(p,p+n),s,'float32'); p+=n; return t; };
  const layers=[];
  for(let i=0;i<convs+2;i++){
    const last=i===convs+1, inC=i?64:3, outC=last?48:64;
    layers.push({f:take([3,3,inC,outC]),b:take([outC]),a:last?null:take([1,1,outC])});
  }
  return {
    run(x,bp){ return tf.tidy(()=>{
      let h=x;
      for(const l of layers) h=tf.fused.conv2d({x:h,filter:l.f,strides:1,pad:'same',bias:l.b,
        activation:l.a?'prelu':'linear',preluActivationWeights:l.a||undefined});
      let y=tf.depthToSpace(h.add(x.tile([1,1,1,16])),UP);
      if(bp>0){ const e=x.sub(tf.avgPool(y,UP,UP,'valid')); y=y.add(tf.image.resizeBilinear(e,[y.shape[1],y.shape[2]],false,true).mul(bp)); }
      return y.clipByValue(0,1);
    }); },
    dispose(){ layers.forEach(l=>{ l.f.dispose(); l.b.dispose(); l.a&&l.a.dispose(); }); }
  };
}
/* upscale({src,W,H,oW,oH,kind,level,core,base,signal,onTile}) → Uint8ClampedArray(RGBA, 不透明)
   src は RGBA。onTile(完了px, 全px, 経過ms, 番号, 枚数) はタイルごとに呼ぶ。signal.aborted で中断。 */
async function upscale(o){
  const tf=root.tf, {src,W,H,oW,oH}=o, lv=LEVELS[o.level]||LEVELS[0];
  const net=buildNet(tf,await getWeights(o.kind,lv.mix,o.base||''));
  const pad=MODELS[o.kind==='anime'?'anime':'general'].pad;
  let cur=null, next=null;
  try{
    const {tiles,cw,ch}=planTiles(W,H,o.core), tw=cw+pad*2, th=ch+pad*2, n=tiles.length;
    const dst=new Uint8ClampedArray(oW*oH*4), wx=axisWeights(W*UP,oW), wy=axisWeights(H*UP,oH), t0=performance.now();
    const launch=t=>{
      const inp=cutTile(src,W,H,t.x,t.y,tw,th,pad), x=tf.tensor4d(inp,[1,th,tw,3]);
      let y; try{ y=net.run(x,lv.bp); }finally{ x.dispose(); }
      return {t,inp,data:y.data().finally(()=>y.dispose())};
    };
    let done=0; next=launch(tiles[0]);
    for(let i=0;i<n;i++){
      if(o.signal&&o.signal.aborted) throw new DOMException('中止しました','AbortError');
      // 次のタイルを先にGPUへ渡しておき、貼り合わせ(CPU)の間もGPUを休ませない
      cur=next; next=null; if(i>0&&i+1<n) next=launch(tiles[i+1]);
      const out=await cur.data, t=cur.t;
      if(looksBroken(cur.inp,tw,th,out)) throw new Error('GPUの計算結果が正しくありません');
      pasteTile(out,tw*UP,th*UP,pad,t,wx,wy,dst,oW,oH);
      done+=t.w*t.h;
      o.onTile&&o.onTile(done,W*H,performance.now()-t0,i,n);
      if(i===0&&n>1) next=launch(tiles[1]);   // 1枚目は準備時間の計測と動作確認のため単独で流す
    }
    return dst;
  } finally{
    await Promise.allSettled([cur,next].map(j=>j&&j.data));   // 途中で止めた時も、計算中のGPUメモリを解放してから終わる
    net.dispose();
  }
}
root.AIEngine={upscale,MODELS,LEVELS,UP,_t:{decodeF16,weightCount,planTiles,mirror,cutTile,axisWeights,outRange,pasteTile,looksBroken}};
})(typeof self!=='undefined'?self:globalThis);
