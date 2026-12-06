#!/bin/bash
# Node 目录须包含 bin/node（macOS arm64）及其 LICENSE。
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
APP_NAME=ClawChat
APP_ID=local.clawchat.app
EXECUTABLE=ClawChat
TEST_FLAG=
TEST_BUILD=
CHANNEL=workbench-test
TEST_PORT=17317
TEST_HOME=.clawchat-workbench-test
if [[ "${1:-}" == "--workbench-test" ]]; then
  TEST_FLAG="$1"
  TEST_BUILD=7
  APP_NAME="ClawChat 测试版"
  APP_ID=local.clawchat.workbench-test
  EXECUTABLE=ClawChatWorkbenchTest
  shift
elif [[ "${1:-}" == "--manager-work-test" ]]; then
  TEST_FLAG=--workbench-test
  TEST_BUILD=7
  APP_NAME="ClawChat 总管测试版"
  APP_ID=local.clawchat.manager-work-test
  EXECUTABLE=ClawChatManagerTest
  CHANNEL=manager-work-test
  TEST_PORT=17427
  TEST_HOME=.clawchat-manager-work-test
  shift
elif [[ "${1:-}" == "--agent-lab" ]]; then
  TEST_FLAG=--workbench-test
  TEST_BUILD=8
  APP_NAME="ClawChat Agent 隔离版"
  APP_ID=local.clawchat.agent-lab
  EXECUTABLE=ClawChatAgentLab
  CHANNEL=agent-lab
  TEST_PORT=17546
  TEST_HOME=.clawchat-agent-lab-1206
  shift
fi
if [ "$#" -ne 2 ]; then
  echo "用法：bash scripts/build-dmg.sh [--workbench-test | --manager-work-test | --agent-lab] <输出.dmg> <Node.js 运行时目录>" >&2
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
APP="$VOLUME/$APP_NAME.app"
BIN="$APP/Contents/MacOS"
RESOURCES="$APP/Contents/Resources"
BACKEND="$RESOURCES/Backend"
mkdir -p "$BIN" "$BACKEND/scripts" "$WORK/swift-cache"
"$NODE_DIST/bin/node" "$ROOT/scripts/stage-release-icons.mjs" "$BACKEND/public/icons"

echo "→ 编译 $APP_NAME.app"
xcrun swiftc -O -swift-version 5 -target arm64-apple-macos13.5 -module-cache-path "$WORK/swift-cache" \
  -o "$BIN/$EXECUTABLE" "$ROOT/mac/main.swift" -framework Cocoa -framework WebKit
xcrun swift -module-cache-path "$WORK/swift-cache" "$ROOT/mac/make-icon.swift" "$WORK/ClawChat.iconset" "$TEST_FLAG"
iconutil -c icns -o "$RESOURCES/ClawChat.icns" "$WORK/ClawChat.iconset"

echo "→ 装入运行时和后端"
cp -X "$NODE_DIST/bin/node" "$BIN/node"
cp -X "$NODE_DIST/LICENSE" "$RESOURCES/Node-LICENSE.txt"
cp -X "$ROOT/server.js" "$ROOT/package.json" "$BACKEND/"
for directory in integrations lib public; do
  /usr/bin/rsync -r --exclude=.DS_Store --exclude='/fonts/anthropic-*.woff2' --exclude='/icons/' "$ROOT/$directory/" "$BACKEND/$directory/"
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
cp -X "$ROOT/scripts/connect-harness-desktop.mjs" "$ROOT/scripts/finish-release.mjs" "$BACKEND/scripts/"
cp -X "$WORK/ClawChat.iconset/icon_256x256.png" "$BACKEND/public/app-icon.png"
if [[ -n "$TEST_FLAG" ]]; then
  cp -X "$BACKEND/public/app-icon.png" "$BACKEND/public/favicon.png"
  "$BIN/node" --input-type=commonjs - "$BACKEND" "$TEST_BUILD" "$CHANNEL" "$APP_NAME" <<'TEST_MANIFEST'
const fs = require('node:fs');
const path = require('node:path');
for (const [name, changes] of [
  ['package.json', { clawchatChannel: process.argv[4], clawchatTestBuild: Number(process.argv[3]) }],
  ['public/manifest.json', { name: process.argv[5], short_name: 'ClawChat Test' }],
]) {
  const file = path.join(process.argv[2], name);
  const manifest = JSON.parse(fs.readFileSync(file, 'utf8'));
  fs.writeFileSync(file, JSON.stringify({ ...manifest, ...changes }, null, 2) + '\n');
}
TEST_MANIFEST
fi
VERSION="$("$BIN/node" -p 'require(process.argv[1]).version' "$BACKEND/package.json")"
BUILD_ID="$(uuidgen)"
cat > "$APP/Contents/Info.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleName</key><string>$APP_NAME</string>
  <key>CFBundleDisplayName</key><string>$APP_NAME</string>
  <key>CFBundleIdentifier</key><string>$APP_ID</string>
  <key>CFBundleExecutable</key><string>$EXECUTABLE</string>
  <key>CFBundleIconFile</key><string>ClawChat</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleShortVersionString</key><string>$VERSION</string>
  <key>CFBundleVersion</key><string>${TEST_BUILD:-$VERSION}</string>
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
if [[ -n "$TEST_FLAG" ]]; then
cat > "$VOLUME/安装说明.txt" <<TEST_INSTRUCTIONS
$APP_NAME · Test $TEST_BUILD

把「${APP_NAME}」拖到「Applications」，然后从「应用程序」打开它。Dock 图标下方有黄色 TEST 标识，可与 ClawChat 正式版同时运行。
本包适用于 Apple 芯片 Mac，需要 macOS 13.5 或更新版本。

本地服务使用 127.0.0.1:${TEST_PORT}。聊天、设置、日志保存在 ~/${TEST_HOME}，默认新建的项目放在其中的 projects 文件夹。本通道可与正式版并存，同通道升级会保留测试记录。
本机安装的 AI 命令行、订阅登录和你手动选择的已有项目文件夹可以由两版共用。用默认的新项目文件夹即可单独测试。
更新测试版时，退出「${APP_NAME}」，用后续测试安装包替换同名应用。
TEST_INSTRUCTIONS
else
cat > "$VOLUME/安装说明.txt" <<'INSTRUCTIONS'
ClawChat 覆盖安装

1. 等手头的任务完成后，用 ⌘Q 退出 ClawChat。
2. 将 ClawChat 拖入 Applications（应用程序），在 Finder 中选择「替换」。
3. 从「应用程序」打开 ClawChat。聊天记录、成员和设置沿用 ~/.clawchat。

验证 Codex 和 DeepSeek Harness 的桌面工作区时，在「设置 → 程序与模型」中选择「连接桌面工作区…」。
接入微信时，在「设置 → 微信」选择聊天，再用手机微信扫码确认。
本包适用于 Apple 芯片 Mac，系统需要 macOS 13.5 或更新版本。此后可在「设置 → 更新与关于」检查和安装正式版本。
INSTRUCTIONS
fi

if [[ "$CHANNEL" == "agent-lab" && "${CLAWCHAT_AGENT_LAB_ADHOC:-}" == 1 ]]; then
  echo "→ Agent 隔离版使用临时签名"
  codesign --force --sign - "$APP"
  codesign --verify --deep --strict "$APP"
else
  echo "→ 使用现有 ClawChat 证书签名"
  CLAWCHAT_HOME="$HOME/.clawchat" CLAWCHAT_SIGN_EXISTING_ONLY=1 bash "$ROOT/scripts/sign-app.sh" "$APP"
fi

echo "→ 生成并校验 DMG"
hdiutil create -srcfolder "$VOLUME" -volname "$APP_NAME" -fs HFS+ -format UDZO "$WORK/ClawChat.dmg"
hdiutil verify "$WORK/ClawChat.dmg"
mv -n "$WORK/ClawChat.dmg" "$OUTPUT"
[ ! -e "$WORK/ClawChat.dmg" ] || { echo "目标文件已存在，DMG 未覆盖" >&2; exit 1; }
echo "✓ 已生成 $OUTPUT"
