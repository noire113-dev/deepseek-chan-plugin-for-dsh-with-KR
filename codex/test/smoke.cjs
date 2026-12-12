// Full Electron smoke check on a throwaway profile. Never open the user's DB.
const assert = require('node:assert/strict')
const { DatabaseSync } = require('node:sqlite')
const path = require('node:path')
const fs = require('node:fs')
const { setTimeout: delay } = require('node:timers/promises')
const { text } = require('../../assets/dsc-lines.json')
async function until(check, label, ms = 8000) {
  const end = Date.now() + ms
  while (Date.now() < end) {
    if (await check()) return
    await delay(100)
  }
  throw new Error('Timeout: ' + label)
}

module.exports = async ({ app, win, activity, dataDir, show, hide, poll, status }) => {
  try {
    const db = new DatabaseSync(path.join(dataDir, 'thread_history_1.sqlite'))
    db.exec(`
      CREATE TABLE thread_turns(thread_id, turn_id, root_turn_id, status, started_at, completed_at);
      CREATE TABLE thread_items(thread_id, turn_id, rollout_ordinal, item_type, created_at_ms, completed_at_ms);
      INSERT INTO thread_turns VALUES ('a','b',NULL,'inProgress',unixepoch(),NULL);
    `)
    const bubble = () => win.webContents.executeJavaScript('window.__dsc?.bubble()')
    await until(() => status().visible && win.isVisible(), 'visible', 40000)
    await until(async () => await bubble() === text.hello, 'greeting')
    await delay(650)
    const captured = await win.webContents.capturePage()
    const pixels = captured.toBitmap()
    let visible = 0
    for (let i = 3; i < pixels.length; i += 4) if (pixels[i] > 80) visible++
    assert.ok(visible > 4000 && visible < pixels.length / 5, 'visible subject on transparent canvas')
    const scale = await win.webContents.executeJavaScript('window.__dsc.scale()')
    assert.ok(scale.pet && scale.canvasCss > 90)
    console.log('PASS visible, transparent, greeting', visible, 'pixels', JSON.stringify(scale), JSON.stringify(win.getBounds()))
    await until(async () => status().current === 'thinking' && await bubble() === text.start, 'running')
    assert.ok(activity.connected)
    db.exec("INSERT INTO thread_items VALUES ('a','b',1,'fileChange',unixepoch()*1000,NULL)")
    poll()
    await until(() => status().current === 'working', 'tool')
    db.exec("UPDATE thread_turns SET status='completed',completed_at=unixepoch()")
    poll()
    await until(async () => await bubble() === text.done, 'done')
    db.exec("UPDATE thread_turns SET status='failed',completed_at=unixepoch()")
    poll()
    await until(async () => await bubble() === text.error, 'error')
    db.exec("UPDATE thread_turns SET status='interrupted'")
    const relay = state => {
      fs.writeFileSync(path.join(dataDir, 'web-state.json'), JSON.stringify({ state, at: Date.now() }))
      poll()
    }
    relay('thinking')
    await until(async () => await bubble() === text.start, 'web start')
    relay('done')
    await until(async () => await bubble() === text.done, 'web result')
    console.log('PASS local web-state file to pet')
    hide()
    await until(() => !win.isVisible(), 'hidden')
    show()
    await until(() => win.isVisible(), 'shown again')
    console.log('PASS thinking, tool, done, error, hide, restore')
    db.close()
    activity.close()
    app.quit()
  } catch (err) { console.error(err); app.exit(1) }
}
