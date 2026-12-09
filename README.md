<p align="center">
  <img width="128px" src="assets/icon.svg">
</p>

# Nyosucord

Android向けのDiscord改造クライアント。完全非root、Managerが公式Discordにパッチを当ててバンドルを読み込ませる。

## 💪 Features

- **📵 完全非root**: rootもXposedも使わない。パッチ方式だけで動く
- **🔌 Plugins**: プラグインで機能を追加（依存・版宣言つきの基盤）
- **🎨 Themes**: テーマで見た目を変える
- **🧪 Experiments**: Discordの実験機能を試せる
- **🔄 全バージョン対応設計**: バージョン上限で弾かず、実行時検出とフォールバックで版の変化に追随する

## ⬇️ Download

Manager APKの配布は準備中。

## 📚 Everything else

### 🛠️ Building

バンドル:

```
cd bundle
bun install
bun run build
```

Manager:

```
cd manager
gradle assembleDebug
```

### 📌 状態

- パッチエンジン（LSPatch v1.2）は同梱済み。ダミーAPKでのパッチ生成と署名検証まで確認済み
- Managerは実機での起動を確認済み
- 実物のDiscord APKでのパッチ検証は未実施
