# ビルド記録（フェーズ1）

## バンドル（確定）

- Rolldown 1.4.0 でビルド成功、型検査（tsc）通過
- Node スモークテスト通過（段階起動が完了し messagefix が起動）
- `bundle/dist/nyosucord.js`: 6,774 B / md5 4e08af0ea91d0b2a20896668d1aa2b59
- `bundle/dist/nyosucord.hbc`: 20,629 B / md5 f046a7523d96bf21f1e83bd36a1434a6（hermesc 250829098.0.19、警告1件のみ）

## Manager

- Gradleデーモン使用不可のため手動経路でビルド成功（kotlinc埋め込みjar → aapt2 link → d8 → zipalign → apksigner、全て前景プロセス）
- 作業フォルダ: `manager/manual-build/`（debug.keystore含む）
- `manager/app/build/outputs/apk/debug/app-debug.apk`: 692,651 B / md5 0289966fc7361477e9ee5239585de045
- package `app.nyosucord.manager` / versionCode 1 / versionName 0.1.0 / minSdk 26 / targetSdk 34（aapt2 dump badging 実測）
- apksigner verify 通過（デバッグ署名）
- 注意: manifestのpackage属性はGradleが注入する前提の雛形のため、手動経路ではビルド用コピーに属性を付与（元のソースは未変更）

## 全体監査・バグ修正（2026-12-09）

- バンドル: 証明できたバグ10件を修正（fetch init欠落 / startOne競合と部分起動のパッチ漏れ / 却下プラグインへの依存すり抜け / modulesの例外フィルタでwaiter喪失 / validateTheme例外 / テーマ再追加時のUI不一致 / semver caret 0.x / parseSemver非文字列例外 / preinit例外の未処理reject）。型検査通過・スモーク通過・再ビルド済み
  - `bundle/dist/nyosucord.js`: 7,674 B / md5 51970e111b328ca273c0ac7861f052c9（修正前 6,774 B / 4e08af0e）
  - `bundle/dist/nyosucord.hbc`: 22,487 B / md5 0bba10d413e56357c47894c857c46193（修正前 20,629 B / f046a752）
- Manager: 修正5件（manifest package属性をソース側に追加 / ArscAlignをセントラルディレクトリ方式に書換え＋fail-closed化 / SessionInstaller失敗時abandon / Signer.certificate例外捕捉）。詳細と仮説は `AUDIT_MANAGER.md`
  - 手動経路で再ビルド成功・apksigner verify通過・badging確認（package / vc1 / vn0.1.0 / min26 / target34）
  - `manager/app/build/outputs/apk/debug/app-debug.apk`: 692,631 B / md5 f7a373b245116c9d89b19c7eb2463f9e（修正前 692,651 B / 0289966f）
