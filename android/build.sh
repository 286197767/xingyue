#!/bin/bash
# 星月知音安卓版构建脚本（无 Gradle：aapt2 → javac → d8 → zipalign → apksigner）
# 注意：d8 对含中文的路径会 NPE，所以整个构建在 E:\Android\xyapp（无中文）下进行，
#       源码从本目录拷过去，产物拷回来。
set -e
SRC="$(cd "$(dirname "$0")" && pwd)"
WORK=/e/Android/xyapp

rm -rf "$WORK"
mkdir -p "$WORK"
cp -r "$SRC/AndroidManifest.xml" "$SRC/java" "$SRC/res" "$SRC/assets" "$WORK/"
cd "$WORK"

BT=/e/Android/bt/android-14
PLAT=/e/Android/sdk/android-34/android.jar
KEYSTORE=build/xingyue.keystore
OUT=星月知音-v2.0.apk

mkdir -p build/gen build/obj build/dex

echo "== 1/6 aapt2 编译资源 =="
"$BT/aapt2.exe" compile --dir res -o build/res.zip

echo "== 2/6 aapt2 链接（manifest + assets） =="
"$BT/aapt2.exe" link \
  -o build/base.apk \
  -I "$PLAT" \
  --manifest AndroidManifest.xml \
  --java build/gen \
  -A assets \
  --min-sdk-version 24 \
  --target-sdk-version 34 \
  --version-code 2 \
  --version-name 2.0 \
  build/res.zip

echo "== 3/6 javac 编译 =="
"/c/Program Files/Zulu/zulu-21/bin/javac.exe" \
  --release 17 -nowarn \
  -classpath "$PLAT" \
  -d build/obj \
  build/gen/cn/xingyue/zhiyin/R.java \
  $(find java -name '*.java')

echo "== 4/6 d8 转 dex（用正式版 r8 8.3.37：build-tools 34 自带的 8.2.2-dev 对匿名内部类会 NPE） =="
java -cp /e/Android/r8.jar com.android.tools.r8.D8 \
  --release \
  --lib "$PLAT" \
  --output build/dex \
  $(find build/obj -name '*.class' | sed "s|^|$WORK/|" | tr '\n' ' ')

echo "== 5/6 组装 APK（dex 注入 + zipalign） =="
python - <<'PYEOF'
import zipfile, shutil
shutil.copy('build/base.apk', 'build/aligned.apk')
with zipfile.ZipFile('build/aligned.apk', 'a') as z:
    z.write('build/dex/classes.dex', 'classes.dex', compress_type=zipfile.ZIP_DEFLATED)
print('dex 注入完成')
PYEOF
"$BT/zipalign.exe" -f 4 build/aligned.apk build/unsigned.apk

echo "== 6/6 签名 =="
if [ ! -f "$KEYSTORE" ]; then
  "/c/Program Files/Zulu/zulu-21/bin/keytool.exe" -genkeypair -v \
    -keystore "$KEYSTORE" -alias xingyue \
    -keyalg RSA -keysize 2048 -validity 10950 \
    -storepass xingyue2026 -keypass xingyue2026 \
    -dname "CN=xingyue, OU=dev, O=xingyue, L=Beijing, ST=Beijing, C=CN" >/dev/null 2>&1
fi
java -cp "$BT/lib/apksigner.jar" com.android.apksigner.ApkSignerTool \
  sign --ks "$KEYSTORE" --ks-key-alias xingyue \
  --ks-pass pass:xingyue2026 --key-pass pass:xingyue2026 \
  --out "$OUT" build/unsigned.apk

java -cp "$BT/lib/apksigner.jar" com.android.apksigner.ApkSignerTool \
  verify --print-certs "$OUT" | head -4

cp "$OUT" "$SRC/"
echo ""
echo "完成：$SRC/$OUT ($(stat -c %s "$OUT") bytes)"
