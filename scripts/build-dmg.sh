#!/bin/bash
# 打包同名覆盖版。Node 目录须包含 bin/node（macOS arm64）及其 LICENSE。
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
if [ "$#" -ne 2 ]; then
  echo "用法：bash scripts/build-dmg.sh <输出.dmg> <Node.js 运行时目录>" >&2
  exit 2
fi
OUTPUT="$1"
NODE_DIST="$2"
if [[ "$OUTPUT" != *.dmg || -e "$OUTPUT" || -L "$OUTPUT" ]]; then
  echo "请指定一个尚不存在的 .dmg 文件" >&2
  exit 2
fi
if [ ! -x "$NODE_DIST/bin/node" ] || [ ! -s "$NODE_DIST/LICENSE" ]; then
  echo "Node.js 运行时目录需要有 bin/node 及 LICENSE" >&2
  exit 2
fi
if ! "$NODE_DIST/bin/node" -e 'process.exit(process.platform === "darwin" && process.arch === "arm64" && Number(process.versions.node.split(".")[0]) >= 22 ? 0 : 1)'; then
  echo "请使用 macOS arm64 版 Node.js 22 或更新版本" >&2
  exit 2
fi

WORK="$(mktemp -d "${TMPDIR:-/tmp}/clawchat-dmg.XXXXXX")"
trap 'rm -rf "$WORK"' EXIT
VOLUME="$WORK/volume"
APP="$VOLUME/ClawChat.app"
BIN="$APP/Contents/MacOS"
RESOURCES="$APP/Contents/Resources"
BACKEND="$RESOURCES/Backend"
mkdir -p "$BIN" "$BACKEND/scripts" "$WORK/swift-cache"

echo "→ 编译 ClawChat.app"
xcrun swiftc -O -swift-version 5 -target arm64-apple-macos13.5 -module-cache-path "$WORK/swift-cache" \
  -o "$BIN/ClawChat" "$ROOT/mac/main.swift" -framework Cocoa -framework WebKit
xcrun swift -module-cache-path "$WORK/swift-cache" "$ROOT/mac/make-icon.swift" "$WORK/ClawChat.iconset"
iconutil -c icns -o "$RESOURCES/ClawChat.icns" "$WORK/ClawChat.iconset"

echo "→ 装入运行时和后端"
cp -X "$NODE_DIST/bin/node" "$BIN/node"
cp -X "$NODE_DIST/LICENSE" "$RESOURCES/Node-LICENSE.txt"
cp -X "$ROOT/server.js" "$ROOT/package.json" "$BACKEND/"
for directory in android integrations lib public; do
  /usr/bin/rsync -r --exclude=.DS_Store --exclude='/fonts/anthropic-*.woff2' "$ROOT/$directory/" "$BACKEND/$directory/"
done
if [[ -n "${CLAWCHAT_LOCAL_FONT_DIR:-}" ]]; then
  for font in anthropic-serif.woff2 anthropic-mono.woff2; do
    [[ -s "$CLAWCHAT_LOCAL_FONT_DIR/$font" ]] || { echo "本机字体目录缺少 $font" >&2; exit 1; }
    cp -X "$CLAWCHAT_LOCAL_FONT_DIR/$font" "$BACKEND/public/fonts/"
  done
  cat >> "$BACKEND/public/fonts.css" <<'FONTS'

@font-face {
  font-family: 'Anthropic Serif';
  src: url('/fonts/anthropic-serif.woff2') format('woff2');
  font-weight: 300 800;
  font-display: swap;
}
@font-face {
  font-family: 'Anthropic Mono';
  src: url('/fonts/anthropic-mono.woff2') format('woff2');
  font-weight: 300 800;
  font-display: swap;
}
FONTS
fi
if [[ -n "${CLAWCHAT_LOCAL_ICON_DIR:-}" ]]; then
  mkdir -p "$BACKEND/public/icons"
  /usr/bin/rsync -r --include='*.png' --exclude='*' "$CLAWCHAT_LOCAL_ICON_DIR/" "$BACKEND/public/icons/"
fi
cp -X "$ROOT/scripts/build-apk.sh" "$ROOT/scripts/connect-harness-desktop.mjs" "$ROOT/scripts/finish-release.mjs" "$BACKEND/scripts/"
cp -X "$WORK/ClawChat.iconset/icon_256x256.png" "$BACKEND/public/app-icon.png"
VERSION="$("$BIN/node" -p 'require(process.argv[1]).version' "$BACKEND/package.json")"
BUILD_ID="$(uuidgen)"
cat > "$APP/Contents/Info.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleName</key><string>ClawChat</string>
  <key>CFBundleDisplayName</key><string>ClawChat</string>
  <key>CFBundleIdentifier</key><string>local.clawchat.app</string>
  <key>CFBundleExecutable</key><string>ClawChat</string>
  <key>CFBundleIconFile</key><string>ClawChat</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleShortVersionString</key><string>$VERSION</string>
  <key>CFBundleVersion</key><string>$VERSION</string>
  <key>LSMinimumSystemVersion</key><string>13.5</string>
  <key>LSApplicationCategoryType</key><string>public.app-category.productivity</string>
  <key>NSHighResolutionCapable</key><true/>
  <key>NSAppTransportSecurity</key><dict><key>NSAllowsLocalNetworking</key><true/></dict>
  <key>ClawChatBundledBuild</key><string>$BUILD_ID</string>
</dict>
</plist>
PLIST
plutil -lint "$APP/Contents/Info.plist"
ln -s /Applications "$VOLUME/Applications"
cat > "$VOLUME/安装说明.txt" <<'INSTRUCTIONS'
ClawChat 覆盖安装

1. 等手头的任务完成后，用 ⌘Q 退出 ClawChat。
2. 将 ClawChat 拖入 Applications（应用程序），在 Finder 中选择「替换」。
3. 从「应用程序」打开 ClawChat。聊天记录、成员和设置沿用 ~/.clawchat。

验证 Codex 和 DeepSeek Harness 的桌面工作区时，在「设置 → 程序与模型」中选择「连接桌面工作区…」。
接入微信时，在「设置 → 通用 → 微信」选择聊天，再用手机微信扫码确认。
本包适用于 Apple 芯片 Mac，系统需要 macOS 13.5 或更新版本。此后可在「设置 → 软件更新」检查和安装正式版本。
INSTRUCTIONS

echo "→ 使用现有 ClawChat 证书签名"
CLAWCHAT_HOME="$HOME/.clawchat" CLAWCHAT_SIGN_EXISTING_ONLY=1 bash "$ROOT/scripts/sign-app.sh" "$APP"

echo "→ 生成并校验 DMG"
hdiutil create -srcfolder "$VOLUME" -volname ClawChat -fs HFS+ -format UDZO "$WORK/ClawChat.dmg"
hdiutil verify "$WORK/ClawChat.dmg"
mv -n "$WORK/ClawChat.dmg" "$OUTPUT"
[ ! -e "$WORK/ClawChat.dmg" ] || { echo "目标文件已存在，DMG 未覆盖" >&2; exit 1; }
echo "✓ 已生成 $OUTPUT"
