// Only turn status, timestamps and the latest item type leave SQLite.
// Names, prompts, responses, tool parameters and model-provider settings are never queried.
const fs = require('node:fs')
const path = require('node:path')
const os = require('node:os')

const QUERY = `
  SELECT r.status, r.started_at, r.completed_at,
         i.item_type, i.created_at_ms, i.completed_at_ms
  FROM thread_turns AS r
  LEFT JOIN thread_items AS i ON i.rowid = (
    SELECT t.rowid FROM thread_items AS t
    WHERE t.thread_id = r.thread_id AND t.turn_id = r.turn_id
    ORDER BY t.rollout_ordinal DESC LIMIT 1
  )
  WHERE (r.root_turn_id = r.turn_id OR r.root_turn_id IS NULL)
    AND (r.status = 'inProgress' OR r.completed_at >= ?)
`
const tools = new Map([
  ['commandExecution', '명령 실행'], ['fileChange', '편집'], ['webSearch', '웹 검색'],
  ['subAgentActivity', '하위 에이전트 만들기'], ['mcpToolCall', '워크플로 실행'],
  ['dynamicToolCall', '워크플로 실행'], ['imageGeneration', '그림 작업'],
])
const active = state => state === 'thinking' || state === 'working'
const latestTime = row => Math.max(row.started_at * 1000 || 0, row.created_at_ms || 0, row.completed_at_ms || 0)

function selectActivity(rows, web, now) {
  const live = [], finished = []
  for (const row of rows) {
    const at = latestTime(row)
    if (row.status === 'inProgress' && at > now - 20 * 60_000 && at <= now + 1000) {
      const tool = at > now - 4800 && tools.get(row.item_type)
      live.push({ source: 'Codex', state: tool ? 'working' : 'thinking', tool: tool || '', at, start: (row.started_at || 0) * 1000 })
    } else if (row.completed_at && ['completed', 'failed'].includes(row.status)) {
      const end = row.completed_at * 1000
      if (end > now - 5400 && end <= now + 1000) {
        finished.push({ source: 'Codex', state: row.status === 'completed' ? 'done' : 'error', at: end })
      }
    }
  }
  if (web && Number.isSafeInteger(web.at) && web.at <= now + 1000) {
    const { state, at } = web
    if (state === 'hello' && at > now - 3800) return { source: 'ChatGPT', state, at }
    // While Chrome is streaming, its heartbeat must not alternate with every
    // Codex item. Resume the most recent local job after the web result.
    if (active(state) && at > now - 12_000) return { source: 'ChatGPT', state, tool: '', at }
    if ((state === 'done' || state === 'error') && at > now - 5000) finished.push({ source: 'ChatGPT', state, at })
  }
  const newest = list => list.sort((a, b) => b.at - a.at)[0]
  const liveJob = newest(live), result = newest(finished)
  // Even if other chats are busy, acknowledge a just-completed turn briefly.
  if (result && (!liveJob || (result.at > liveJob.start && result.at > now - 3600))) return result
  return liveJob || { state: 'idle', source: '', at: 0 }
}

class Activity {
  constructor({ dataDir, home = process.env.CODEX_HOME || path.join(os.homedir(), '.codex'), clock = Date.now }) {
    this.dbPath = path.join(home, 'thread_history_1.sqlite')
    this.webPath = path.join(dataDir, 'web-state.json')
    this.clock = clock
    this.retry = 0
    this.connected = false
  }
  close() {
    try { this.db?.close() } catch { /* safe if already closed */ }
    this.db = this.query = null
    this.connected = false
  }
  poll() {
    const now = this.clock()
    let rows = [], web = null
    if (now >= this.retry) {
      try {
        const stat = fs.statSync(this.dbPath)
        if (!this.db || this.inode !== stat.ino) {
          this.close()
          const { DatabaseSync } = require('node:sqlite')
          this.db = new DatabaseSync(this.dbPath, { readOnly: true, allowExtension: false, timeout: 40 })
          this.db.exec('PRAGMA query_only=ON; PRAGMA trusted_schema=OFF')
          this.query = this.db.prepare(QUERY)
          this.inode = stat.ino
        }
        rows = this.query.all(Math.floor(now / 1000) - 6)
        this.connected = true
        this.last = { rows, at: now }
      } catch {
        this.close()
        this.retry = now + 4000
      }
    }
    if (!this.connected && this.last && now - this.last.at < 6000) rows = this.last.rows
    try {
      const st = fs.lstatSync(this.webPath)
      if (st.isFile() && st.size <= 512 && st.mtimeMs > now - 13_000) {
        web = JSON.parse(fs.readFileSync(this.webPath, 'utf8'))
      }
    } catch { /* Chrome relay is optional. */ }
    return selectActivity(rows, web, now)
  }
}
module.exports = { Activity, selectActivity, active }
