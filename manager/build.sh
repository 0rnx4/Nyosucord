#!/usr/bin/env bash
# Build Nyosucord Manager APK without Gradle.
# Requires: JDK 17 (JAVA_HOME), Android SDK platform 34 + build-tools 34
# (ANDROID_HOME), and the apksig jar (APKSIG_JAR).
set -euo pipefail

cd "$(dirname "$0")"
JAVA_HOME="${JAVA_HOME:?set JAVA_HOME to a JDK 17}"
ANDROID_HOME="${ANDROID_HOME:?set ANDROID_HOME to the Android SDK}"
APKSIG_JAR="${APKSIG_JAR:-$HOME/workspace/android-tools/libs/apksig.jar}"
ANDROID_JAR="$ANDROID_HOME/platforms/android-34/android.jar"
BUILD_TOOLS="$ANDROID_HOME/build-tools/34.0.0"
BUNDLE_JS="../bundle/dist/nyosucord.js"
BUILD=build
export JAVA_HOME
export PATH="$JAVA_HOME/bin:$PATH"

[ -f "$BUNDLE_JS" ] || { echo "missing $BUNDLE_JS (run: cd ../bundle && bun run build)"; exit 1; }
[ -f "$APKSIG_JAR" ] || { echo "missing apksig jar: $APKSIG_JAR"; exit 1; }

rm -rf "$BUILD"
mkdir -p "$BUILD/loader-classes" "$BUILD/app-classes" "$BUILD/assets" "$BUILD/dex"

echo "== loader dex"
find loader-src -name '*.java' > "$BUILD/loader-sources.txt"
"$JAVA_HOME/bin/javac" -encoding UTF-8 -source 8 -target 8 -cp "$ANDROID_JAR" \
  -d "$BUILD/loader-classes" @"$BUILD/loader-sources.txt"
"$BUILD_TOOLS/d8" --min-api 26 --output "$BUILD/dex" \
  $(find "$BUILD/loader-classes" -name '*.class')
cp "$BUILD/dex/classes.dex" "$BUILD/assets/loader.dex"
cp "$BUNDLE_JS" "$BUILD/assets/bundle.js"

echo "== manager dex"
find app-src -name '*.java' > "$BUILD/app-sources.txt"
"$JAVA_HOME/bin/javac" -encoding UTF-8 -source 8 -target 8 -cp "$ANDROID_JAR:$APKSIG_JAR" \
  -d "$BUILD/app-classes" @"$BUILD/app-sources.txt"
rm -rf "$BUILD/dex"
mkdir -p "$BUILD/dex"
"$BUILD_TOOLS/d8" --min-api 26 --lib "$ANDROID_JAR" --output "$BUILD/dex" \
  $(find "$BUILD/app-classes" -name '*.class') "$APKSIG_JAR"

echo "== resources + manifest"
"$BUILD_TOOLS/aapt2" compile --dir res -o "$BUILD/res.zip"
"$BUILD_TOOLS/aapt2" link \
  -o "$BUILD/manager-unsigned.apk" \
  -I "$ANDROID_JAR" \
  --manifest AndroidManifest.xml \
  -A "$BUILD/assets" \
  "$BUILD/res.zip"
(cd "$BUILD/dex" && zip -q ../manager-unsigned.apk classes.dex)

echo "== align + sign"
"$BUILD_TOOLS/zipalign" -f 4 "$BUILD/manager-unsigned.apk" "$BUILD/manager-aligned.apk"
KEYSTORE="keystore.jks"
if [ ! -f "$KEYSTORE" ]; then
  "$JAVA_HOME/bin/keytool" -genkeypair -keystore "$KEYSTORE" \
    -storepass nyosucord -keypass nyosucord -alias nyosucord \
    -keyalg RSA -keysize 2048 -validity 10950 \
    -dname "CN=Nyosucord Manager" >/dev/null
  echo "generated signing keystore: $KEYSTORE (keep it; updates need the same key)"
fi
"$BUILD_TOOLS/apksigner" sign \
  --ks "$KEYSTORE" --ks-pass pass:nyosucord --key-pass pass:nyosucord \
  --out "$BUILD/NyosucordManager.apk" "$BUILD/manager-aligned.apk"
"$BUILD_TOOLS/apksigner" verify --verbose "$BUILD/NyosucordManager.apk" | head -5
"$BUILD_TOOLS/aapt2" dump badging "$BUILD/NyosucordManager.apk" | head -3
ls -la "$BUILD/NyosucordManager.apk"
