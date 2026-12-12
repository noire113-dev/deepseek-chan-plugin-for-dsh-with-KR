#!/bin/zsh
# macOS launcher. No npm install, CLIProxyAPI, login items or Codex config changes.
set -euo pipefail
umask 077
unset ELECTRON_RUN_AS_NODE NODE_OPTIONS NODE_PATH
cd -- "${0:A:h}"
version=45.7.0
# Finder can start a shell-based launcher under Rosetta. Detect the hardware.
machine=$(/usr/bin/uname -m)
if [[ "$(/usr/sbin/sysctl -n hw.optional.arm64 2>/dev/null || true)" == 1 ]]; then machine=arm64; fi
case "$machine" in
  arm64) arch=arm64; sha=6ccded869a1211225ae94258a0988429fe02aedbdafd979e09fb91c9445a01b3 ;;
  x86_64) arch=x64; sha=1c1610dd4f2176690ad8b89a4db62f1beef155c05db372bd5c5c4493f5bc3091 ;;
  *) echo 'macOS Apple Silicon 또는 Intel 환경에서 실행해 주세요.' >&2; exit 1 ;;
esac
base="$HOME/Library/Caches/DeepSeekChan Codex"
cache="$base/$version-$arch"
electron="$cache/Electron.app/Contents/MacOS/Electron"
if [[ ! -f "$PWD/assets/model/model.moc3" || ! -f "$PWD/codex/host.cjs" ]]; then
  echo '저장소 전체를 내려받은 뒤 그 안에서 실행해 주세요.' >&2
  exit 1
fi
if [[ -e "$cache" && ! -x "$electron" ]]; then
  echo "Electron 캐시가 불완전해요. 이 폴더를 다른 곳으로 옮기고 다시 실행하세요. $cache" >&2
  exit 1
fi
if [[ ! -x "$electron" ]]; then
  echo '첫 실행에 필요한 Electron을 준비하고 있어요. 약 120MB입니다.'
  /bin/mkdir -p "$base"
  tmp=$(/usr/bin/mktemp -d "$base/get.XXXXXXXX")
  trap '/bin/rm -rf -- "$tmp"' EXIT
  /usr/bin/curl --proto '=https' --proto-redir '=https' --connect-timeout 15 --max-time 600 -fSL --retry 2 \
    "https://github.com/electron/electron/releases/download/v$version/electron-v$version-darwin-$arch.zip" -o "$tmp/runtime.zip"
  actual=$(/usr/bin/shasum -a 256 "$tmp/runtime.zip" | /usr/bin/cut -d' ' -f1)
  if [[ "$actual" != "$sha" ]]; then
    echo '다운로드 검증 실패. 실행을 중단했습니다.' >&2
    exit 1
  fi
  /usr/bin/ditto -x -k "$tmp/runtime.zip" "$tmp/unpacked"
  if [[ ! -e "$cache" ]]; then /bin/mv "$tmp/unpacked" "$cache"; fi
  /bin/rm -rf -- "$tmp"
  trap - EXIT
fi
if [[ "${1:-}" == --test ]]; then
  test_dir=$(/usr/bin/mktemp -d "${TMPDIR:-/tmp}/chan-test.XXXXXXXX")
  trap '/bin/rm -r -- "$test_dir"' EXIT
  DSC_SMOKE_TEMP="$test_dir" "$electron" "$PWD/pet" --codex-companion --codex-smoke
  exit $?
fi
if [[ "${1:-}" == --foreground ]]; then
  exec "$electron" "$PWD/pet" --codex-companion
fi
# Keep the small host and existing plugin runtime together outside Documents.
# Electron only needs the plugin, never the rest of the user's Documents folder.
support="$HOME/Library/Application Support/DeepSeekChan Codex"
run="$support/runtime"
if [[ "${1:-}" == --installed ]]; then
  exec /usr/bin/open -gn "$cache/Electron.app" --args "$run/pet" --codex-companion
fi
/bin/mkdir -p "$run/codex"
for part in pet assets; do
  /usr/bin/ditto "$PWD/$part" "$run/$part"
done
/bin/cp "$PWD"/codex/{activity,host,reactions,tray}.cjs "$run/codex/"
/bin/cp "$PWD"/{NOTICE.md,LICENSE} "$run/"
source "$PWD/codex/macos-launcher.zsh"
install_chan_launcher
/usr/bin/open -gn "$cache/Electron.app" --args "$run/pet" --codex-companion
echo '딥시크짱을 불렀어요! 메뉴 막대 🐳에서 숨기거나 종료할 수 있어요.'
