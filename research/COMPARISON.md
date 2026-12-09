# Nyosucord 差分調査と比較・設計案

状態: 調査フェーズ。実装・ビルドは未着手（フェーズゲート: 本書の調査完了まで実装に進まない）。
方法: 全リポを clone し、コードは一切実行せずテキスト閲覧のみで確認した。根拠はファイルパスで示す。読んでいない箇所・読んでも断定できない箇所は「未確認」と明記する。
対象外: Kurudo（ユーザー指示で除外）。root / Xposed 経路（ユーザーの最終決定で完全に対象外。Nyosucord は非root専用）。

## 1. 系統

| 世代 | プロジェクト | 関係 | 状態（根拠） |
|---|---|---|---|
| 原点 | Bunny (pyoncord/Bunny) | Vendetta 系譜を引き継ぎモバイル改造の型を確立 | archived・開発終了（bunny/README.md 冒頭） |
| 子 | Revenge (revenge-mod/Revenge) | Bunny の継続（revenge/README.md: "continuation of Bunny"） | 活動中（未確認: 最終コミット日は未取得） |
| 子 | Kettu (cocobo1/Kettu, GitHubミラー C0C0B01/Kettu) | Bunny の継続（kettu-gh/README.md） | 活動中（同上） |
| 別系統の再設計 | Valenced (Valenced/valenced) | Revenge Next の後継と外部一覧で言われるが、本リポ内での明記は未確認 | モノレポで再設計 |

Bunny で確立され子世代に残った方式（実コードで確認）:

- バンドル構造: `src/entry.ts` / `src/index.ts` / `src/core` / `src/lib` / `src/metro` / `shims/` の構成が Bunny・Revenge・Kettu でほぼ同一（各リポのルートと src/core の一覧）。
- コアプラグインは badges と quickinstall の2つのみ（bunny/src/core/plugins/、revenge/src/core/plugins/index.ts、kettu-gh/src/core/plugins/index.ts）。
- プラグイン規格: manifest spec 3、`window.bunny` グローバル、Vendetta 互換層 `src/core/vendetta/`（3リポとも存在）。
- ビルド: `node scripts/build.mjs`（esbuild 系）＋ serve で端末へカスタムURL配信（bunny/docs 相当は bunny/README.md の Building、revenge/docs/2_building.md）。

子世代が変えたもの:

- Revenge: パッケージ名を `@revenge-mod/revenge` 化、依存更新（react-native 0.81.4 の型、hermes-compiler、@revenge-mod/devtools-* を追加。revenge/package.json）。Bunny は pnpm、Revenge/Kettu は bun 前提（各 README / package.json の scripts）。
- Kettu: 依存を削った（@shopify/react-native-skia と devtools 系が消え、react-devtools を追加。kettu-gh/package.json）。コアプラグインに notrack と messagefix を追加し、kettuenhancements は空の雛形だけ追加（後述）。
- Valenced: 系統を捨てて全面再設計。後述。

子世代が捨てたもの:

- Bunny の pnpm 前提（Revenge/Kettu は bun）。
- BunnyManager の素朴な構成。KettuManager は同じ祖先（namespace `dev.beefers.vendetta.manager` が残存）だがステップ実行基盤を拡張した。

## 2. プロジェクト別

### 2.1 Bunny（原点）

- 構成: バンドル単体リポ（TS）。ローダーは別リポ（BunnyXposed / BunnyManager / BunnyTweak、bunny/README.md）。
- 言語・ビルド: TypeScript、pnpm、`node scripts/build.mjs`（bunny/package.json）。
- プラグイン/テーマ/フォント: `src/lib/addons/` 配下に plugins / themes / fonts の原型（revenge/src/lib/addons/ と同構成。Bunny 側の addons 内部ファイルは未確認）。
- Manager: BunnyManager は Kotlin、JDK 17 + Android SDK、gradlew assembleDebug（bunny-manager/README.md）。OSL-3.0。内部のパッチ実装ファイルは未確認（本調査では README と構成まで）。
- ライセンス: バンドル BSD-3-Clause（bunny/package.json、LICENSE は未読のため条文は未確認）、Manager OSL-3.0。
- 強み: 全系統の互換基準（spec 3、Vendetta 互換層）。既存プラグイン資産がそのまま動く前提はここで決まった。
- 弱点: archived で更新なし。依存が古い（@swc/core 1.7 系、TS 5.5、react-native 型 0.72。bunny/package.json）。Discord の更新に追随できない。

### 2.2 Revenge

- 構成: バンドル単体リポ（本調査の clone は旧 revenge-bundle 相当の構成で、ルートに Revenge 名義）。ローダーは別リポ RevengeXposed / Revenge Manager（revenge/README.md の Download 節）。
- 言語・ビルド: TypeScript、bun、`node scripts/build.mjs`、esbuild + hermes-compiler（revenge/package.json）。
- プラグインAPI: manifest spec 3。`BunnyPluginManifest`（type: "plugin", spec: 3, main）、`PluginInstance` は start/stop/SettingsComponent、`createStorage` と logger を提供（revenge/src/lib/addons/plugins/types.ts）。プラグインはリポジトリ単位で管理する PluginRepo 形式（同ファイル）。
- テーマ/フォント: themes は colors のパーサ・パッチ・updater を持ち（revenge/src/lib/addons/themes/）、fonts は単一 index.ts（revenge/src/lib/addons/fonts/index.ts、中身は未確認）。
- 実験機能: README は Experiments を機能として明記（revenge/README.md）。解放の実装ファイルは未確認（settings/pages/Developer は AssetBrowser 等で、実験解放そのものではない）。
- ローダー連携: `src/lib/api/native/loader.ts` が Pyon loader と Vendetta loader の両方の identity を吸収し、loaderConfig / テーマ / syscolors / devtools の有無を機能判定する。互換性の要。
- Manager: 本調査では revenge-manager 本体は未clone（README のリンクのみ確認）。パッチ方式・署名の扱いは未確認。
- ライセンス: BSD-3-Clause（revenge/LICENSE、Team Vendetta / pylixonly / Team Revenge の著作権表示あり）。移植は表示保持で可。
- 強み: 互換層の厚さ（loader.ts の多ローダー吸収）、devtools 連携（@revenge-mod/devtools-client/shared）。
- 弱点: 依存が重い（@shopify/react-native-skia、@tanstack/react-query 等。revenge/package.json）。コアプラグインは Bunny から増えていない（quickinstall と badges のみ、revenge/src/core/plugins/index.ts）。

### 2.3 Kettu

- 構成: バンドル（Codeberg が本家、GitHub はミラー）＋ KettuManager ＋ KettuXposed / KettuTweak（kettu-gh/README.md）。本設計では Manager 経路のみ対象。
- 言語・ビルド: バンドルは Revenge と同系（bun、scripts/build.mjs）。Manager は Kotlin + Compose、compileSdk 36 / minSdk 28 / targetSdk 36、Java 21 設定（kettu-manager/app/build.gradle.kts。README の前提は JDK 17 と食い違う。どちらが正かは未確認）。
- コアプラグインの追加分（実コード確認）:
  - NoTrack（kettu-gh/src/core/plugins/notrack/index.ts）: XHR の science/track・Sentry ingest 等を正規表現で遮断、AnalyticsUtils 等を noop 化、Sentry client を無効化。cleanup を集めて stop で全復元する構造。
  - MessageFix（kettu-gh/src/core/plugins/messagefix/index.ts）: sendMessage に nonce が無ければ snowflake 形式で補う。ただし直接代入で patcher を使わず、stop で復元する簡易実装。
  - Kettu Enhancements（kettu-gh/src/core/plugins/kettuenhancements/index.tsx）: manifest のみで start() は空。未実装。
- Manager のパッチ方式（実コード確認）:
  - 分割APK（base / libs / lang / resources）を個別ダウンロードするステップ群（kettu-manager/app/src/main/java/dev/beefers/vendetta/manager/installer/step/download/）。
  - PresignApksStep: LSPatch が未署名APKを嫌うため先に Signer で署名し、API 30 以上では resources.arsc を 4096 バイト整列に書き換える（同 step/patching/PresignApksStep.kt）。
  - AddVendettaStep: LSPatch（app/libs/lspatch.aar を同梱）で Xposed モジュールを Discord に埋め込む（同 step/patching/AddVendettaStep.kt、kettu-manager/app/build.gradle.kts の `files("libs/lspatch.aar")`）。
  - 導入は SessionInstaller と ShizukuInstaller の2経路（installer/session/、installer/shizuku/）。
  - Discord バージョン管理: DiscordVersion が Stable 349009 / Beta 349107 / Alpha 349201 を上限とし `isSupported()` で判定（utils/VersionUtils.kt）。上限を超える新版には未対応として弾く設計。
  - インストール先パッケージ名は `cocobo1.pupu.app` 既定（domain/manager/InstallManager.kt）。
- ライセンス: バンドル BSD-3-Clause（kettu-gh/package.json）。Manager OSL-3.0（kettu-manager/README.md）。
- 強み: 3世代の中で唯一「実利用の細部」（nonce、telemetry遮断、分割APK、署名順序、arsc整列）まで手を入れた実コードがある。
- 弱点: 実装の粗さが混在（MessageFix の直接代入、Enhancements の空実装、namespace に vendetta の残存、README と実ビルドの JDK 版数不一致）。

### 2.4 Valenced

- 構成: モノレポ4モジュール（valenced/README.md の Codebase 節）。
  - bundle: Hermes バイトコードとして公式 Discord 内で動く TS。ローダーに同梱される。
  - core: Kotlin Multiplatform の共有コード。プラグインシステムを含む（core/src/commonMain/kotlin/app/valenced/ に plugins/ 一式）。
  - android: Xposed モジュール形式のローダー＋ネイティブプラグインAPI（android/api/）。ただし非root経路は android/patches の Reseam パッチを Manager が適用してこのモジュールを読み込ませる方式（README）。パッチ実体は LSPatch v1.2（JingMatrix 版）を SHA-256 固定で取得する VerifiedDownload（android/patches/apps/discord/patch/build.gradle.kts）。つまり中核は今も LSPatch 系。
  - ios: 対象外（本設計は Android・非root専用）。
- 言語・ビルド: bundle は Deno + Rolldown 1.2.11 + hermes-compiler、React 19.2.3 / react-native 0.86.0 の型、TS 7（bundle/package.json）。Gradle が :bundle を組み込み、成果物 valenced.bundle と manifest.json をローダーAPKの assets に入れる（android/build.gradle.kts の BundleAssets）。
- プラグイン機構（3リポ中最も本格的）:
  - ネイティブ側プラグインシステムが core にあり、外部プラグインは manifest.json で依存（API バージョンと Discord バージョンへの依存宣言が必須、未宣言はロード不可）を宣言する（core/src/commonMain/kotlin/app/valenced/plugins/PluginManifest.kt の API_DEPENDENCY_ID / DISCORD_DEPENDENCY_ID）。
  - バンドル側は段階起動: preinit / init / start の3段（bundle/src/plugins/ の preinit.ts / init.ts / start.ts、manifests.ts が import.meta.glob で自動登録）。
  - 同梱プラグイン: preinit に api / api.themes / api.hidden / logging / no-track / recovery、start に settings / settings.plugins / settings.themes / staff-settings / user-badges。
  - NoTrack は Kettu 版より精密: 対象エンドポイントを `/science` 等の集合で定義し、Sentry carrier を Proxy で偽装し、段階ごとに patch を cleanup 登録する（bundle/src/plugins/preinit/no-track/index.ts）。
  - 実験機能: staff-settings が UserStoreUtils.isStaffEnv を「現在のユーザーのときだけ true」に patch し DeveloperExperimentStore を再初期化して実験を解放する（bundle/src/plugins/start/staff-settings/index.ts）。3リポで唯一、解放の実コードを確認できた。
  - テーマ: api.themes は manifest のみで index.ts は空登録（bundle/src/plugins/preinit/api.themes/index.ts）。バンドル側のテーマ実体は未確認（ネイティブ側にある可能性。未確認）。
  - 落とし穴の記録が bundle/AGENTS.md に詳しい（Metro の factory 失敗がモジュールを恒久的に毒する、preinit で exports を強制初期化しない、等）。設計知見として価値が高い。
- 署名: ローダーAPKの release 署名は CI の環境変数 keystore で行い、無ければ未署名（android/build.gradle.kts）。
- ライセンス: 本体 GPL-3.0、android/patches は AGPL-3.0（valenced/README.md、LICENSE）。移植すると Nyosucord 全体に GPL 系義務が及ぶ。設計の参考には使えるが、コード移植はライセンス判断が前提。
- 強み: 依存解決つきプラグイン基盤、段階起動、KMP による基盤共有、最新のビルド基盤（Rolldown / RN 0.86 / TS 7）。
- 弱点: 複雑さが最大（モノレポ＋KMP＋Deno＋Gradle の多段構成）。テーマ実体がバンドルで確認できない。GPL/AGPL の制約。Valenced Manager 本体は本リポに含まれず未確認（配布は valenced.app 経由、README）。

## 3. 非root経路の比較（Nyosucord の前提）

Nyosucord は非root専用。root / Xposed 単体経路は設計に入れない。Xposed モジュール形式のローダーを LSPatch 系で対象APKに埋め込む方式は「非rootパッチ方式」として扱う（3リポの Manager が実際にやっていること）。

| 項目 | BunnyManager | Revenge Manager | KettuManager | Valenced |
|---|---|---|---|---|
| Manager の有無 | あり（アーカイブ済み） | あり（README リンクのみ、本体未確認） | あり（実コード確認） | Manager は別配布（本体未確認）。リポ内は patches 定義 |
| パッチ方式 | 未確認（内部未読） | 未確認 | LSPatch 同梱 aar でモジュール埋め込み（AddVendettaStep.kt） | Reseam パッチ束。実体は LSPatch v1.2 を SHA-256 固定取得（patch/build.gradle.kts） |
| 署名の扱い | 未確認 | 未確認 | パッチ前に自前 Signer で presign、arsc 4096 整列（PresignApksStep.kt） | ローダー側は CI keystore 署名（android/build.gradle.kts）。対象APKの再署名詳細は未確認 |
| 分割APK | 未確認 | 未確認 | base/libs/lang/resources を個別処理 | 未確認 |
| 対応 Discord 版の管理 | 未確認 | 未確認 | チャンネル別上限で isSupported 判定（VersionUtils.kt） | プラグインが Discord バージョン依存を宣言（PluginManifest.kt）。Manager 側の版管理は未確認 |
| 導入経路 | 未確認 | 未確認 | SessionInstaller / Shizuku の2経路 | 未確認 |

非root特有の制限（一般論と実報告の切り分け）:

- 再署名により署名が公式と変わる。署名一致を前提とする機能が壊れ得る。NPatch の解説でも「署名が変わると起動を拒むアプリがある」とされる（外部出典: flashouselab の LSPosed 系譜記事）。Discord 固有で何が壊れるかは3リポのコードからは未確認。
- KettuTweak（iOS）で報告された「アイコン変更不可・共有不可・パスキー不可・バックグラウンド通知が壊れる」は iOS サイドロード固有の報告であり、Android の LSPatch 系にそのまま当てはまるかは未確認。Nyosucord では実機検証項目として扱う。
- 公式 Discord が更新されるたびに再パッチが必要（全方式共通。Manager の自動化の有無が手間の差になる。KettuManager には updatechecker/ があることを構成で確認、中身は未確認）。

「快適」の評価軸（Nyosucord で測る）:

- 起動オーバーヘッド: パッチ済みAPKのコールドスタート時間を公式APKと比較し、増加率で測る。3リポの実測値はなし（未確認）。目標は設計案に置く。
- 安定性: バンドル読込失敗時に素の Discord として起動できるか（Revenge 系には safeMode の仕組みが src/core/debug/safeMode.ts にあることを構成で確認、中身は未確認）。
- 再パッチ手間: 公式更新から再パッチ完了までの操作数と時間。

## 4. 層ごとの先端技術比較

各層について、3リポ（＋Bunny）の現行方式と、実在を確認した代替候補を比べる。出典のない候補は挙げない。

### 4.1 Manager のパッチ方式

| 候補 | 実在根拠 | 長所 | 短所 | 判定 |
|---|---|---|---|---|
| LSPatch 同梱（Kettu方式） | kettu-manager/app/build.gradle.kts、AddVendettaStep.kt | 実績最大。分割APK・presign まで含む実装例がある | 本家 LSPatch は archived で更新停止（外部出典: techverge / flashouselab の系譜記事） | 土台として採用。ただし保守停止リスクを抱える |
| LSPatch v1.2 JingMatrix 版（Valenced の patches が取得） | valenced/android/patches/apps/discord/patch/build.gradle.kts（URL と sha256 を実コードで確認） | SHA-256 固定で取得する供給網の型が良い | 単体プロジェクトとしての継続性は未確認 | 取得物の固定・検証の型は採用 |
| Reseam | Valenced が採用（valenced/README.md）。実体は Rust 製の高性能APKパッチエンジンで DEX 解析・変更・署名をネイティブ実行（外部出典: git.reseam.app の reseam/reseam） | 高速。 typed DSL で smali 文字列に依存しない | 生態系が新しい。パッチ束の形式が独自 | 第2候補として評価継続。いきなり本線にしない |
| NPatch | LSPatch の後継として活動中、rootless で Xposed モジュールをAPKに埋め込む（外部出典: 7723mod/NPatch の解説、DeepWiki）。Vector コア使用 | LSPatch の保守停止を回避できる可能性 | GPL-3.0。署名変更への耐性は対象アプリ依存。Discord での動作は未確認 | 監視対象。検証なしに本線にしない |
| Morphe / ReVanced 系パッチャ | 外部出典: Universal Patch Manager の解説（ReVanced / Morphe / Reseam の束を扱う） | パッチ生態系が大きい | Discord 改造の実績は未確認。用途が別 | 不採用（根拠不足） |

### 4.2 バンドルのロード・注入方式

| 候補 | 根拠 | 判定 |
|---|---|---|
| ローダー埋め込み＋バンドルを assets 同梱（Valenced） | android/build.gradle.kts の BundleAssets（valenced.bundle と manifest.json を assets へ） | 採用。版の対応が保証でき、ネット依存がない |
| カスタムURLから起動時に取得（Bunny 系の開発方式） | revenge/docs/2_building.md、Bunny/Kettu の README | 開発用にのみ採用。本番の標準経路にしない（キャッシュ不整合と供給網リスク） |
| 起動時リモート取得を本番標準にする | 上記の裏返し | 不採用。オフラインで壊れ、検証なし配布になる |

注入の基点は3系統とも Metro（React Native のモジュール機構）への介入で共通（各リポの src/metro/、Valenced は bundle/lib/modules/）。Nyosucord もこの前提を踏襲する。新規の注入方式の実在候補は確認できなかった（未確認）ため、発明はしない。

### 4.3 ビルド基盤

| 候補 | 根拠 | 判定 |
|---|---|---|
| esbuild（Bunny/Revenge/Kettu） | 各 package.json、scripts/build.mjs | 実績はあるが旧い |
| Rolldown（Valenced が 1.2.11 を使用） | bundle/package.json。公式: Rust 製で Rollup の 10〜30 倍、Rollup プラグイン互換、1.0 RC で API 安定宣言（voidzero.dev の Rolldown 1.0 RC 発表、Vite 公式の Rolldown 統合ページ） | 採用候補の本命。Valenced での使用実績がある。ただし minify 等一部機能は RC 時点で実験扱いの記述あり（reactlibs の解説）。本番採用前にベンチで裏を取る |
| Hermes バイトコード化 | Revenge は hermes-compiler 依存（package.json）、Valenced は bundle が Hermes バイトコード（README） | 採用。起動時のパース削減が狙い。効果の実測値は未確認 |

### 4.4 プラグイン・テーマ機構

| 方式 | 根拠 | 判定 |
|---|---|---|
| manifest spec 3＋グローバル経由（Bunny 系） | revenge/src/lib/addons/plugins/types.ts | 互換のため読込対応は維持 |
| ネイティブ基盤＋依存解決（Valenced core） | core/.../plugins/PluginManifest.kt、PluginDependencies.kt、PluginStates.kt | 設計の本命。依存・版・状態を型で持つ |
| 段階起動 preinit/init/start（Valenced bundle） | bundle/src/plugins/ | 採用。起動順序の事故を構造で防ぐ |
| テーマ: colors パーサ方式（Revenge） | revenge/src/lib/addons/themes/colors/ | 移植候補。実体を確認済みの唯一のテーマ実装 |
| テーマ: Valenced api.themes | manifest のみで実体未確認 | 参考にしない（未確認） |

### 4.5 自動更新

| 候補 | 根拠 | 判定 |
|---|---|---|
| Manager の updatechecker（Kettu） | kettu-manager/app/src/main/java/dev/beefers/vendetta/manager/updatechecker/ の存在のみ確認、中身未確認 | 方式は未確認。設計は自前で定義する |
| TUF（The Update Framework） | 公式仕様（theupdateframework/specification）。署名付きメタデータで rollback や鍵漏洩に耐える更新検証の枠組み。Sigstore の信頼基点も TUF で配布（docs.sigstore.dev） | 更新メタデータの設計モデルとして採用 |
| 単純な版数比較＋HTTPS 取得 | 3リポのバンドル取得が実質これ | 不採用。rollback・改竄への耐性がない |

### 4.6 署名・検証

| 候補 | 根拠 | 判定 |
|---|---|---|
| 取得物の SHA-256 固定（Valenced patches） | patch/build.gradle.kts の VerifiedDownload | 採用。最小の供給網対策 |
| APK 署名 v3 / v3.1（鍵ローテーション） | AOSP 公式: v3.1 は Android 13 以上で SDK 対象を絞った鍵回転を可能にする（source.android.com の APK signature scheme v3.1） | Manager 自身とパッチ済みAPKの署名設計に採用。回転可能性を最初から入れる |
| Sigstore / cosign の keyless 署名 | 公式 docs.sigstore.dev: Fulcio の短期証明書＋Rekor の透明性ログ | リリース成果物（Manager APK・バンドル）の署名に採用候補。端末側検証の実装コストは未確認 |
| 自前 Signer のみ（Kettu） | installer/util/Signer.kt の存在を確認、中身は未確認 | 方式の詳細は未確認。鍵管理の設計は自前で定義する |

### 4.7 基盤言語

| 候補 | 根拠 | 判定 |
|---|---|---|
| Kotlin 単体（Manager 系） | KettuManager / BunnyManager | Android 側はこれで足りる |
| Kotlin Multiplatform（Valenced core） | valenced/README.md、JetBrains 公式（kotlinlang.org: KMP は stable で本番可、Google も Android での KMP 支援を表明） | iOS を作らない Nyosucord では過剰。ただしプラグイン基盤の「型つき依存解決」の設計は借りる。KMP 自体の採用は見送り（理由: 対象が Android 単一で、共有の利益がないのに Gradle 構成が複雑化する） |

## 5. 高性能の比較（読んで分かる範囲）

実測（起動時間・メモリ）の数値は3リポとも未確認。ここでは依存と構成からの比較に限る。

| 観点 | Bunny | Revenge | Kettu | Valenced |
|---|---|---|---|---|
| 重い依存 | skia あり | skia、react-query あり | skia と devtools を削除（package.json の差分で確認） | workspace 分割で lib を分離（bundle/lib/） |
| RN の型 | 0.72.3 | 0.81.4 | 0.78.0 | 0.86.0（React 19.2.3） |
| バンドラ | esbuild | esbuild | esbuild | Rolldown |
| 起動段取り | 未確認 | safeMode あり（構成のみ） | 同左＋NoTrack が preinit 相当で走るかは未確認 | preinit/init/start の段階起動を明示 |

Nyosucord の性能目標（設計目標であり実測ではない）:

- バンドル成果物サイズ: Hermes 化後の単一ファイルで、機能同等条件で Revenge 系 esbuild 成果物以下を目標にする。具体値は初回ビルド実測後に確定（今は未確定）。
- 起動オーバーヘッド: パッチ済み vs 公式の起動時間増加率 5% 以内を目標（実機計測で検証。未達なら注入段取りを見直す）。
- 常駐コスト: preinit で走る処理は telemetry 遮断と回復基盤のみに限定し、それ以外は start 段へ送る（Valenced の段階設計を踏襲）。

## 6. 高機能の設計原則（数の水増しをしない）

機能は「深さ」で定義する。1機能につき最低限そろえるもの:

- 設定項目（トグルだけで終わらせない。閾値・対象・例外を持てる形）
- エラー処理（対象モジュールが見つからない場合は無言で無効化し、理由をログに残す。アプリ全体を落とさない）
- 隔離（その機能の patch は全て cleanup として登録し、stop で完全復元できる。Kettu NoTrack と Valenced no-track の両方がこの型）
- 状態表示（有効・無効・失敗の区別が設定画面で分かる）

移植候補（実コードを確認したものだけ）:

| 機能 | 出所 | 深さの評価 |
|---|---|---|
| NoTrack（telemetry 遮断） | Kettu 版と Valenced 版の両方を確認 | Valenced 版の方が段階分けと cleanup が精密。Kettu 版は XHR 正規表現の対象範囲が広い。両方の長所を設計に反映 |
| MessageFix（nonce 補完） | Kettu | 考え方は有効だが実装が直接代入で粗い。patcher 経由＋復元可能にして作り直す |
| 実験機能解放 | Valenced staff-settings | isStaffEnv の対象を自分だけに絞る設計が妥当。移植候補の本命 |
| テーマ（colors） | Revenge | パーサ・パッチ・updater まで実体あり。移植候補 |
| quickinstall / badges | Bunny 系共通 | 互換機能として維持 |
| Kettu Enhancements | Kettu | 空実装。移植候補から外す |
| Valenced ネイティブプラグインAPI | Valenced android/api | 構成のみ確認し中身は未確認。移植候補に入れない（未確認） |
| Xposed 単体でしか動かない機能 | 各 Xposed リポ | 本調査では Xposed リポ本体を clone していない（未確認）。非rootで埋め込めない機能は移植候補から外す方針のみ決める |

## 7. Nyosucord 設計案

### 7.1 全体構成（非root専用）

- Manager（Kotlin、Compose）: 公式 Discord の分割APK取得 → presign（自前鍵、arsc 整列）→ LSPatch 系でローダーモジュールを埋め込み → SessionInstaller / Shizuku で導入、という KettuManager で実証された手順を土台にする。パッチエンジンは差し替え可能な境界を切る（LSPatch 本線、Reseam は評価枠）。
- ローダー: バンドルと manifest を assets 同梱し、版対応を保証する（Valenced 方式）。カスタムURL取得は開発時のみ。
- バンドル（TS）: Rolldown でビルドし Hermes 化。段階起動 preinit / init / start。preinit は NoTrack と回復基盤のみ。
- プラグイン基盤: manifest に API 版と Discord 版への依存宣言を必須化し、依存を満たさないプラグインは読み込まない（Valenced core の規格を設計として採用。コード移植は GPL のため行わず、規格を自前実装する）。Bunny 系 spec 3 プラグインの読込互換も持つ。
- 更新: TUF 型の署名付きメタデータで、バンドルと Manager の更新を検証する。rollback は版数を下げさせない。取得物はハッシュ固定。
- 署名: Manager とパッチ済みAPKは APK 署名 v3 系でローテーション可能な鍵運用にする。リリース成果物には Sigstore 署名を付ける（端末側検証の要否は未確定事項として残す）。

### 7.2 ライセンス方針

- Bunny / Revenge / Kettu バンドル: BSD-3-Clause。表示保持で移植可。
- KettuManager / BunnyManager: OSL-3.0。条件確認の上で利用可（条文の精読は未確認）。
- Valenced: GPL-3.0、本体。android/patches は AGPL-3.0。コードは移植しない。設計の参考に留める。
- NPatch: GPL-3.0。採用するなら同上の制約を受ける。

### 7.3 コード・ドキュメント規約（Nyosucord のリポに上げる成果物のみ。本書は内部資料で対象外）

- コードのコメントは全削除する。
- 定型文・不自然な命名・生成物らしい痕跡を残さない。命名は対象の役割をそのまま表す短い名前にする。
- README 等の説明文は短くし、無駄な文章を省く。ただし根拠・手順・制約の記載は省かない（簡潔さと丁寧さは両立させる）。

## 8. 15原則の層別評価

原則: 最適化性・軽量性・効率性・高速性・安定性・堅牢性・安全性・信頼性・保守性・拡張性・可読性・再利用性・互換性・正確性・テスト容易性。
各層で「3リポの現状（根拠）」「Nyosucord の達成手段」「測り方」を示す。数値は設計目標であり、実測は未実施。

### 8.1 Manager 層

| 原則 | 現状（根拠） | 達成手段 | 測り方・目標 |
|---|---|---|---|
| 最適化性 | ステップ実行基盤が Kettu にある（installer/step/StepRunner.kt、未読のため詳細未確認） | パッチ手順をステップ列として定義し、手順の差し替えをコード変更なしで可能にする | 手順変更の差分ファイル数 |
| 軽量性 | KettuManager は Compose＋多数の依存（app/build.gradle.kts） | Manager はパッチと更新だけに絞り、閲覧機能を持たない | Manager APK サイズ。目標は初回実測後に設定（未確定） |
| 効率性 | 分割APKを個別DL（Kettu の download step 群） | 必要な分割だけ取得し、再パッチ時はキャッシュを再利用 | 再パッチ時の通信量 |
| 高速性 | 未確認 | パッチ処理は並行化できる段（署名・整列）を並行にする | パッチ所要時間。公式更新後の再パッチ完了までを計測 |
| 安定性 | 未確認 | 失敗したステップで止め、中途半端なAPKを導入しない | 異常系テストの通過率 |
| 堅牢性 | arsc 整列など端末差の吸収が Kettu にある（PresignApksStep.kt） | API レベル分岐を1箇所に集約 | 対応 API レベルの範囲で検証 |
| 安全性 | presign の鍵管理は未確認（Signer.kt 未読） | 鍵は端末内生成し外部送信しない。取得物はハッシュ検証 | 検証なしで実行される取得物が 0 件 |
| 信頼性 | DiscordVersion の上限判定（VersionUtils.kt） | 未対応の Discord 版ではパッチを実行せず理由を表示 | 版判定の単体テスト |
| 保守性 | namespace に vendetta 残存（Kettu） | 命名は Nyosucord で統一し、祖先名を残さない | 残存する他プロジェクト名の件数 0 |
| 拡張性 | パッチエンジンが LSPatch 固定（AddVendettaStep.kt） | パッチエンジンを境界の内側に隠し差し替え可能にする | エンジン差し替え時の変更範囲 |
| 可読性 | 未確認 | ステップ名と責務を一致させる | レビューでの指摘件数 |
| 再利用性 | Step 基盤自体は汎用（Kettu） | ステップ基盤を他対象アプリにも使える形に保つ | 基盤の流用可否 |
| 互換性 | minSdk 28（KettuManager） | minSdk は対象 Discord の要件に合わせる | 対応端末の割合 |
| 正確性 | 版数の文字列組み立てに依存（VersionUtils.kt） | 版は数値型で扱い文字列化は表示時のみ | 版判定テストケース数 |
| テスト容易性 | 未確認（Manager のテスト構成は未読） | ステップを純粋な入出力で定義し単体テスト可能にする | ステップの単体テスト被覆 |

### 8.2 パッチ方式層

| 原則 | 現状（根拠） | 達成手段 | 測り方・目標 |
|---|---|---|---|
| 最適化性 | presign→埋め込みの順序が固定（Kettu） | 変更のない分割は再署名しない | 再パッチ時の処理対象ファイル数 |
| 軽量性 | 埋め込みで増える容量は未確認 | ローダーは最小構成にし、不要な ABI を含めない | パッチ前後のAPKサイズ差 |
| 効率性 | 未確認 | 差分のある分割だけ再処理 | 再パッチ時間 |
| 高速性 | LSPatch は Java 実装。Reseam は Rust で高速を謳う（外部出典） | 本線は実績優先。Reseam は計測で勝てば差し替え | 同一APKでのパッチ時間比較 |
| 安定性 | LSPatch 本家は保守停止（外部出典） | エンジンの出所を固定し、版を上げない運用を明記 | 使用エンジンの版固定の有無 |
| 堅牢性 | 署名変更で起動しないアプリがある（外部出典） | Discord については実機で署名依存機能を洗い出す | 検証項目の消化率 |
| 安全性 | 取得 jar を sha256 固定（Valenced） | 外部取得物は全てハッシュ固定＋検証失敗時は中断 | 固定されていない取得物 0 件 |
| 信頼性 | presign がないと LSPatch が失敗する（PresignApksStep.kt の記述） | 手順の前提条件をコードで検証してから進む | 前提違反の検出率 |
| 保守性 | パッチ束の形式が方式ごとに別（Reseam 等） | パッチ定義を宣言的に持ち、方式差を吸収する層を置く | 方式追加時の変更範囲 |
| 拡張性 | 未確認 | 新しい埋め込み対象を定義追加で済ませる | 追加時の差分 |
| 可読性 | 未確認 | パッチ定義は宣言ファイルのみで命令コードを持たない | 定義ファイルの行数 |
| 再利用性 | 未確認 | 同じ定義を CLI と Manager で共用 | 共用率 |
| 互換性 | Discord の版上限管理（Kettu） | 版ごとに検証済み範囲をメタデータで配る | 未検証版での誤パッチ 0 件 |
| 正確性 | arsc 整列のような細部が成否を分ける（Kettu） | 細部の処理をチェックリスト化しテストで固定 | 回帰テスト件数 |
| テスト容易性 | 未確認 | パッチ結果のハッシュを期待値と比較する検証を用意 | 検証の自動化率 |

### 8.3 バンドル基盤層

| 原則 | 現状（根拠） | 達成手段 | 測り方・目標 |
|---|---|---|---|
| 最適化性 | esbuild 前提（Bunny 系）、Rolldown は Valenced のみ | Rolldown を採用し初回実測で esbuild と比較 | ビルド時間 |
| 軽量性 | skia 等の重い依存（Revenge） | 依存は機能単位で入れ、未使用を定期的に落とす | 成果物サイズ。前年比でなく初回実測を基準に上限設定（値は未確定） |
| 効率性 | 段階起動は Valenced のみ | preinit を最小化し重い初期化を start へ送る | preinit の処理時間 |
| 高速性 | Hermes 化は Revenge/Valenced | Hermes バイトコードで配る | 起動時間の増加率 5% 以内（目標） |
| 安定性 | Metro factory の失敗が全体に波及（valenced/bundle/AGENTS.md の Traps） | preinit で modules を強制初期化しない規律を設計に明記 | 起動失敗率 |
| 堅牢性 | safeMode が Bunny 系にある（構成のみ確認） | 読込失敗時は素の Discord で起動し、失敗を記録する | 失敗時の自動復帰率 |
| 安全性 | カスタムURL取得は平文 http の例が README にある（各 README） | 本番配布は同梱のみ。開発用取得も検証つきにする | 平文取得の経路 0 件 |
| 信頼性 | loader identity の吸収（revenge loader.ts） | ローダーとの契約を manifest で明示し版を照合する | 契約不一致の検出 |
| 保守性 | Bunny 系は構成が3リポで重複 | 基盤と機能を分離し、機能側の変更が基盤に触れない構造にする | 変更の波及範囲 |
| 拡張性 | import.meta.glob の自動登録（Valenced manifests.ts） | プラグイン追加を「置くだけ」にする | 追加時の基盤側変更 0 件 |
| 可読性 | 未確認 | 層の境界ごとに package を分ける（Valenced の bundle/lib/ 方式） | 循環依存 0 件 |
| 再利用性 | lib の package 分割（Valenced） | 各 lib を単独で使える形に保つ | 単独テスト可能な lib の割合 |
| 互換性 | Vendetta 互換層（3リポ共通） | 互換層は薄く保ち、本体APIと分離する | 互換テストの通過率 |
| 正確性 | TS の型付けは各リポで差（Valenced は TS 7） | 型検査をビルドの関門にする | 型エラーのまま出る成果物 0 件 |
| テスト容易性 | Valenced は vitest を持つ（bundle/package.json） | 基盤 lib に単体テストを必須化 | lib のテスト被覆 |

### 8.4 プラグイン・テーマ機構層

| 原則 | 現状（根拠） | 達成手段 | 測り方・目標 |
|---|---|---|---|
| 最適化性 | spec 3 は依存情報を持たない（Revenge types.ts） | manifest に依存と版範囲を持たせる（Valenced 規格） | 依存解決の自動化率 |
| 軽量性 | 未確認 | プラグインは遅延読込にし、無効なものは評価しない | 起動時に評価されるプラグイン数 |
| 効率性 | 未確認 | 依存順の解決を基盤側で1回だけ行う | 起動時の解決時間 |
| 高速性 | 未確認 | 失敗したプラグインを次回起動で先に外す記録を持つ | 起動時間のばらつき |
| 安定性 | cleanup 方式が Kettu/Valenced の NoTrack にある | 全 patch を cleanup 登録必須にする（規約＋検査） | stop 後に残る patch 0 件 |
| 堅牢性 | MessageFix の直接代入のような粗い実装が混在（Kettu） | patcher 経由以外の書き換えを規約で禁止し検査する | 直接代入の検出件数 0 |
| 安全性 | 外部プラグインは任意コード実行が前提（全方式共通） | 出所表示とハッシュをプラグイン一覧に出す | 出所不明プラグインの警告率 |
| 信頼性 | 状態管理は Valenced が store 一元化（AGENTS.md） | 状態は単一 store に集約し二重管理しない | 状態の二重保持 0 件 |
| 保守性 | テーマ実体が Valenced で未確認など不透明さがある | テーマはパーサ→検証→適用の段を分ける（Revenge colors 構成） | 段ごとの単体テスト |
| 拡張性 | SettingsComponent の差し込み（Revenge types.ts） | 設定UIの差し込み口を規格化する | 設定つきプラグインの割合 |
| 可読性 | manifest の形式が世代で異なる | manifest 形式を1つに統一し移行手順を用意 | 形式の種類数 1 |
| 再利用性 | createStorage 等の共通部品（Revenge） | 保存・ログ・patch を基盤APIとして提供 | 基盤APIの利用率 |
| 互換性 | spec 3 読込が互換の要 | spec 3 の読込互換を維持しつつ新形式を足す | 既存プラグインの動作率 |
| 正確性 | テーマの色解決など検証が要る（Revenge colors/parser） | テーマは適用前に検証し、壊れた値は弾く | 不正テーマの遮断率 |
| テスト容易性 | 未確認 | プラグイン単体で起動・停止を試せる台を用意する | 台で検証できるプラグインの割合 |

### 8.5 更新機構層

| 原則 | 現状（根拠） | 達成手段 | 測り方・目標 |
|---|---|---|---|
| 最適化性 | 未確認（Kettu updatechecker 未読） | 更新確認は起動時1回＋間隔制御に限定 | 確認リクエスト頻度 |
| 軽量性 | 未確認 | メタデータは小さな署名付きJSONのみ | メタデータサイズ |
| 効率性 | 未確認 | 差分配布はせず、単一成果物の差し替えに絞る（複雑さ回避） | 更新時の通信量 |
| 高速性 | 未確認 | 検証はハッシュと署名のみで即時完了させる | 検証所要時間 |
| 安定性 | 未確認 | 検証に失敗した更新は適用せず現行版で動き続ける | 失敗時の継続動作率 |
| 堅牢性 | 未確認 | メタデータの期限切れを検出し古い情報を信用しない（TUF の考え方） | 期限切れ検出の有無 |
| 安全性 | TUF / Sigstore が公式の枠組みとして存在 | 署名付きメタデータ＋rollback 禁止を必須にする | 未署名更新の適用 0 件 |
| 信頼性 | 未確認 | 更新の適用結果を記録し、失敗が続く版を自動で避ける | 失敗版の再適用 0 件 |
| 保守性 | 未確認 | 更新形式の版を持ち、移行を可能にする | 形式の版管理の有無 |
| 拡張性 | 未確認 | 対象（バンドル/Manager/パッチ定義）を同じ仕組みで配る | 共用率 |
| 可読性 | 未確認 | 更新手順を設定画面に状態として出す | 状態表示の有無 |
| 再利用性 | 未確認 | 検証部品を Manager とバンドルで共用設計にする | 共用部品数 |
| 互換性 | 未確認 | 旧版 Manager でも新メタデータを読める互換期間を設ける | 互換期間の長さ |
| 正確性 | 未確認 | 版の比較は数値で行う | 版比較テスト |
| テスト容易性 | 未確認 | 改竄・rollback・期限切れの異常系テストを用意する | 異常系テスト件数 |

## 9. 未確認の一覧（次の調査で潰す）

- revenge-manager 本体のパッチ方式・署名・版管理（未clone）。
- BunnyManager の内部パッチ実装（構成と README のみ）。
- KettuManager の Signer.kt、Patcher.kt、updatechecker の中身。
- Revenge の実験機能解放の実装ファイル。
- Valenced のテーマ実体（ネイティブ側）、Valenced Manager 本体、android/api の中身。
- 3リポ＋Bunny の最終コミット日と現在の活動状況（git 情報は実行リスク判定のため取得していない）。
- 起動時間・メモリ・バンドルサイズの実測値（全プロジェクト）。
- Android の LSPatch 系パッチで Discord の通知・共有・パスキーがどうなるか（実機検証が必要）。
- Xposed リポ（RevengeXposed / KettuXposed）本体の中身。非root設計には不要だが、「Xposed でしかできない機能」の切り分けは未完了。

## 10. 結論

- 土台の手順は KettuManager（非root・LSPatch・presign・分割APK）が唯一実コードで裏取りできた。Nyosucord の Manager はこれを土台にし、パッチエンジンだけ差し替え可能にする。
- バンドル基盤は Valenced の設計（段階起動、依存つき manifest、lib 分割、Rolldown＋Hermes）が最も進んでいる。ただし GPL のためコードは使わず、規格と設計を自前実装する。
- 互換と資産は Bunny 系（spec 3、テーマ colors、quickinstall）が担う。BSD-3 のため移植可。
- 機能の移植候補は NoTrack、MessageFix（作り直し）、実験解放、テーマの4つに絞る。浅い機能の量産はしない。
- 新しさだけで採用したものはない。Reseam と NPatch は有望だが未検証のため本線にせず、計測と実機検証を通過したら差し替える。
