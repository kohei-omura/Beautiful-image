# ⚡ AI Image Enhancer

ESRGAN（TensorFlow.js + UpscalerJS）によるブラウザ完結型の超解像・高画質化アプリ。

## ✨ 機能

- 🔬 AIによるぼかし除去 & 超解像（×2 / ×3 / ×4）
- 🖥️ ブラウザ完結（画像はサーバーに送信されません）
- 📊 Before / After スライダー比較
- ⬇️ PNG形式でダウンロード
- 📱 スマホ・PCどちらも対応
- 📋 スクショを Ctrl/⌘+V で貼り付けて読み込み
- 💾 保存名は「元のファイル名_x倍率」

## 🚀 公開

GitHub Pages（`main` ブランチをそのまま配信）。`main` に push すると数分で反映されます。
※ `deploy.yml` はルートにあるため現在は使われていません（Actions 方式に切り替える時だけ `.github/workflows/` へ移動）。

## 📁 ファイル構成

```
/
├── index.html              # メインアプリ（AI Image Enhancer）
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
```

## 🛠️ 使用技術

| ライブラリ | バージョン | 用途 |
|---|---|---|
| TensorFlow.js | 4.17.0 | AI推論エンジン |
| UpscalerJS | 1.0.0 | ESRGAN超解像 |
| @upscalerjs/esrgan-slim | 1.0.0 | 超解像モデル（×2/×3/×4） |

## ⚠️ 注意事項

- 初回実行時はモデルのダウンロードに数十秒かかります
- 大きな画像は処理に時間がかかります（推奨: 500px以下）
- スマホではメモリ不足になる場合があります

## 📄 License

MIT
