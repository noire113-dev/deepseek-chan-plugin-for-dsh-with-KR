// Translate host events to the original pet API. Keep the existing dictionary,
// gestures, expressions, motion timing and renderer in the upstream project.
const { text, tools } = require('../assets/dsc-lines.json')
const { active } = require('./activity.cjs')
const { OUTFIT_ITEMS, BODY_TYPES } = require('../pet/settings.cjs')
const allowed = new Set(OUTFIT_ITEMS.map(item => item.key))
function cleanOutfit(raw) {
  const clean = {}
  for (const key of allowed) clean[key] = raw?.[key] === true
  clean.bodyType = BODY_TYPES.some(body => body.key === raw?.bodyType) ? raw.bodyType : 'default'
  return clean
}

function commands(current, previous, showText = true) {
  const { state, tool } = current
  const list = []
  const say = (line, ms) => {
    if (line && showText) list.push(['say', [line, ms, false, 'reaction']])
  }
  const send = (fn, ...args) => list.push([fn, args])
  if (state === 'hello') {
    say(text.hello, 4800)
    send('play', 'sway', 2300)
  } else if (active(state)) {
    const started = !active(previous?.state)
    if (started) {
      send('setExp', 'loading', true)
      send('setMood', 'work')
      say(text.start, 2500)
      send('play', 'nod', 1300)
    } else if (state === 'working') {
      say(tools[tool] || (current.source === 'ChatGPT' ? '답변을 쓰고 있어요…' : '작업하고 있어요…'), 2400)
    }
  } else {
    send('setExp', 'loading', false)
    if (state === 'done') {
      send('flashExp', 'heart', 4000)
      send('flashExp', 'blush', 4000)
      say(text.done, 4000)
      send('setMood', 'idle')
      send('play', 'laugh', 1700)
    } else if (state === 'error') {
      send('flashExp', 'tears', 5000)
      send('flashExp', 'dizzy', 2500)
      say(text.error, 5000)
      send('setMood', 'sad', 5000)
      send('play', 'droop', 2000)
    } else {
      send('setMood', 'idle')
      if (active(previous?.state)) send('hush')
    }
  }
  return list
}
module.exports = { cleanOutfit, commands }
