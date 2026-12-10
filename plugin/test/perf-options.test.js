import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter, once } from 'node:events'
import { connect } from 'node:net'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { createRequire } from 'node:module'
import { createFramePacer, targetFpsFor } from '../../character/frame-pacing.ts'
import { computeDownscaleSize, computeRenderResolution, destroyDownscaledTextures } from '../../character/texture-downscale.ts'
import { createPetLink } from '../../character/pet-link.ts'
import { createLogger } from '../../character/log.ts'
import { createPetManager } from '../pet-host.js'
import { createMutterWorker } from '../mutter-worker.js'
import { Config, readLive } from '../host.js'
import { PERF_DEFAULTS, PERF_ECO_PRESET, NATIVE_MODES, NATIVE_DEFAULTS } from '../../shared/settings.js'

const require = createRequire(import.meta.url)
const { normalizePerf, perfBootKey, perfBoot } = require('../../pet/perf.cjs')

const flush = () => new Promise((resolve) => setImmediate(resolve))
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

test('성능·절약 기본값은 0.10.2 호환이며, 절약 프리셋은 모든 항목에 대해 유효한 값을 가진다', () => {
  assert.deepEqual(Object.keys(PERF_DEFAULTS).sort(), Object.keys(PERF_ECO_PRESET).sort())
  assert.equal(PERF_DEFAULTS.perfPetPrewarm, true)
  assert.equal(PERF_DEFAULTS.perfPetIdleExitMinutes, 0)
  assert.equal(PERF_DEFAULTS.perfTextureQuality, 'original')
  assert.equal(PERF_DEFAULTS.perfRenderScale, 'sharp')
  assert.equal(PERF_DEFAULTS.perfFpsMode, 'unlimited')
  assert.equal(PERF_DEFAULTS.perfMutterIdleMinutes, 0)

  const parsed = Config({})
  for (const [key, value] of Object.entries(PERF_DEFAULTS)) {
    assert.equal(typeof parsed[key]?.get, 'function', `Config.${key}는 volatile이어야 한다`)
    assert.equal(readLive(parsed[key]), value, `Config 기본값 ${key}`)
  }
  const parsedEco = Config(PERF_ECO_PRESET)
  for (const [key, value] of Object.entries(PERF_ECO_PRESET)) {
    assert.equal(readLive(parsedEco[key]), value, `Config 절약값 ${key}`)
  }

  // Option 1 네이티브 설정 기본값은 auto/false이며, 성능·절약 프리셋과는 분리된다
  assert.deepEqual(NATIVE_MODES.map((m) => m.key), ['auto', 'on', 'off'])
  assert.deepEqual(NATIVE_DEFAULTS, { nativeMutter: 'auto', nativePet: 'auto', nativeMacosTest: false })
  for (const key of Object.keys(NATIVE_DEFAULTS)) {
    assert.equal(key in PERF_DEFAULTS, false, `PERF_DEFAULTS에 ${key}가 섞이면 안 된다`)
    assert.equal(key in PERF_ECO_PRESET, false, `PERF_ECO_PRESET에 ${key}가 섞이면 안 된다`)
    assert.equal(typeof parsed[key]?.get, 'function', `Config.${key}는 volatile이어야 한다`)
    assert.equal(readLive(parsed[key]), NATIVE_DEFAULTS[key], `Config 기본값 ${key}`)
  }
})

test('적응형 FPS 페이서: unlimited는 매 프레임, 144Hz에서도 adaptive 대기 30fps·활성 60fps에 수렴한다', () => {
  assert.equal(targetFpsFor('unlimited', false), 0)
  assert.equal(targetFpsFor('adaptive', false), 30)
  assert.equal(targetFpsFor('adaptive', true), 60)
  assert.equal(targetFpsFor('eco30', true), 30)

  const pacer = createFramePacer()
  // 144Hz 1초간 시뮬레이션 (144프레임)
  const step144 = 1000 / 144
  let unlimitedCount = 0
  for (let i = 0; i < 144; i++) if (pacer.shouldRender(i * step144, 'unlimited', false)) unlimitedCount++
  assert.equal(unlimitedCount, 144)

  pacer.reset()
  let idleCount = 0
  for (let i = 0; i < 144; i++) if (pacer.shouldRender(i * step144, 'adaptive', false)) idleCount++
  assert.ok(idleCount >= 28 && idleCount <= 32, `144Hz 대기 30fps 기대, 실제 ${idleCount}`)

  pacer.reset()
  let activeCount = 0
  for (let i = 0; i < 144; i++) if (pacer.shouldRender(i * step144, 'adaptive', true)) activeCount++
  assert.ok(activeCount >= 57 && activeCount <= 63, `144Hz 활성 60fps 기대, 실제 ${activeCount}`)
})

test('Live2D 텍스처 축소 크기와 캔버스 절대 픽셀 예산 상한 계산', () => {
  // original은 절대 축소하지 않음
  assert.equal(computeDownscaleSize(4096, 4096, 'original'), null)
  // balanced (최대 2048px): 4K 텍스처 3장만 축소, 2K는 유지
  assert.deepEqual(computeDownscaleSize(4096, 4096, 'balanced'), { width: 2048, height: 2048 })
  assert.deepEqual(computeDownscaleSize(2048, 4096, 'balanced'), { width: 1024, height: 2048 })
  assert.equal(computeDownscaleSize(2048, 2048, 'balanced'), null)
  // eco (0.5× + 최대 2048px)
  assert.deepEqual(computeDownscaleSize(4096, 4096, 'eco'), { width: 2048, height: 2048 })
  assert.deepEqual(computeDownscaleSize(2048, 2048, 'eco'), { width: 1024, height: 1024 })

  // sharp(기본)은 0.10.2와 동일한 dpr * 1.5 * max(1, k)
  assert.equal(computeRenderResolution(2, 3.3, 300, 300, 'sharp'), 2 * 1.5 * 3.3)
  // balanced(최대 1024px) / eco(최대 720px): 펫 3.3× × DPR 2에서도 픽셀 예산 초과 불가
  assert.ok(computeRenderResolution(2, 3.3, 300, 300, 'balanced') * 300 <= 1024 + 1e-6)
  assert.ok(computeRenderResolution(2, 3.3, 300, 300, 'eco') * 300 <= 720 + 1e-6)

  // 정리 루틴이 생성된 텍스처와 캔버스를 모두 비운다
  let destroyed = 0
  const canvas = { width: 2048, height: 2048 }
  const created = { textures: [{ destroy(base) { if (base) destroyed++ } }], canvases: [canvas] }
  destroyDownscaledTextures(created)
  assert.equal(destroyed, 1)
  assert.equal(canvas.width, 0)
  assert.equal(canvas.height, 0)
  assert.equal(created.textures.length, 0)
  assert.equal(created.canvases.length, 0)
})

test('pet/perf.cjs: 텍스처 품질 변경만 부트 키를 바꾸고 FPS/해상도는 재로딩하지 않는다', () => {
  const a = normalizePerf({ textureQuality: 'balanced', renderScale: 'balanced', fpsMode: 'adaptive' })
  const b = normalizePerf({ textureQuality: 'balanced', renderScale: 'eco', fpsMode: 'eco30' })
  const c = normalizePerf({ textureQuality: 'original', renderScale: 'balanced', fpsMode: 'adaptive' })
  assert.equal(perfBootKey(a), perfBootKey(b))
  assert.notEqual(perfBootKey(a), perfBootKey(c))
  assert.deepEqual(perfBoot(normalizePerf(null)), { textureQuality: 'original', renderScale: 'sharp', fpsMode: 'unlimited' })
})

test('pet-link: prewarm=false면 5초 후 자동 warm을 건너뛰고, reason:idle 종료는 경고하지 않는다', async () => {
  const posts = [], timers = [], warnings = []
  const logger = createLogger({ warn: (...args) => warnings.push(args.join(' ')) })
  const link = createPetLink({
    url: '/pet/',
    fetch: async (url, init) => {
      if (url.endsWith('poll')) return { ok: true, json: async () => ({ supported: true, state: 'none', events: [{ type: 'closed', code: 1, reason: 'idle' }] }) }
      posts.push([url.slice('/pet/'.length), JSON.parse(init.body)])
      return { ok: true, json: async () => ({ state: 'starting' }) }
    },
    setTimeout: (fn, ms) => { timers.push([fn, ms]); return timers.length },
    setInterval: () => 1,
    requestAnimationFrame: () => 1,
    onUse() {}, onEnter() {}, onLeave() {}, onConfig() {},
    snapshot: () => [], dragMessages: () => [],
    dockState: () => ({ dock: { k: 1, x: 0, y: 0 }, outfit: {}, perf: { renderScale: 'balanced', fpsMode: 'adaptive' } }),
    perf: () => ({ textureQuality: 'balanced', renderScale: 'balanced', fpsMode: 'adaptive' }),
    prewarm: () => false,
    dragKey: () => '', voice: () => null, idle: () => true, hidden: () => false,
    openPose: () => ({ k: 1, x: 10, y: 20 }),
    log: logger,
  })
  link.start()
  await flush()
  // 5초 warmUp 타이머 실행 → prewarm=false라 POST warm이 발생하면 안 됨
  for (const [fn] of timers.splice(0)) fn()
  await flush()
  assert.equal(posts.length, 0, 'prewarm=false면 warm POST가 없어야 한다')
  assert.equal(warnings.length, 0, 'reason:idle 종료는 비정상 종료 경고를 내지 않는다')

  // 수동 toggle로 열 때는 perf 부트 설정이 open 본문에 포함된다
  link.toggle()
  await flush()
  assert.equal(posts[0][0], 'open')
  assert.deepEqual(posts[0][1].perf, { textureQuality: 'balanced', renderScale: 'balanced', fpsMode: 'adaptive' })
})

test('pet-host: 숨김 유휴 시간 경과 시 quit→kill 및 reason:idle 종료, 비기본 perf는 avatar보다 먼저 전송', { timeout: 5000 }, async () => {
  let launch
  const platform = process.platform === 'win32' ? 'win32' : 'darwin'
  const pet = createPetManager({
    assets: 'A', platform, exe: platform === 'win32' ? 'X.exe' : '/X.app/Contents/MacOS/X',
    perf: () => ({ textureQuality: 'balanced', renderScale: 'balanced', fpsMode: 'adaptive' }),
    idleExitMs: () => 60,
    quitGraceMs: 40,
    prepare: async () => 'stub',
    spawnImpl(_bin, args, opts) {
      const child = new EventEmitter()
      child.killed = false
      child.kill = () => { child.killed = true; child.emit('exit', 0, null) }
      launch = { args, opts, child }
      return child
    },
  })
  let sock
  try {
    await pet.open({ seq: 1 })
    const pipePath = launch.args.find((a) => a.startsWith('--dsc-pipe=')).slice(11)
    sock = connect(pipePath)
    sock.on('error', () => {})
    await once(sock, 'connect')
    const lines = []
    let buf = ''
    sock.setEncoding('utf8')
    sock.on('data', (chunk) => {
      buf += chunk
      for (let i; (i = buf.indexOf('\n')) >= 0;) {
        lines.push(JSON.parse(buf.slice(0, i)))
        buf = buf.slice(i + 1)
      }
    })
    sock.write(JSON.stringify({ type: 'auth', secret: launch.opts.env.DSC_PET_SECRET }) + '\n')
    sock.write(JSON.stringify({ type: 'ready' }) + '\n')
    for (let i = 0; i < 30 && lines.length < 3; i++) await delay(10)
    assert.deepEqual(lines.slice(0, 3).map((m) => m.type), ['perf', 'avatar', 'open'], '비기본 perf는 avatar보다 먼저 전송')
    // shown으로 올라가면 유휴 타이머가 취소돼야 함
    sock.write(JSON.stringify({ type: 'shown' }) + '\n')
    await delay(110)
    assert.equal(pet.status(false).state, 'shown', '보이는 동안에는 유휴 종료하지 않는다')
    // hidden으로 돌아가면 idleExitMs(60ms) 뒤 quit → quitGraceMs(40ms) 뒤 kill
    sock.write(JSON.stringify({ type: 'hidden' }) + '\n')
    for (let i = 0; i < 40 && pet.status(false).state !== 'none'; i++) await delay(15)
    assert.equal(pet.status(false).state, 'none')
    assert.ok(lines.some((m) => m.type === 'quit'), '종료 전 quit 메시지를 먼저 보낸다')
    const drained = pet.status(true).events
    const closed = drained.find((e) => e.type === 'closed')
    assert.equal(closed?.reason, 'idle')
  } finally {
    pet.dispose()
    sock?.destroy()
  }
})

test('mutter-worker: 유휴 시간 만료 시 워커 프로세스 종료 + onIdleUnload 호출 + 다음 요청에서 재기동', { timeout: 10000 }, async () => {
  const FAKE_ENGINE = `
export const getLlama = async () => ({
  loadModel: async () => ({ createContext: async () => ({ getSequence: () => ({}), dispose: async () => {} }), dispose: async () => {} }),
})
export class Llama3ChatWrapper {}
export class LlamaChatSession {
  setChatHistory() {}
  async prompt(text) { return 'PID ' + process.pid + ': ' + text + ' 확인해요' }
}
`
  const dir = await mkdtemp(join(tmpdir(), 'dsc-worker-idle-'))
  const engine = join(dir, 'engine.mjs')
  await writeFile(engine, FAKE_ENGINE)
  let unloaded = 0
  const worker = createMutterWorker({
    engineEntry: async () => pathToFileURL(engine).href,
    execPath: process.execPath,
    idleMs: 120,
    onIdleUnload: () => { unloaded++ },
  })
  try {
    const first = await worker.translate('m.gguf', 'hello')
    const pid1 = Number(first.match(/PID (\d+)/)?.[1])
    assert.ok(pid1 > 0 && pid1 !== process.pid)
    // 같은 값으로 setIdleMs를 다시 불러도 타이머가 리셋되지 않아야 함
    worker.setIdleMs(120)
    for (let i = 0; i < 40 && unloaded === 0; i++) await delay(20)
    assert.equal(unloaded, 1, '유휴 시간 뒤 onIdleUnload가 호출돼야 함')
    assert.deepEqual(worker.status(), { loaded: null, problem: null, idleUnloaded: true })
    await delay(150)
    assert.throws(() => process.kill(pid1, 0), '유휴 종료 후 이전 워커 프로세스가 살아 있으면 안 된다')
    // 다음 요청에서 새 워커 프로세스로 자동 재기동
    const second = await worker.translate('m.gguf', 'again')
    const pid2 = Number(second.match(/PID (\d+)/)?.[1])
    assert.ok(pid2 > 0 && pid2 !== pid1)
    assert.deepEqual(worker.status(), { loaded: 'm.gguf', problem: null })
  } finally {
    await worker.dispose()
    await rm(dir, { recursive: true, force: true })
  }
})

test('pet/main.cjs는 상시 fs.watchFile 폴링을 쓰지 않고 quit/perf 메시지를 처리한다', async () => {
  const main = await readFile(new URL('../../pet/main.cjs', import.meta.url), 'utf8')
  const code = main.replace(/\/\/[^\n]*/g, '')
  assert.doesNotMatch(code, /\bwatchFile\b/, '상시 2초 fs.watchFile 폴링은 제거돼야 한다')
  assert.match(code, /message\.type === 'perf'/)
  assert.match(code, /message\.type === 'quit'/)
})
