#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "$0")/.." && pwd)"
WEB_DIR="$ROOT_DIR/web"
XCODE_PROJ="$ROOT_DIR/xcode-proj/OneTab Local/OneTab Local.xcodeproj"
EXT_RES_DIR="$ROOT_DIR/xcode-proj/OneTab Local/OneTab Local Extension/Resources"
BUILD_DIR="$ROOT_DIR/build-out"
INSTALL_APP="$HOME/Applications/OneTab Local.app"
LSREGISTER="/System/Library/Frameworks/CoreServices.framework/Versions/Current/Frameworks/LaunchServices.framework/Versions/Current/Support/lsregister"

ADHOC=0
if [[ "${1:-}" == "--adhoc" ]]; then
  ADHOC=1
fi

SIGNING_FILE="$ROOT_DIR/.signing.local"
if [[ -z "${DEVELOPMENT_TEAM:-}" && -f "$SIGNING_FILE" ]]; then
  DEVELOPMENT_TEAM="$(grep -E '^DEVELOPMENT_TEAM=' "$SIGNING_FILE" | head -n 1 | cut -d'=' -f2- | tr -d '[:space:]"'\''')"
fi

echo "==> 1. 校验 Web Extension 资源语法"
python3 -c 'import json, sys; json.load(open(sys.argv[1]))' "$WEB_DIR/manifest.json"
if command -v node >/dev/null 2>&1; then
  node --check "$WEB_DIR/background.js"
  node --check "$WEB_DIR/onetab.js"
  node --check "$WEB_DIR/popup.js"
  echo "==> 1.5 运行自动化回归测试"
  node "$ROOT_DIR/tests/run-tests.js"
fi

echo "==> 2. 同步 web/ 到 Xcode Extension Resources"
mkdir -p "$EXT_RES_DIR"
rsync -a --delete "$WEB_DIR/" "$EXT_RES_DIR/"

echo "==> 3. 编译 Release 版 OneTab Local.app"
rm -rf "$BUILD_DIR"
if [[ "$ADHOC" -eq 1 ]]; then
  xcodebuild \
    -project "$XCODE_PROJ" \
    -scheme "OneTab Local" \
    -configuration Release \
    -derivedDataPath "$BUILD_DIR" \
    CODE_SIGN_IDENTITY="-" \
    DEVELOPMENT_TEAM="" \
    CODE_SIGN_STYLE=Manual \
    PROVISIONING_PROFILE_SPECIFIER="" \
    build | tail -n 10
else
  TEAM_ARGS=()
  if [[ -n "${DEVELOPMENT_TEAM:-}" ]]; then
    TEAM_ARGS=(DEVELOPMENT_TEAM="$DEVELOPMENT_TEAM")
  fi
  xcodebuild \
    -project "$XCODE_PROJ" \
    -scheme "OneTab Local" \
    -configuration Release \
    -derivedDataPath "$BUILD_DIR" \
    -allowProvisioningUpdates \
    "${TEAM_ARGS[@]}" \
    build | tail -n 10
fi

BUILT_APP="$BUILD_DIR/Build/Products/Release/OneTab Local.app"
if [[ ! -d "$BUILT_APP" ]]; then
  echo "ERROR: 编译产物不存在: $BUILT_APP" >&2
  exit 1
fi

echo "==> 4. 安装到 $INSTALL_APP 并清理临时注册"
mkdir -p "$HOME/Applications"
rm -rf "$INSTALL_APP"
ditto "$BUILT_APP" "$INSTALL_APP"

pluginkit -r "$BUILT_APP/Contents/PlugIns/OneTab Local Extension.appex" 2>/dev/null || true
"$LSREGISTER" -u "$BUILT_APP" 2>/dev/null || true
rm -rf "$BUILD_DIR"

"$LSREGISTER" -f -R -trusted "$INSTALL_APP"
pluginkit -a "$INSTALL_APP/Contents/PlugIns/OneTab Local Extension.appex"

echo "==> 5. 校验签名与 PlugInKit 注册"
codesign --verify --deep --strict "$INSTALL_APP"
codesign -dvv "$INSTALL_APP/Contents/PlugIns/OneTab Local Extension.appex" 2>&1 | grep -E "Identifier=|Authority=|TeamIdentifier=" || true
pluginkit -m -v -D | grep -i "OneTab" || true
echo "Done: 已更新安装 $INSTALL_APP"
