const path = require('node:path')

// macOS supports text in its menu bar. Windows requires a real icon.
function createTray({ Tray, nativeImage }, toggle, platform = process.platform) {
  if (platform === 'darwin') {
    const tray = new Tray(nativeImage.createEmpty())
    tray.setTitle('🐳')
    return tray
  }
  const tray = new Tray(path.join(__dirname, '..', 'assets', 'app-icon.ico'))
  tray.on('click', toggle)
  return tray
}

module.exports = { createTray }
