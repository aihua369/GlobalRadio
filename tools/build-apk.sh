#!/usr/bin/env bash
# Build a signed, installable 爱华电台 APK without Gradle, Maven or Android Studio.
# Only a JDK and two Android SDK packages are needed - the script downloads them
# once into ../.build on first run.
#
#   bash tools/build-apk.sh
#
# Tested in Git Bash on Windows. On Linux/macOS swap the three .exe names and
# use the linux/mac SDK zips instead.

set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
SHELL_DIR="$ROOT/android-shell"
BUILD_DIR="${BUILD_DIR:-$(cd "$ROOT/.." && pwd)/.build}"
SDK="$BUILD_DIR/android-sdk"
JDK="$BUILD_DIR/jdk"
BT="$SDK/build-tools/34.0.0"
PLATFORM="$SDK/platforms/android-34"
WORK="$BUILD_DIR/apk-work"
OUT="$ROOT/apk/GlobalRadio-v3.7.0.apk"

JDK_URL="https://aka.ms/download-jdk/microsoft-jdk-17-windows-x64.zip"
BT_URL="https://dl.google.com/android/repository/build-tools_r34-windows.zip"
PLATFORM_URL="https://dl.google.com/android/repository/platform-34-ext12_r01.zip"

py_extract() {
  python - "$1" "$2" <<'PY'
import os, shutil, sys, zipfile
src, dst = sys.argv[1], sys.argv[2]
tmp = dst + "_tmp"
shutil.rmtree(tmp, ignore_errors=True)
os.makedirs(tmp, exist_ok=True)
with zipfile.ZipFile(src) as z:
    z.extractall(tmp)
tops = os.listdir(tmp)
print("  archive root:", tops[:5])
inner = tmp
if len(tops) == 1 and os.path.isdir(os.path.join(tmp, tops[0])):
    inner = os.path.join(tmp, tops[0])
shutil.rmtree(dst, ignore_errors=True)
os.makedirs(os.path.dirname(dst), exist_ok=True)
shutil.move(inner, dst)
if inner != tmp:
    shutil.rmtree(tmp, ignore_errors=True)
PY
}

fetch() {
  local url="$1" dest="$2"
  if [ ! -s "$dest" ]; then
    echo "downloading $(basename "$dest") ..."
    curl -L --retry 3 --retry-delay 2 -o "$dest" "$url"
  fi
}

echo "==> toolchain"
mkdir -p "$BUILD_DIR"
if [ ! -f "$JDK/bin/java.exe" ]; then
  fetch "$JDK_URL" "$BUILD_DIR/jdk.zip"
  py_extract "$BUILD_DIR/jdk.zip" "$JDK"
fi
if [ ! -f "$BT/aapt2.exe" ]; then
  fetch "$BT_URL" "$BUILD_DIR/build-tools.zip"
  py_extract "$BUILD_DIR/build-tools.zip" "$BT"
fi
if [ ! -f "$PLATFORM/android.jar" ]; then
  fetch "$PLATFORM_URL" "$BUILD_DIR/platform.zip"
  py_extract "$BUILD_DIR/platform.zip" "$PLATFORM"
fi

JAVA="$JDK/bin/java.exe"
JAVAC="$JDK/bin/javac.exe"
KEYTOOL="$JDK/bin/keytool.exe"
AAPT2="$BT/aapt2.exe"
ZIPALIGN="$BT/zipalign.exe"
D8="$BT/lib/d8.jar"
APKSIGNER="$BT/lib/apksigner.jar"
ANDROID_JAR="$PLATFORM/android.jar"
KS="$BUILD_DIR/globalradio.keystore"

for tool in "$JAVA" "$JAVAC" "$KEYTOOL" "$AAPT2" "$ZIPALIGN" "$D8" "$APKSIGNER" "$ANDROID_JAR"; do
  [ -e "$tool" ] || { echo "MISSING: $tool"; exit 1; }
done

echo "==> staging assets"
rm -rf "$WORK"
mkdir -p "$WORK/classes" "$WORK/dex" "$WORK/compiled" "$WORK/assets" "$SHELL_DIR/res/mipmap-xxxhdpi"
for f in index.html style.css app.js stations.js builtin_sources.js radio_clean.json playlists.json manifest.json sw.js; do cp "$ROOT/$f" "$WORK/assets/$f"; done
cp -r "$ROOT/icons" "$WORK/assets/icons"
cp -r "$ROOT/vendor" "$WORK/assets/vendor"
cp "$ROOT/icons/icon-192.png" "$SHELL_DIR/res/mipmap-xxxhdpi/ic_launcher.png"
mkdir -p "$ROOT/apk"

echo "==> aapt2 compile / link"
"$AAPT2" compile --dir "$SHELL_DIR/res" -o "$WORK/compiled/res.zip"
"$AAPT2" link -o "$WORK/base.apk" -I "$ANDROID_JAR" \
  --manifest "$SHELL_DIR/AndroidManifest.xml" \
  --min-sdk-version 24 --target-sdk-version 34 \
  --java "$WORK/gen" \
  -R "$WORK/compiled/res.zip" --auto-add-overlay

echo "==> javac + d8"
mapfile -t JAVA_FILES < <(find "$SHELL_DIR/src" "$WORK/gen" -name '*.java')
"$JAVAC" -encoding UTF-8 -source 8 -target 8 -bootclasspath "$ANDROID_JAR" -cp "$ANDROID_JAR" \
  -d "$WORK/classes" "${JAVA_FILES[@]}"
mapfile -t CLASS_FILES < <(find "$WORK/classes" -name '*.class')
"$JAVA" -cp "$D8" com.android.tools.r8.D8 --lib "$ANDROID_JAR" --min-api 24 \
  --output "$WORK/dex" "${CLASS_FILES[@]}"

echo "==> assemble APK"
python - "$WORK/base.apk" "$WORK/unsigned.apk" "$WORK/dex/classes.dex" "$WORK/assets" <<'PY'
import os, sys, zipfile
base, out, dex, assets = sys.argv[1:5]
with zipfile.ZipFile(base) as zin, zipfile.ZipFile(out, "w", zipfile.ZIP_DEFLATED) as zout:
    for info in zin.infolist():
        zout.writestr(info, zin.read(info.filename))
    zout.write(dex, "classes.dex")
    count = 0
    for folder, _dirs, files in os.walk(assets):
        for name in files:
            full = os.path.join(folder, name)
            rel = os.path.relpath(full, assets).replace(os.sep, "/")
            zout.write(full, "assets/" + rel)
            count += 1
print("  added classes.dex and %d web assets" % count)
PY

echo "==> align + sign"
"$ZIPALIGN" -f -p 4 "$WORK/unsigned.apk" "$WORK/aligned.apk"
if [ ! -f "$KS" ]; then
  "$KEYTOOL" -genkeypair -alias globalradio -keystore "$KS" \
    -storepass globalradio -keypass globalradio -keyalg RSA -keysize 2048 -validity 10950 \
    -dname "CN=GlobalRadio, OU=Mobile, O=GlobalRadio, L=Beijing, ST=Beijing, C=CN" >/dev/null 2>&1
fi
"$JAVA" -cp "$APKSIGNER" com.android.apksigner.ApkSignerTool sign \
  --ks "$KS" --ks-pass pass:globalradio --key-pass pass:globalradio \
  --v1-signing-enabled true --v2-signing-enabled true \
  --v4-signing-enabled false \
  --out "$OUT" "$WORK/aligned.apk"

echo "==> verify"
"$JAVA" -cp "$APKSIGNER" com.android.apksigner.ApkSignerTool verify --verbose "$OUT"
echo "APK ready: $OUT ($(wc -c < "$OUT") bytes)"
