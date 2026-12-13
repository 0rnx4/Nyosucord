<p align="center">
  <img width="128px" src="assets/icon.svg">
</p>

# Nyosucord

Android向けのDiscord改造クライアント。完全非root、Managerが公式Discordにパッチを当ててバンドルを読み込ませる。

このリポジトリにあるのはバンドル（`bundle/`）、プラグイン索引（`plugins/index.json`）、アセットだけ。Manager APKとパッチエンジン（LSPatch）はこのリポジトリには含まれていない。

## 💪 Features

- **📵 完全非root**: rootもXposedも使わない。パッチ方式だけで動く
- **🔌 Plugins**: プラグインで機能を追加（依存・版宣言つきの基盤）。配布プラグインはまだ0件（`plugins/index.json` は空）
- **🎨 Themes**: テーマで見た目を変える
- **🔄 全バージョン対応設計**: バージョン上限で弾かず、実行時検出とフォールバックで版の変化に追随する

Experiments（Discordの実験機能）は未実装。

## ⬇️ Download

Manager APKの配布は準備中。

## 📚 Everything else

### 📌 状態

- パッチエンジン（LSPatch v1.2）はManager側に同梱済み。ダミーAPKでのパッチ生成と署名検証まで確認済み
- Managerは実機での起動を確認済み
- 実物のDiscord APKでのパッチ検証は未実施。モジュール形状やHermes版の実機確認も未実施

### 🔐 リモートプラグインの信頼モデル

`plugins/index.json` に載ったプラグインは、HTTPSで取得したコードをそのまま実行する。索引の各項目に `sha256`（プラグインソースのSHA-256、hex）を書くと、実行前に照合して不一致なら拒否する。書かない項目は無検証で実行される。索引自体が侵害されると任意コード実行になるため、索引への書き込み権限は信頼できる相手だけにすること。

### 🛠 開発

```sh
cd bundle
bun install --frozen-lockfile
bun run build      # dist/nyosucord.js を再生成
bun run test       # build + 型検査 + 回帰テスト + smoke + Hermesコンパイル確認
```

`bundle/bisect-src/` は切り分け用ステージ（bv1: bridgeのみ、bv2: bridge無効で全体、bv3: 全体）。中身は現行コードと同期済みで、`bun run check:bisect` で型検査・ビルド・実行確認ができる。
