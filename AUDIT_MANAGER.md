# Manager監査（2026-12-09）

## 修正済み（証明つき）

1. **AndroidManifest.xml: package属性なし**
   - 根拠: `app/src/main/AndroidManifest.xml`。Gradle前提の書き方で、手動経路ではビルド用コピーで回避していた。
   - 修正: ソース側に `package="app.nyosucord.manager"` を追加（恒常修正）。

2. **ArscAlign: データデスクリプタ付きZIPで整列判定がすり抜ける**
   - 根拠: 旧 `installer/ArscAlign.kt` はローカルヘッダを逐次走査し `compressedSize` を信じていた。デスクリプタ使用時はローカルヘッダのサイズが0のため、2件目以降のエントリで走査が壊れ `offsetOf=-1` → `isAligned` が `true` を返していた。
   - 証明: JVM実測（修正前）: descriptor2.zip（デスクリプタ＋arsc非整列）→ offset=-1 / aligned=true（誤判定）。
   - 修正: セントラルディレクトリ経由でエントリを引く方式に書き換え。修正後: offset=201 / aligned=false。

3. **ArscAlign: resources.arsc が無いAPKも整列OK扱い（fail-open）**
   - 根拠: 旧 `isAligned` は `offset < 0` で `true` を返していた。
   - 証明: JVM実測（修正前）: noarsc.zip → offset=-1 / aligned=true。
   - 修正: `offset < 0` は `false`（fail-closed）。修正後: aligned=false。

4. **SessionInstaller: 書き込み失敗時にセッションを abandon しない**
   - 根拠: `installer/SessionInstaller.kt`。例外時は `close()` のみで、未コミットのセッションが残留する。
   - 修正: 例外時に `session.abandon()` してから再throw。

5. **Signer.certificate(): 例外で落ちる**
   - 根拠: `installer/Signer.kt`。戻り型は `Certificate?`（null許容）なのに KeyStore 例外を素通ししていた（`isReady()` 側は捕捉済みで不整合）。
   - 修正: try/catch で null を返すよう統一。

## 仮説・未修正（証明できていないもの）

- **DiscordVersion.parse**: 数字だけを抽出して連結する方式のため、`"349009 build 7"` のような文字列で誤ったコードになる可能性。入力が実機の versionCode 由来なら到達しない。実機入力の形が確定してから直す。
- **PresignStep**: 名前と裏腹に署名処理そのものは未実装（整列チェックと Signer の readiness 確認のみ）。未実装であってバグではない。エンジン接続時に実装する。
- **LspatchEngine.patch**: 常に `Error("engine invocation not wired yet")`。雛形の未接続箇所。
- **CollectSplitsStep**: 拡張子判定が大文字小文字を区別する（`base.APK` を拾わない）。実機の分割APK命名が小文字で確定している間は到達しない。
- **SessionInstaller のコールバック**: `callbackAction` を受ける BroadcastReceiver が Manifest に未登録。結果通知を使う段階で必要になる。
- **ArscAlign の ZIP64**: EOCD64 形式（4GB超）は未対応で `isAligned=false` になる（fail-closed 側なので安全側）。Discord の分割APKでは到達しない見込み。
- **KeystoreSigner.isReady()**: 副作用として鍵生成まで行う。冪等だが「確認」メソッドの意味としては重い。動作上の不具合は未確認。
