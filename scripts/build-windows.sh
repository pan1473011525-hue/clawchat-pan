#!/bin/bash
# 需要 Node.js、NSIS（makensis）和 x64 MinGW / llvm-mingw。
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
NODE_VERSION=24.23.0
NODE_NAME="node-v$NODE_VERSION-win-x64"
# https://nodejs.org/dist/v24.23.0/SHASUMS256.txt
NODE_SHA256=7f8cb5585b380e593928948c25f94dedea987f5f5a8d51fbbf3b2a1511cc8772

if [ "$#" -ne 2 ]; then
  echo "用法：bash scripts/build-windows.sh <输出.exe> <$NODE_NAME.zip>" >&2
  exit 2
fi
OUTPUT="$1"
NODE_ARCHIVE="$2"
if [[ "$OUTPUT" != *.exe || -e "$OUTPUT" || -L "$OUTPUT" ]]; then
  echo "请指定一个尚不存在的 .exe 文件" >&2
  exit 2
fi
if [ ! -f "$NODE_ARCHIVE" ] || [ "$(shasum -a 256 < "$NODE_ARCHIVE" | cut -f1 -d' ')" != "$NODE_SHA256" ]; then
  echo "请使用校验值匹配的官方 Windows x64 运行时 $NODE_NAME.zip" >&2
  exit 2
fi

MAKENSIS="${MAKENSIS:-makensis}"
WINDOWS_CC="${WINDOWS_CC:-x86_64-w64-mingw32-gcc}"
WINDOWS_WINDRES="${WINDOWS_WINDRES:-x86_64-w64-mingw32-windres}"
WORK="$(mktemp -d "${TMPDIR:-/tmp}/clawchat-windows.XXXXXX")"
trap 'rm -rf "$WORK"' EXIT
PAYLOAD="$WORK/app"

node "$ROOT/scripts/stage-release-icons.mjs" "$PAYLOAD/public/icons"

echo "→ 编译 Windows x64 启动器"
mkdir -p "$PAYLOAD/runtime/node_modules" "$PAYLOAD/windows" "$PAYLOAD/scripts"
(
  cd "$ROOT/windows"
  "$WINDOWS_WINDRES" -i launcher.rc -O coff -o "$WORK/launcher-icon.o"
)
"$WINDOWS_CC" -std=c11 -Wall -Wextra -Werror -Os -s -municode -mwindows \
  -o "$PAYLOAD/ClawChat.exe" "$ROOT/windows/launcher.c" "$WORK/launcher-icon.o"

"$WINDOWS_CC" -std=c11 -Wall -Wextra -Werror -Os -s -municode \
  -o "$WORK/remove-payload.exe" "$ROOT/windows/remove-payload.c"
"$WINDOWS_CC" -std=c11 -Wall -Wextra -Werror -Os -s -municode \
  -o "$WORK/refresh-pinned-icons.exe" "$ROOT/windows/refresh-pinned-icons.c" -lole32 -lshell32 -luuid

echo "→ 装入 Node.js 和 ClawChat"
unzip -q "$NODE_ARCHIVE" -d "$WORK"
NODE_DIST="$WORK/$NODE_NAME"
cp "$NODE_DIST/node.exe" "$NODE_DIST/LICENSE" "$NODE_DIST/npm.cmd" "$NODE_DIST/npx.cmd" "$PAYLOAD/runtime/"
cp -R "$NODE_DIST/node_modules/npm" "$PAYLOAD/runtime/node_modules/"
cp "$ROOT/server.js" "$ROOT/package.json" "$PAYLOAD/"
cp "$ROOT/windows/launch.js" "$ROOT/windows/restart.js" "$PAYLOAD/windows/"
cp "$ROOT/scripts/finish-release.mjs" "$PAYLOAD/scripts/"
for directory in lib integrations public; do
  rsync -r --exclude=.DS_Store --exclude='/fonts/anthropic-*.woff2' \
    --exclude='/icons/' --exclude='/app-icon.png' "$ROOT/$directory/" "$PAYLOAD/$directory/"
done
cp "$ROOT/public/favicon.png" "$PAYLOAD/public/app-icon.png"
cp "$ROOT/windows/ClawChat.ico" "$PAYLOAD/public/clawchat-pan.ico"
VERSION="$(node -p 'require(process.argv[1]).version' "$PAYLOAD/package.json")"
node -e 'console.log("windows-" + require("node:crypto").randomUUID())' > "$PAYLOAD/windows/bundle-id.txt"

echo "→ 生成 Windows 安装程序"
"$MAKENSIS" -V3 -WX -INPUTCHARSET UTF8 "-DVERSION=$VERSION" \
  "-DPAYLOAD=$PAYLOAD" "-DREMOVE_PAYLOAD=$WORK/remove-payload.exe" "-DREFRESH_ICONS=$WORK/refresh-pinned-icons.exe" \
  "-DOUTPUT=$WORK/ClawChat-Setup.exe" "$ROOT/windows/setup.nsi"
mv -n "$WORK/ClawChat-Setup.exe" "$OUTPUT"
[ ! -e "$WORK/ClawChat-Setup.exe" ] || { echo "目标文件已存在，安装包未覆盖" >&2; exit 1; }
echo "✓ 已生成 $OUTPUT"
