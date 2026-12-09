# Nyosucord

非root専用の Discord 改造クライアント。Manager が公式 Discord の APK にパッチを当て、バンドルを読み込ませる。

## 構成

- `bundle/` — TypeScript バンドル。段階起動（preinit / init / start）、プラグイン基盤（spec 3 互換 + spec 4 の依存・版宣言）、テーマ基盤。ビルドは Rolldown。
- `manager/` — Kotlin 製 Manager。分割APK収集 → presign（署名と arsc 整列の検証）→ パッチ → 検証 → セッション導入。パッチエンジンは差し替え可能な境界の内側にある。

## ビルド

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

## 状態

フェーズ1の雛形。パッチエンジン本体の同梱と実機検証は未実施。
