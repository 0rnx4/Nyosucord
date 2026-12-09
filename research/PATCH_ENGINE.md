# パッチエンジン選定

Nyosucord の前提: 非root、Xposedモジュール形式のローダーを対象APKに埋め込む方式（COMPARISON.md §3）。

## 比較

| | LSPatch（公式） | LSPatch（JingMatrix版） | NPatch | Reseam |
|---|---|---|---|---|
| 保守状態 | **停止**。リポは archived、最終リリース v0.6（コアは LSPosed 1.9.2） | **現役**。archived ではなく、v1.2 安定版＋canary を継続配布 | **現役**。2025-08 開始、リリース15件 | **現役・活発**。エンジン v1.4.1（2026-12-06）、v1.0.0 は 2026-11-19 |
| ライセンス | GPL-3.0 | GPL-3.0 | GPL-3.0 | **AGPL-3.0-or-later＋Section 7 追加条項**（patches も AGPL） |
| 方式・互換性 | dex/so を APK に挿入し Xposed API を実行。Android 9+ | 公式と同系譜・同方式。コアは現行の Vector。libxposed（新）／従来モジュール両対応。Android 9+ | LSPatch の再実装で同系譜。Vector core-837、API 102。Local／Integrated モード。Android 9〜17 | **方式が別物**。Xposed 埋め込みではなく、Kotlin パッチで DEX/Hermes を静的に書き換える ReVanced 型。ローダー方式とは互換でない |
| 入手形態 | manager.apk / jar | manager.apk / jar | manager.apk / jar | Manager / CLI / ブラウザ。エンジン自作には Rust＋JDK17＋BoltFFI CLI が必要 |
| Discord 実績 | KettuManager が lspatch.aar を同梱し Discord にモジュールを埋め込む（COMPARISON.md L70） | Valenced の patches が v1.2 を SHA-256 固定で取得し Discord に適用（COMPARISON.md L83） | 公式リポ・ドキュメントに Discord 固有の実績なし（未確認ではなく「記載なし」） | **最強**。公式パッチ束に apps/discord があり、Hermes バンドル書換（v98対応）と Discord 356.x 以降の Phoenix 向けランタイムまである |

根拠:
- 公式 LSPatch: https://github.com/LSPosed/LSPatch （archived、GPL-3.0、Min Android 9、最終 v0.6 の変更はコア 1.9.2 化と Android 14 修正）
- JingMatrix版: https://github.com/JingMatrix/LSPatch （Releases に v1.1 / v1.2、Vector コア、Android 9+、Shizuku は任意）
- NPatch: https://github.com/7723mod/NPatch （GPL-3.0、Android 9〜17、Vector core、Local/Integrated、manager/jar）
- Reseam: https://git.reseam.app/reseam/reseam （License: AGPL-3.0-or-later + NOTICE）、https://git.reseam.app/reseam/patches （apps/discord を含む公式束）、https://git.reseam.app/reseam/phoenix （Discord 356.x の Phoenix ランタイム）

## 推奨

- **本線: JingMatrix版 LSPatch v1.2**（SHA-256 固定で取得）。理由: Nyosucord のローダー埋め込み方式とそのまま互換、Kettu／Valenced 両系統で Discord 適用実績があり、コア（Vector）が現行。公式 LSPatch は保守停止のため本線にしない（比較の基準としてのみ残す）。
- **差し替え候補1: NPatch**。同系譜で移行コストが低く Android 17 まで対応するが、Discord 実績の記載がない。採用は Discord 実機パッチ検証を通ってから。
- **評価枠: Reseam**。Discord 実績は3候補で最強だが、静的パッチ方式で現在のアーキテクチャと互換でなく、AGPL＋追加条項も重い。本線の差し替え先ではなく、別系統として検証する。

未確認: NPatch / Reseam での Discord 実機動作（本調査は読み取りのみ）。
