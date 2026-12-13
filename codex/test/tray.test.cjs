const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const { EventEmitter } = require('node:events')
const { createTray } = require('../tray.cjs')

test('Windows tray uses the packaged ICO and restores the companion without macOS methods', () => {
  let toggles = 0
  class Tray extends EventEmitter {
    constructor(file) {
      super()
      const icon = fs.readFileSync(file)
      assert.equal(icon.readUInt32LE(0), 0x00010000)
      assert.ok(icon.readUInt16LE(4) >= 1)
    }
  }
  const tray = createTray({ Tray }, () => toggles++, 'win32')
  tray.emit('click')
  tray.emit('click')
  assert.equal(toggles, 2)
})

test('macOS uses the whale menu and does not toggle visibility on menu open', () => {
  class Tray extends EventEmitter {
    setTitle(title) { this.title = title }
  }
  const tray = createTray({ Tray, nativeImage: { createEmpty() {} } }, assert.fail, 'darwin')
  assert.equal(tray.title, '🐳')
  tray.emit('click')
})
