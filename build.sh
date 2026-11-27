#!/bin/bash
# 构建「炒股模拟器」.app：编译 Swift 外壳 + 打包网页界面 + 生成图标 + ad-hoc 签名
# 用法： ./build.sh            构建到 build/StockSim.app
#        ./build.sh --install  构建并安装到 /Applications
#        ./build.sh --run      构建、安装并启动
set -euo pipefail

ROOT="$(cd "$(dirname "$0")" && pwd)"
BUILD="$ROOT/build"
APP="$BUILD/StockSim.app"
VERSION="$(cat "$ROOT/VERSION" 2>/dev/null || echo 1.0.0)"
BUILD_NO="$(date +%Y%m%d%H%M)"
SDK="$(xcrun --show-sdk-path)"
TARGET="arm64-apple-macosx13.0"

mkdir -p "$BUILD"

echo "==> 编译 Swift"
xcrun swiftc -O -swift-version 5 -target "$TARGET" -sdk "$SDK" \
  -framework Cocoa -framework WebKit \
  -o "$BUILD/StockSim" \
  "$ROOT/src/main.swift" "$ROOT/src/Market.swift"

echo "==> 生成图标"
ICNS="$BUILD/AppIcon.icns"
SYSTEM_PY="$(command -v python3 || true)"
if [ -n "$SYSTEM_PY" ] && "$SYSTEM_PY" -c "import PIL" >/dev/null 2>&1; then
  if [ ! -f "$ICNS" ] || [ "$ROOT/src/make_icon.py" -nt "$ICNS" ]; then
    "$SYSTEM_PY" "$ROOT/src/make_icon.py" "$BUILD/icon_1024.png" >/dev/null
    rm -rf "$BUILD/AppIcon.iconset"
    mkdir -p "$BUILD/AppIcon.iconset"
    for s in 16 32 128 256 512; do
      sips -z $s $s "$BUILD/icon_1024.png" --out "$BUILD/AppIcon.iconset/icon_${s}x${s}.png" >/dev/null
      sips -z $((s*2)) $((s*2)) "$BUILD/icon_1024.png" --out "$BUILD/AppIcon.iconset/icon_${s}x${s}@2x.png" >/dev/null
    done
    iconutil -c icns "$BUILD/AppIcon.iconset" -o "$ICNS"
    cp "$BUILD/icon_1024.png" "$ROOT/assets/icon.png"
  fi
else
  echo "    ! 未找到 Pillow，跳过图标生成（不影响运行）"
fi

echo "==> 组装 .app"
rm -rf "$APP"
mkdir -p "$APP/Contents/MacOS" "$APP/Contents/Resources/web"
cp "$BUILD/StockSim" "$APP/Contents/MacOS/StockSim"
chmod +x "$APP/Contents/MacOS/StockSim"
cp "$ROOT/web/"* "$APP/Contents/Resources/web/"

ICON_NAME="AppIcon"
if [ -f "$ICNS" ]; then
  # 图标文件名带内容哈希，绕开 macOS 图标缓存
  ICON_NAME="AppIcon-$(md5 -q "$BUILD/icon_1024.png" | cut -c1-10)"
  cp "$ICNS" "$APP/Contents/Resources/$ICON_NAME.icns"
fi

sed -e "s/@@VERSION@@/$VERSION/g" \
    -e "s/@@BUILD@@/$BUILD_NO/g" \
    -e "s/@@ICON@@/$ICON_NAME/g" \
    "$ROOT/src/Info.plist.in" > "$APP/Contents/Info.plist"

codesign --force -s - "$APP" >/dev/null 2>&1
echo "    built: $APP"

if [ "${1:-}" = "--install" ] || [ "${1:-}" = "--run" ]; then
  echo "==> 安装到 /Applications"
  osascript -e 'quit app "炒股模拟器"' >/dev/null 2>&1 || true
  pkill -f "StockSim.app/Contents/MacOS/StockSim" >/dev/null 2>&1 || true
  sleep 0.6
  if [ -d "/Applications/StockSim.app" ]; then
    mv "/Applications/StockSim.app" "$HOME/.Trash/StockSim-old-$(date +%H%M%S).app" || true
  fi
  ditto "$APP" "/Applications/StockSim.app"
  codesign --verify --strict "/Applications/StockSim.app" && echo "    signature ok"
  /System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister -f "/Applications/StockSim.app" || true
  echo "    安装完成：/Applications/StockSim.app"
fi

if [ "${1:-}" = "--run" ]; then
  echo "==> 启动"
  open -a "/Applications/StockSim.app"
  sleep 4
  tail -n 6 "$HOME/Library/Logs/StockSim.log" 2>/dev/null || true
fi
