# ⚡ AI Image Enhancer

Real-ESRGAN（TensorFlow.js / WebGPU・WebGL）によるブラウザ完結型の超解像・高画質化アプリ。

## ✨ 機能

- 🔬 AIによるぼかし除去 & 超解像（×2 / ×3 / ×4）。写真用・イラスト用のモデルを選択可
- 🎨 Canvasモード: 複数コアで並列処理する Lanczos-3 + 輪郭保護シャープ + 輪郭を残すノイズ除去
- 🖥️ ブラウザ完結（画像はサーバーに送信されません・外部CDNにも接続しません）
- 📴 AIモードも2回目以降はオフラインで動作
- 📊 Before / After スライダー比較（全体・等倍・2倍表示）
- 🌈 iPhoneの広色域（Display P3）写真は色域を保ったまま出力、透過PNGも透過のまま出力
- 📲 アプリの入れ直し（引き継ぎ）: 設定と学習データを端末内のクリップボードだけで新しいアプリへ運ぶ
- ⏹ 残り時間の表示と途中での中止
- 📱 スマホ・PCどちらも対応 / 📋 スクショを Ctrl/⌘+V で貼り付け / 💾 保存名は「元のファイル名_x倍率」

## 🚀 公開

GitHub Pages（`main` ブランチをそのまま配信）。`main` に push すると数分で反映されます。
※ `deploy.yml` はルートにあるため現在は使われていません（Actions 方式に切り替える時だけ `.github/workflows/` へ移動）。

## 📁 ファイル構成

```
/
├── index.html              # メインアプリ（AI Image Enhancer）
├── ai-engine.js            # AI超解像エンジン（タイル分割・推論・貼り合わせ）
├── move.js                 # 引き継ぎコード（ホーム画面アプリの入れ直し用）
├── enh-*.png               # アプリアイコン（design/icon.html から書き出し）
├── design/icon.html        # アイコンの元データ（1024×1024）
├── models/                 # AIモデル（半精度・計約6MB、必要な分だけ取得）
├── vendor/                 # TensorFlow.js 4.22.0 本体と WebGPU 拡張（同梱）
├── aie_index.html          # 実験版（padding 8 / シャープ半径を倍率比例）※実測で不採用・本体未反映
├── sw.js                   # Service Worker（オフライン対応）
├── manifest.webmanifest    # PWA 設定
├── reina/                  # 麗奈アプリのトップ・プライバシーポリシー・利用規約
└── tests/
    ├── core.test.mjs       # 画像処理コアの単体テスト
    └── e2e.mjs             # 画面の動作確認（Playwright）
```

## 🧪 テスト

```
node --test tests/core.test.mjs   # 依存なし
node tests/e2e.mjs [スクショ保存先]  # Playwright が必要
node tests/e2e.mjs --only=ai      # mobile / desktop / ai / move を別々に実行（同時に走らせると速い）
```

## 🛠️ 使用技術

| 要素 | バージョン | 用途 | ライセンス |
|---|---|---|---|
| TensorFlow.js（+ WebGPU backend） | 4.22.0 | AI推論 | Apache-2.0 |
| Real-ESRGAN `realesr-general-x4v3` / `-wdn-x4v3` | v0.2.5.0 | 写真・全般の超解像 | BSD-3-Clause |
| Real-ESRGAN `realesr-animevideov3` | v0.2.5.0 | イラスト・アニメの超解像 | BSD-3-Clause |

モデルは配布元の `.pth` を半精度に変換しただけのもの（`models/LICENSE.txt` 参照）。

### 画質の実測（Kodak 5枚を1/4に縮小 → ×4で復元。知覚誤差は AlexNet 特徴の距離で、小さいほど良い）

| 入力 | 方式 | PSNR (dB) | 知覚誤差 |
|---|---|---|---|
| 圧縮なし | 旧 esrgan-slim | 25.72 | 2.79 |
| 圧縮なし | 現行 Real-ESRGAN | 25.54 | **2.08** |
| JPEG品質60 | 旧 esrgan-slim | 24.08 | 4.34 |
| JPEG品質60 | 現行 Real-ESRGAN | 23.93 | **3.26** |

## ⚠️ 注意事項

- AIモードの初回はライブラリとモデル（約4〜7MB）を取得します
- AIの処理時間は端末のGPU性能と元画像の画素数で決まります（倍率は影響しません）。おまかせは初回に速度を測り、90秒以内に終わる見込みならAIを使います（iPhone実機の例: 236万画素で37秒・改善前の版）
- 出力の上限: スマホ等は1辺4096px・約1670万画素、メモリ8GB以上と判定できたPCは1辺8192px・約6700万画素
- AIは失われた細部を推測して描くため、顔や小さな文字は実物と異なることがあります

## 📄 License

MIT
