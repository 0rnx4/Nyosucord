# Nyosucord Manager

Discord APKにNyosucordバンドルを注入するManager APK。

## 使い方

1. Managerをインストールする
2. DiscordのAPKを選ぶ（split APKがある場合は全部まとめて選ぶ）
3. 「パッチする」を押す
4. 「パッチ済みをインストール」を押す

「元のDiscordと共存する」がON（既定）の場合、パッケージ名を `com.discord.nyosucord` に変えるため、元のDiscordを消さずに並べてインストールできる。OFFの場合は署名が変わるため、元のDiscordを先にアンインストールする必要がある。
パッチ済みAPKは `Android/data/app.nyosucord.manager/files/patched/` に保存される。

## 仕組み

- base APKに loader dex と `assets/nyosucord/bundle.js` を注入する
- `appComponentFactory` をローダーに差し替え、元のfactoryがあれば委譲する
- ローダーはReact Native初期化時にバンドルを読み込む
- 署名鍵は端末内で生成され、baseとsplitで共通の鍵を使う

## ビルド

JDK 17、Android SDK（platform 34 / build-tools 34）、apksig jar が必要。

```sh
cd bundle && bun run build
cd ../manager
JAVA_HOME=/path/to/jdk17 ANDROID_HOME=/path/to/sdk ./build.sh
# -> build/NyosucordManager.apk
```

`keystore.jks` はManager自体の署名鍵。更新版も同じ鍵で署名する必要があるため、消さないこと。リポジトリには含めない。

## 未検証

実物のDiscord APK・実機での動作は未検証。ダミーAPKでのパッチ生成・署名検証・manifest書き換え確認まで実施済み。
