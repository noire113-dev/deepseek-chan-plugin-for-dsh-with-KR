import test from 'node:test'
import assert from 'node:assert/strict'
import { fork, spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { createMutterWorker, classifyNativeExit, formatNativeMutter } from '../mutter-worker.js'
import { MUTTER_KO_PATH } from '../mutter-ko.js'
import { createNativeRuntime } from '../native-runtime.js'
import { apply as hostApply, Config, readLive, STATUS_PATH } from '../host.js'
import { NATIVE_DEFAULTS, NATIVE_MODES, PERF_DEFAULTS } from '../../shared/settings.js'

const REAL_DSC_HELPER = 'D:\\t-helper\\release\\dsc-helper.exe'

const FAKE_LEGACY_ENGINE = `
export const getLlama = async () => ({
  loadModel: async ({ modelPath }) => {
    if (modelPath.includes('missing')) throw new Error('no such file')
    return { createContext: async () => ({ getSequence: () => ({}), dispose: async () => {} }), dispose: async () => {} }
  },
})
export class Llama3ChatWrapper {}
export class LlamaChatSession {
  setChatHistory() {}
  async prompt(text) { return '레거시 ' + process.pid + ': ' + text + ' 확인해요' }
}
`

/**
 * 실제 dsc-helper JSON-line 프로토콜을 흉내 내는 Node mock 스크립트.
 * env.MOCK_MODE로 hello 불일치·불법 명령어 크래시·abort 지연을 제어한다.
 */
const MOCK_NATIVE_HELPER_SCRIPT = `
import readline from 'node:readline'

const mode = process.env.MOCK_MODE || 'ok'
const write = (obj) => process.stdout.write(JSON.stringify(obj) + '\\n')

if (mode === 'bad-protocol') {
  write({ type: 'hello', protocol: 99, version: '0.11.1' })
} else if (mode === 'bad-json') {
  process.stdout.write('NOT-JSON-HELLO\\n')
} else if (mode === 'crash-early') {
  process.exit(0xC000001D)
} else if (mode !== 'hang-hello') {
  write({ type: 'hello', protocol: 1, version: '0.11.1' })
}

let abortedTarget = null
const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity })
rl.on('line', (line) => {
  if (!line.trim()) return
  const msg = JSON.parse(line)
  if (msg.type === 'abort') {
    abortedTarget = msg.target
    return
  }
  if (msg.type === 'load') {
    if (mode === 'crash-load') { process.exit(0xC000001D) }
    if (String(msg.modelPath || '').includes('missing')) {
      write({ id: msg.id, problem: '모델 파일을 찾지 못했습니다' })
    } else {
      write({ id: msg.id, problem: null })
    }
    return
  }
  if (msg.type === 'translate') {
    if (mode === 'crash-translate') { process.exit(0xC000001D) }
    if (String(msg.modelPath || '').includes('missing')) {
      write({ id: msg.id, error: 'model not found', code: 'no-model' })
      return
    }
    if (mode === 'slow-abort') {
      setTimeout(() => {
        if (abortedTarget === msg.id) write({ id: msg.id, text: '' })
        else write({ id: msg.id, text: '완료했어요' })
      }, 120)
      return
    }
    // raw 출력: 따옴표·머리말·"..."·"주인님,"을 그대로 돌려줘 JS formatNativeMutter가 정리하는지 검증
    const raw = '번역: "주인님, 네이티브 ' + process.pid + ': ' + msg.text + ' 처리할게요..."\\n두 번째 줄'
    write({ id: msg.id, text: raw })
  }
})
rl.on('close', () => process.exit(0))
`

/**
 * Node 스크립트를 네이티브 바이너리처럼 실행하는 spawnImpl 생성기
 * @param {string} scriptPath
 * @param {string} [mode]
 */
function makeMockSpawn(scriptPath, mode = 'ok') {
  return (_exe, _args, opts) => spawn(process.execPath, [scriptPath], {
    ...opts,
    env: { ...process.env, MOCK_MODE: mode },
  })
}

test('host.js Config와 shared/settings.js: nativeMutter 기본값은 off이고 volatile이며 PERF_DEFAULTS를 건드리지 않는다', () => {
  assert.deepEqual(NATIVE_MODES.map((m) => m.key), ['off', 'on'])
  assert.equal(NATIVE_DEFAULTS.nativeMutter, 'off')
  assert.equal('nativeMutter' in PERF_DEFAULTS, false)

  const defaults = Config({})
  assert.equal(typeof defaults.nativeMutter?.get, 'function')
  assert.equal(readLive(defaults.nativeMutter), 'off')

  const enabled = Config({ nativeMutter: 'on' })
  assert.equal(readLive(enabled.nativeMutter), 'on')
})

test('formatNativeMutter와 classifyNativeExit: mutter-ko 정리 규칙과 불법 명령어 분류가 일치한다', () => {
  assert.equal(
    formatNativeMutter('번역: "주인님, 파일을 열어볼게요..."\n두 번째 줄', 'Let me open the file.'),
    '파일을 열어볼게요…',
  )
  assert.equal(
    formatNativeMutter('"주인님, 다크 모드를 원하시네요"', 'The user asked for dark mode.'),
    '주인님, 다크 모드를 원하시네요',
  )
  assert.equal(formatNativeMutter('English only line', 'hello'), '')
  assert.equal(classifyNativeExit(0xC000001D, null), 'STATUS_ILLEGAL_INSTRUCTION')
  assert.equal(classifyNativeExit(-1073741795, null), 'STATUS_ILLEGAL_INSTRUCTION')
  assert.equal(classifyNativeExit(132, null), 'STATUS_ILLEGAL_INSTRUCTION')
  assert.equal(classifyNativeExit(null, 'SIGILL'), 'STATUS_ILLEGAL_INSTRUCTION')
  assert.equal(classifyNativeExit(null, 'SIGKILL'), 'SIGKILL')
  assert.equal(classifyNativeExit(1, null), 'exit-code:1')
  assert.equal(classifyNativeExit(0, null), 'early-exit')
})

test('네이티브 dsc-helper 백엔드: hello 검증, cleanMutter + 주인님 정리, abort, 모델 오류 비차단', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dsc-mutter-native-ok-'))
  const engineFile = join(dir, 'legacy-engine.mjs')
  const mockBin = join(dir, 'mock-helper.mjs')
  await writeFile(engineFile, FAKE_LEGACY_ENGINE)
  await writeFile(mockBin, MOCK_NATIVE_HELPER_SCRIPT)

  const failures = []
  const worker = createMutterWorker({
    engineEntry: async () => pathToFileURL(engineFile).href,
    execPath: process.execPath,
    spawnImpl: makeMockSpawn(mockBin, 'ok'),
    resolveNative: () => ({ executable: mockBin, version: '0.11.1', protocol: 1 }),
    onNativeFailure: (version, reason) => failures.push({ version, reason }),
  })

  try {
    await worker.warm('m.gguf')
    assert.equal(worker.engine(), 'native')
    assert.deepEqual(worker.status(), { loaded: 'm.gguf', problem: null, engine: 'native' })

    // 원문에 user가 없으면 "주인님,"이 제거되고 따옴표·머리말·"..."·둘째 줄도 정리된다
    const lineNoUser = await worker.translate('m.gguf', 'read config')
    assert.doesNotMatch(lineNoUser, /^주인님/)
    assert.match(lineNoUser, /^네이티브 \d+: read config 처리할게요…$/)

    // 원문에 user가 있으면 "주인님,"을 유지한다
    const lineWithUser = await worker.translate('m.gguf', 'the user wants logs')
    assert.match(lineWithUser, /^주인님, 네이티브 \d+: the user wants logs/)

    // 일반 모델 파일 오류(missing)는 바이너리 영구 실패로 기록하지 않는다
    await worker.warm('missing.gguf')
    assert.match(String(worker.status().problem), /모델 파일/)
    await assert.rejects(worker.translate('missing.gguf', 'hello'), { code: 'no-model' })
    assert.deepEqual(failures, [])

    await worker.dispose()
    assert.equal(worker.engine(), 'none')
    assert.deepEqual(failures, [])
  } finally {
    await worker.dispose()
    await rm(dir, { recursive: true, force: true })
  }

  // abort 전달 확인
  const dirAbort = await mkdtemp(join(tmpdir(), 'dsc-mutter-native-abort-'))
  const mockAbortBin = join(dirAbort, 'mock-abort.mjs')
  await writeFile(mockAbortBin, MOCK_NATIVE_HELPER_SCRIPT)
  const abortWorker = createMutterWorker({
    engineEntry: async () => 'unused',
    spawnImpl: makeMockSpawn(mockAbortBin, 'slow-abort'),
    resolveNative: () => ({ executable: mockAbortBin, version: '0.11.1', protocol: 1 }),
  })
  try {
    const controller = new AbortController()
    const promise = abortWorker.translate('m.gguf', 'long reasoning line', controller.signal)
    setTimeout(() => controller.abort(), 30)
    assert.equal(await promise, '')
  } finally {
    await abortWorker.dispose()
    await rm(dirAbort, { recursive: true, force: true })
  }
})

test('네이티브 핸드셰이크 불일치 및 STATUS_ILLEGAL_INSTRUCTION 크래시 → recordFailure 영구 기록 + legacy 무중단 폴백', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dsc-mutter-native-fb-'))
  const engineFile = join(dir, 'legacy-engine.mjs')
  const mockBin = join(dir, 'mock-helper.mjs')
  await writeFile(engineFile, FAKE_LEGACY_ENGINE)
  await writeFile(mockBin, MOCK_NATIVE_HELPER_SCRIPT)

  try {
    // 1) 프로토콜 불일치(hello protocol=99) → failed-versions.json 기록 + 같은 요청에서 legacy 폴백
    const base1 = join(dir, 'cache-proto')
    const nativeRt1 = createNativeRuntime({ platform: 'win32', arch: 'x64', baseDir: base1 })
    const w1 = createMutterWorker({
      engineEntry: async () => pathToFileURL(engineFile).href,
      execPath: process.execPath,
      spawnImpl: makeMockSpawn(mockBin, 'bad-protocol'),
      resolveNative: () => (nativeRt1.isFailed('helper', '0.11.1') ? null : { executable: mockBin, version: '0.11.1', protocol: 1 }),
      onNativeFailure: (version, reason) => nativeRt1.recordFailure('helper', version, reason),
    })
    try {
      const out = await w1.translate('m.gguf', 'check protocol')
      assert.match(out, /^레거시 \d+: check protocol 확인해요$/)
      assert.equal(w1.engine(), 'legacy')
      assert.equal(nativeRt1.isFailed('helper', '0.11.1'), true)
      assert.equal(nativeRt1.getFailure('helper', '0.11.1')?.reason, 'hello-protocol-mismatch')
    } finally {
      await w1.dispose()
    }

    // 2) translate 도중 STATUS_ILLEGAL_INSTRUCTION(0xC000001D) 크래시 → 영구 기록 + legacy 즉시 폴백
    const base2 = join(dir, 'cache-ill')
    const nativeRt2 = createNativeRuntime({ platform: 'win32', arch: 'x64', baseDir: base2 })
    let nativeSpawns = 0
    const w2 = createMutterWorker({
      engineEntry: async () => pathToFileURL(engineFile).href,
      execPath: process.execPath,
      spawnImpl: (...args) => {
        nativeSpawns++
        return makeMockSpawn(mockBin, 'crash-translate')(...args)
      },
      resolveNative: () => (nativeRt2.isFailed('helper', '0.11.1') ? null : { executable: mockBin, version: '0.11.1', protocol: 1 }),
      onNativeFailure: (version, reason) => nativeRt2.recordFailure('helper', version, reason),
    })
    try {
      const first = await w2.translate('m.gguf', 'avx512 trap')
      assert.match(first, /^레거시 \d+: avx512 trap 확인해요$/)
      assert.equal(w2.engine(), 'legacy')
      assert.equal(nativeRt2.isFailed('helper', '0.11.1'), true)
      assert.equal(nativeRt2.getFailure('helper', '0.11.1')?.reason, 'STATUS_ILLEGAL_INSTRUCTION')
      assert.equal(nativeSpawns, 1)

      // 새 인스턴스에서도 failed-versions.json 때문에 실패한 네이티브 바이너리를 다시 띄우지 않는다
      const nativeRt2Reloaded = createNativeRuntime({ platform: 'win32', arch: 'x64', baseDir: base2 })
      assert.equal(nativeRt2Reloaded.isFailed('helper', '0.11.1'), true)
      const second = await w2.translate('m.gguf', 'after crash')
      assert.match(second, /^레거시 \d+: after crash 확인해요$/)
      assert.equal(nativeSpawns, 1)
    } finally {
      await w2.dispose()
    }
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('단일 엔진 상호 배제(M12): legacy ↔ native 전환 시 두 프로세스가 동시에 살아 있지 않는다', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dsc-mutter-mutex-'))
  const engineFile = join(dir, 'legacy-engine.mjs')
  const mockBin = join(dir, 'mock-helper.mjs')
  await writeFile(engineFile, FAKE_LEGACY_ENGINE)
  await writeFile(mockBin, MOCK_NATIVE_HELPER_SCRIPT)

  let alive = 0
  let peakAlive = 0
  let useNative = false
  /** @param {import('node:child_process').ChildProcess} proc */
  const track = (proc) => {
    alive++
    if (alive > peakAlive) peakAlive = alive
    let decremented = false
    const onDone = () => {
      if (decremented) return
      decremented = true
      alive--
    }
    proc.once('exit', onDone)
    proc.once('close', onDone)
    return proc
  }

  const worker = createMutterWorker({
    engineEntry: async () => pathToFileURL(engineFile).href,
    execPath: process.execPath,
    forkImpl: (...args) => track(fork(...args)),
    spawnImpl: (...args) => track(makeMockSpawn(mockBin, 'ok')(...args)),
    resolveNative: () => (useNative ? { executable: mockBin, version: '0.11.1', protocol: 1 } : null),
  })

  try {
    const r1 = await worker.translate('m.gguf', 'step one')
    assert.match(r1, /^레거시 /)
    assert.equal(worker.engine(), 'legacy')

    useNative = true
    const r2 = await worker.translate('m.gguf', 'step two')
    assert.match(r2, /^네이티브 /)
    assert.equal(worker.engine(), 'native')

    useNative = false
    const r3 = await worker.translate('m.gguf', 'step three')
    assert.match(r3, /^레거시 /)
    assert.equal(worker.engine(), 'legacy')

    useNative = true
    await worker.warm('m.gguf')
    assert.equal(worker.engine(), 'native')
    assert.deepEqual(worker.status(), { loaded: 'm.gguf', problem: null, engine: 'native' })

    assert.equal(peakAlive, 1, `두 엔진이 동시에 떠 있으면 안 됩니다 (peakAlive=${peakAlive})`)
  } finally {
    await worker.dispose()
    await rm(dir, { recursive: true, force: true })
  }
})

test('실제 dsc-helper.exe 스모크 연동: hello(protocol=1) 핸드셰이크, 모델 오류 비차단, EOF 정상 종료', {
  skip: !existsSync(REAL_DSC_HELPER) ? 'D:\\t-helper\\release\\dsc-helper.exe not present' : false,
}, async () => {
  const failures = []
  const worker = createMutterWorker({
    engineEntry: async () => { throw new Error('legacy should not be called on valid real binary') },
    resolveNative: () => ({ executable: REAL_DSC_HELPER, version: '0.11.1', protocol: 1 }),
    onNativeFailure: (version, reason) => failures.push({ version, reason }),
  })
  try {
    await worker.warm('Z:\\nonexistent-model-for-native-test.gguf')
    assert.equal(worker.engine(), 'native')
    assert.ok(worker.status().problem, '없는 모델 경로는 problem을 보고해야 한다')
    assert.deepEqual(failures, [], '없는 모델 경로는 바이너리 실패(recordFailure)가 아니다')

    await assert.rejects(
      worker.translate('Z:\\nonexistent-model-for-native-test.gguf', 'hello'),
      { code: 'no-model' },
    )
    assert.deepEqual(failures, [])

    await worker.dispose()
    assert.equal(worker.engine(), 'none')
    assert.deepEqual(failures, [], '정상 dispose(EOF 종료)는 실패로 기록하면 안 된다')
  } finally {
    await worker.dispose()
  }
})

test('host.js 연동: 기동 시 네이티브 다운로드 금지, /status 노출, macOS 강제 legacy 유지', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dsc-host-native-'))
  try {
    let ensureCalls = 0
    const macRuntime = createNativeRuntime({
      platform: 'darwin',
      arch: 'arm64',
      baseDir: dir,
      macVerified: false,
      fetchImpl: async () => { ensureCalls++; return new Response('nope', { status: 500 }) },
    })
    const origEnsure = macRuntime.ensure
    macRuntime.ensure = async (...args) => {
      ensureCalls++
      return origEnsure(...args)
    }

    const routes = new Map()
    const disposers = []
    const cfg = Config({ mutterKo: true, nativeMutter: 'on' })
    hostApply(
      {
        effect(fn) { disposers.push(fn()) },
        webServer: {
          register(route) {
            routes.set(route.path, route)
            return () => routes.delete(route.path)
          },
        },
        connection: { requestRejection: () => undefined },
      },
      cfg,
      { applyIcon: async () => ({}), nativeRuntime: macRuntime },
    )

    try {
      // 기동 직후에는 어떤 다운로드도 일어나지 않는다
      assert.equal(ensureCalls, 0)
      assert.ok(routes.has(STATUS_PATH))
      assert.ok(routes.has(MUTTER_KO_PATH))

      // /deepseek-harness-kr/status 에 mutterKo.native 및 native 상태가 노출된다
      let statusCode = 0
      let statusBody = ''
      await routes.get(STATUS_PATH).handler(
        { method: 'GET' },
        {
          writeHead(code) { statusCode = code },
          end(body = '') { statusBody = body },
        },
      )
      assert.equal(statusCode, 200)
      const payload = JSON.parse(statusBody)
      assert.equal(payload.mutterKo.native.mode, 'on')
      assert.equal(payload.mutterKo.native.reason, 'macos-unverified')
      assert.equal(payload.mutterKo.native.phase, 'unavailable')
      assert.equal(payload.native.macVerified, false)
      assert.equal(payload.native.helper.reason, 'macos-unverified')
      assert.equal(ensureCalls, 0)
    } finally {
      for (const dispose of disposers) dispose?.()
    }
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('host.js 온디맨드 정책: win32-x64에서도 기동 시 다운로드 0회, warm 요청 때만 백그라운드 ensure(helper) 호출', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dsc-host-ondemand-'))
  try {
    let ensureCalls = 0
    const manifest = {
      protocol: 1,
      repo: 'noire113-dev/deepseek-chan-plugin-for-dsh-with-KR',
      helper: {
        protocol: 1,
        version: '0.11.1',
        targets: {
          'win32-x64': {
            url: 'https://example.invalid/dsc-helper-win32-x64.tgz',
            sha256: 'b'.repeat(64),
            binary: 'dsc-helper.exe',
          },
        },
      },
      pet: { protocol: 1, version: '0.11.2', targets: {} },
    }
    const winRuntime = createNativeRuntime({
      platform: 'win32',
      arch: 'x64',
      baseDir: dir,
      manifest,
    })
    // 실제 네트워크 대신 ensure 호출 횟수만 기록
    winRuntime.ensure = async () => {
      ensureCalls++
      return { ok: false, ready: false, reason: 'unconfigured', version: '0.11.1', protocol: 1 }
    }

    const stubMutterRuntime = {
      prepare: async () => { throw new Error('stub-prepare-skipped') },
      engineEntry: async () => '',
      loadEngine: async () => ({}),
      status: () => ({ phase: 'idle', done: 0, total: 0, problem: null }),
      ready: () => false,
    }
    const routes = new Map()
    const disposers = []
    const cfg = Config({ mutterKo: true, nativeMutter: 'on' })
    hostApply(
      {
        effect(fn) { disposers.push(fn()) },
        webServer: {
          register(route) {
            routes.set(route.path, route)
            return () => routes.delete(route.path)
          },
        },
        connection: { requestRejection: () => undefined },
      },
      cfg,
      { applyIcon: async () => ({}), nativeRuntime: winRuntime, mutterRuntime: stubMutterRuntime },
    )

    try {
      // DSH 기동 직후에는 절대 ensure()를 호출하지 않는다
      assert.equal(ensureCalls, 0)

      // 화면에서 { warm: true } POST 요청이 올 때 비로소 백그라운드 ensure('helper')가 시작된다
      const { EventEmitter } = await import('node:events')
      const req = Object.assign(new EventEmitter(), { method: 'POST', headers: {} })
      let code = 0
      const res = {
        headersSent: false,
        destroyed: false,
        writableEnded: false,
        on() {},
        writeHead(status) { code = status; this.headersSent = true },
        end() { this.writableEnded = true },
      }
      const pending = routes.get(MUTTER_KO_PATH).handler(req, res)
      req.emit('data', Buffer.from('{"warm":true}'))
      req.emit('end')
      await pending
      assert.equal(code, 202)
      assert.equal(ensureCalls, 1)
    } finally {
      for (const dispose of disposers) dispose?.()
    }
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

