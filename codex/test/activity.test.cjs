const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { DatabaseSync } = require('node:sqlite')
const { Activity, selectActivity } = require('../activity.cjs')
const { cleanOutfit, commands } = require('../reactions.cjs')
const now = 1800000000000
const run = { status: 'inProgress', started_at: now / 1000 - 20, created_at_ms: now - 500, item_type: 'webSearch' }
const done = { status: 'completed', completed_at: now / 1000 - 1 }
const select = (rows = [], web = null) => selectActivity(rows, web, now)
test('recent tool metadata, stale activity, short and interrupted turns', () => {
  assert.equal(select([run]).tool, '웹 검색')
  assert.equal(select([{ ...run, created_at_ms: now - 5001 }]).state, 'thinking')
  assert.equal(select([{ status: 'inProgress', started_at: now / 1000 - 3600 }]).state, 'idle')
  assert.equal(select([done]).state, 'done')
  assert.equal(select([{ ...done, status: 'interrupted' }]).state, 'idle')
  assert.equal(select([{ ...done, status: 'failed' }]).state, 'error')
  assert.equal(select([run, done]).state, 'done')
  assert.equal(select([{ ...run, started_at: now / 1000 }, done]).state, 'working')
})
test('only allowlisted, fresh browser states are merged', () => {
  assert.equal(select([run], { at: now, state: 'working' }).source, 'ChatGPT')
  assert.equal(select([], { at: now - 12001, state: 'thinking' }).state, 'idle')
  assert.equal(select([run], { at: now, state: 'custom' }).source, 'Codex')
  assert.equal(select([], { at: now, state: 'error' }).state, 'error')
  assert.equal(select([], { at: now + 60000, state: 'error' }).state, 'idle')
})
test('read-only connection filters child turns and does not need any text columns', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'chan-db-'))
  const file = path.join(dir, 'thread_history_1.sqlite')
  const db = new DatabaseSync(file)
  const reader = new Activity({ home: dir, dataDir: dir, clock: () => now })
  t.after(() => { reader.close(); db.close(); fs.rmSync(dir, { recursive: true, force: true }) })
  db.exec(`
    CREATE TABLE thread_turns(thread_id, turn_id, root_turn_id, status, started_at, completed_at);
    CREATE TABLE thread_items(thread_id, turn_id, rollout_ordinal, item_type, created_at_ms, completed_at_ms);
    INSERT INTO thread_turns VALUES ('a','b','b','inProgress',1799999990,NULL),
                                    ('c','d','b','completed',1799999991,1799999999);
    INSERT INTO thread_items VALUES ('a','b',1,'fileChange',1799999999800,NULL);
  `)
  assert.equal(reader.poll().tool, '편집')
  assert.throws(() => reader.db.exec('DELETE FROM thread_turns'), /readonly/)
  db.exec("UPDATE thread_turns SET status='completed',completed_at=1800000000 WHERE thread_id='a'")
  assert.equal(reader.poll().state, 'done')
  fs.writeFileSync(path.join(dir, 'web-state.json'), 'invalid')
  assert.equal(reader.poll().state, 'done')
})
test('missing profile does not create a database and a valid relay still works', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'chan-web-'))
  const reader = new Activity({ home: dir, dataDir: dir })
  t.after(() => { reader.close(); fs.rmSync(dir, { recursive: true, force: true }) })
  assert.equal(reader.poll().state, 'idle')
  assert.deepEqual(fs.readdirSync(dir), [])
  fs.writeFileSync(path.join(dir, 'web-state.json'), JSON.stringify({ at: Date.now(), state: 'thinking' }))
  assert.equal(reader.poll().source, 'ChatGPT')
  assert.equal(reader.connected, false)
})
test('outfit and reaction filters, silent mode and active handoff', () => {
  const safe = cleanOutfit({ glasses: true, unknown: 'test', bodyType: 'bad' })
  assert.equal(safe.glasses, true)
  assert.equal(safe.unknown, undefined)
  assert.equal(safe.bodyType, 'default')
  assert.ok(commands(select([done]), select([run])).some(([fn]) => fn === 'say'))
  assert.ok(!commands(select([done]), select([run]), false).some(([fn]) => fn === 'say'))
  assert.ok(!commands(select([run]), select([run])).some(([fn]) => fn === 'play'))
})
test('overlapping web heartbeats and local tool events do not replay the greeting', () => {
  const web = select([run], { state: 'working', at: now - 3500 })
  assert.equal(web.source, 'ChatGPT')
  assert.ok(!commands(web, select([run])).some(([fn]) => fn === 'play'))
  assert.equal(select([run], { state: 'done', at: now - 100 }).state, 'done')
  assert.equal(select([run], { state: 'done', at: now - 5100 }).source, 'Codex')
})
