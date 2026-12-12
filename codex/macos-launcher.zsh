# Source this from Codex_실행.command after staging the runtime.
# Do not replace a different app that happens to have the same Korean name.
install_chan_launcher() {
  local target="$HOME/Applications/딥시크짱.app"
  local contents="$target/Contents"
  if [[ -e "$target" || -L "$target" ]]; then
    if [[ -L "$target" || "$(/usr/bin/plutil -extract CFBundleIdentifier raw "$contents/Info.plist" 2>/dev/null)" != kr.novatuna.DeepSeekChanCodex ]]; then
      echo '같은 이름의 다른 앱이 있어 바로가기 생성을 건너뜁니다.'
      return 0
    fi
  fi
  /bin/mkdir -p "$contents/MacOS" "$contents/Resources"
  /bin/cat > "$contents/Info.plist" <<'PLIST'
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>CFBundleExecutable</key><string>Launch</string>
  <key>CFBundleIdentifier</key><string>kr.novatuna.DeepSeekChanCodex</string>
  <key>CFBundleIconFile</key><string>Pet.icns</string>
  <key>CFBundleName</key><string>딥시크짱</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleShortVersionString</key><string>1.0.1</string>
  <key>CFBundleVersion</key><string>1</string>
  <key>LSUIElement</key><true/>
  <key>LSArchitecturePriority</key><array><string>arm64</string><string>x86_64</string></array>
</dict></plist>
PLIST
  /usr/bin/sips -s format icns "$PWD/assets/app-icon.ico" --out "$contents/Resources/Pet.icns" >/dev/null || true
  /bin/cp "$PWD/Codex_실행.command" "$run/Codex_실행.command"
  /bin/cat > "$contents/MacOS/Launch" <<'LAUNCH'
#!/bin/zsh
exec /bin/zsh "$HOME/Library/Application Support/DeepSeekChan Codex/runtime/Codex_실행.command" --installed
LAUNCH
  /bin/chmod 700 "$contents/MacOS/Launch"
}
