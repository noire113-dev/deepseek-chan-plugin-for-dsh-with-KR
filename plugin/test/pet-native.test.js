import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter, once } from 'node:events'
import { existsSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { connect } from 'node:net'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createPetManager, classifyPetExit, PET_PATH } from '../pet-host.js'
import { createNativeRuntime } from '../native-runtime.js'
import { apply as hostApply, Config, readLive, STATUS_PATH } from '../host.js'
import { NATIVE_DEFAULTS, NATIVE_MODES, PERF_DEFAULTS } from '../../shared/settings.js'

const repoRoot = fileURLToPath(new URL('../../', import.meta.url))
const REAL_DSC_PET = 'D:\\t-pet\\release\\dsc-pet-native.exe'
const ASSETS_DIR = resolve(repoRoot, 'assets')

const delay = (ms) => new Promise((r) => setTimeout(r, ms))

/**
 * 테스트용 가짜 펫 클라이언트 연결기 (Electron/Native 공용)
 * @param {{ pipe: string, secret: string, isNative: boolean, hello?: object | null, sendReady?: boolean, autoShow?: boolean, exitBeforeReady?: { code?: number | null, signal?: string | null } }} opts
 */
async function connectFakePet({ pipe, secret, isNative, hello = { type: 'hello', protocol: 1, version: '0.11.2' }, sendReady = true, autoShow = true }) {
  const sock = connect(pipe)
  const received = []
  let buf = ''
  sock.on('error', () => {})
  await once(sock, 'connect')
  sock.setEncoding('utf8')
  sock.on('data', (chunk) => {
    buf += chunk
    for (let i; (i = buf.indexOf('\n')) >= 0;) {
      const msg = JSON.parse(buf.slice(0, i))
      buf = buf.slice(i + 1)
      received.push(msg)
      if (autoShow && msg.type === 'open') {
        sock.write(JSON.stringify({ type: 'shown', seq: msg.seq }) + '\n')
      } else if (msg.type === 'hide') {
        sock.write(JSON.stringify({ type: 'hidden' }) + '\n')
      }
    }
  })
  sock.write(JSON.stringify({ type: 'auth', secret }) + '\n')
  if (isNative && hello !== null) {
    sock.write(JSON.stringify(hello) + '\n')
  }
  if (sendReady) {
    sock.write(JSON.stringify({ type: 'ready' }) + '\n')
  }
  return { sock, received }
}

/**
 * 네이티브 + Electron 폴백 시나리오를 제어하는 모의 spawnImpl 생성기
 * @param {(launch: { bin: string, pipe: string, secret: string, child: EventEmitter & { killed: boolean, kill(): void }, index: number }) => void | Promise<void>} onSpawn
 */
function makeMockSpawner(onSpawn) {
  const launches = []
  const sockets = []
  const spawnImpl = (bin, args, opts) => {
    const child = Object.assign(new EventEmitter(), {
      killed: false,
      kill() {
        if (this.killed) return
        this.killed = true
      },
    })
    const pipe = args.find((a) => a.startsWith('--dsc-pipe=')).slice('--dsc-pipe='.length)
    const secret = opts.env.DSC_PET_SECRET
    const entry = { bin, args, opts, pipe, secret, child, index: launches.length }
    launches.push(entry)
    Promise.resolve(onSpawn(entry)).then((conn) => {
      if (conn?.sock) sockets.push(conn.sock)
    }).catch(() => {})
    return child
  }
  const cleanup = () => {
    for (const s of sockets) s.destroy()
  }
  return { spawnImpl, launches, cleanup }
}

test('Config.nativePet와 shared/settings.js: Option 1 기본값은 auto / nativeMacosTest=false이며 PERF_DEFAULTS는 유지된다', () => {
  assert.deepEqual(NATIVE_MODES.map((m) => m.key), ['auto', 'on', 'off'])
  assert.equal(NATIVE_DEFAULTS.nativePet, 'auto')
  assert.equal(NATIVE_DEFAULTS.nativeMacosTest, false)
  assert.equal('nativePet' in PERF_DEFAULTS, false)

  const defaults = Config({})
  assert.equal(typeof defaults.nativePet?.get, 'function')
  assert.equal(typeof defaults.nativeMacosTest?.get, 'function')
  assert.equal(readLive(defaults.nativePet), 'auto')
  assert.equal(readLive(defaults.nativeMacosTest), false)

  assert.equal(readLive(Config({ nativePet: 'on' }).nativePet), 'on')
  assert.equal(readLive(Config({ nativePet: 'off' }).nativePet), 'off')

  assert.equal(classifyPetExit(0xC000001D, null), 'STATUS_ILLEGAL_INSTRUCTION')
  assert.equal(classifyPetExit(null, 'SIGILL'), 'STATUS_ILLEGAL_INSTRUCTION')
  assert.equal(classifyPetExit(null, 'SIGKILL'), 'SIGKILL')
  assert.equal(classifyPetExit(1, null), 'exit-code:1')
  assert.equal(classifyPetExit(0, null), 'early-exit')
})

test('M3 hello 핸드셰이크 일치 시 네이티브 펫으로 정상 기동·open·hide한다', async () => {
  const platform = process.platform === 'win32' ? 'win32' : 'darwin'
  const legacyExe = platform === 'win32' ? 'C:/dsh/DeepSeek Harness.exe' : '/Applications/DSH.app/Contents/MacOS/DSH'
  let nativeConn = null
  const spawner = makeMockSpawner(async (launch) => {
    nativeConn = await connectFakePet({
      pipe: launch.pipe,
      secret: launch.secret,
      isNative: launch.bin === 'NATIVE_PET_BIN',
      hello: { type: 'hello', protocol: 1, version: '0.11.2' },
    })
    return nativeConn
  })
  const failures = []
  const pet = createPetManager({
    assets: 'A',
    exe: legacyExe,
    platform,
    prepare: async () => 'ELECTRON_PET_BIN',
    spawnImpl: spawner.spawnImpl,
    nativeMode: () => 'on',
    nativePrepare: () => ({ executable: 'NATIVE_PET_BIN', version: '0.11.2', protocol: 1 }),
    onNativeFailure: (v, r) => failures.push({ v, r }),
  })
  try {
    await pet.open({ seq: 4, from: { k: 1, x: 10, y: 20 }, to: { k: 1, x: 30, y: 40 } })
    for (let i = 0; i < 40 && pet.status(false).state !== 'shown'; i++) await delay(15)
    assert.equal(spawner.launches.length, 1)
    assert.equal(spawner.launches[0].bin, 'NATIVE_PET_BIN')
    assert.equal(pet.runtimeInfo().engine, 'native')
    assert.equal(pet.runtimeInfo().version, '0.11.2')
    assert.equal(pet.status(false).state, 'shown')
    assert.deepEqual(failures, [])
    const evs = pet.status(true).events
    assert.ok(evs.some((e) => e.type === 'shown' && e.seq === 4))
    assert.ok(!evs.some((e) => e.type === 'hello'), 'hello는 호스트 내부에서 소비해 pet-link로 넘기지 않는다')
    assert.ok(nativeConn.received.some((m) => m.type === 'open' && m.seq === 4))

    pet.hide()
    for (let i = 0; i < 40 && pet.status(false).state !== 'hidden'; i++) await delay(15)
    assert.equal(pet.status(false).state, 'hidden')
  } finally {
    pet.dispose()
    spawner.cleanup()
  }
})

test('M3/M10 폴백 상태 머신: hello 프로토콜 불일치·기동 조기 크래시·ready 타임아웃 시 영구 실패 기록 + 같은 seq로 Electron 자동 재시도', async () => {
  const platform = process.platform === 'win32' ? 'win32' : 'darwin'
  const legacyExe = platform === 'win32' ? 'C:/dsh/DeepSeek Harness.exe' : '/Applications/DSH.app/Contents/MacOS/DSH'
  const baseRoot = await mkdtemp(join(tmpdir(), 'dsc-pet-m10-'))

  const cases = [
    {
      name: 'hello protocol mismatch',
      expectedReason: 'hello-protocol-mismatch',
      seq: 7,
      onNative: async (launch) => connectFakePet({
        pipe: launch.pipe,
        secret: launch.secret,
        isNative: true,
        hello: { type: 'hello', protocol: 99, version: '0.11.2' },
        sendReady: false,
      }),
    },
    {
      name: 'early startup crash (STATUS_ILLEGAL_INSTRUCTION)',
      expectedReason: 'STATUS_ILLEGAL_INSTRUCTION',
      seq: 8,
      onNative: async (launch) => {
        await delay(20)
        launch.child.emit('exit', 0xC000001D, null)
        return null
      },
    },
    {
      name: 'ready timeout',
      expectedReason: 'ready-timeout',
      seq: 9,
      readyTimeout: 80,
      onNative: async (launch) => connectFakePet({
        pipe: launch.pipe,
        secret: launch.secret,
        isNative: true,
        hello: { type: 'hello', protocol: 1, version: '0.11.2' },
        sendReady: false,
        autoShow: false,
      }),
    },
  ]

  try {
    for (const tc of cases) {
      const cacheDir = join(baseRoot, tc.name.replace(/[^a-z0-9]/gi, '_'))
      const nativeRt = createNativeRuntime({ platform: 'win32', arch: 'x64', baseDir: cacheDir })
      let electronConn = null
      const spawner = makeMockSpawner(async (launch) => {
        if (launch.bin === 'NATIVE_PET_BIN') return await tc.onNative(launch)
        electronConn = await connectFakePet({ pipe: launch.pipe, secret: launch.secret, isNative: false })
        return electronConn
      })
      const pet = createPetManager({
        assets: 'A',
        exe: legacyExe,
        platform,
        prepare: async () => 'ELECTRON_PET_BIN',
        spawnImpl: spawner.spawnImpl,
        readyTimeout: tc.readyTimeout ?? 2000,
        nativeMode: () => 'on',
        nativePrepare: () => (nativeRt.isFailed('pet', '0.11.2') ? null : { executable: 'NATIVE_PET_BIN', version: '0.11.2', protocol: 1 }),
        onNativeFailure: (version, reason) => nativeRt.recordFailure('pet', version, reason),
      })
      try {
        await pet.open({ seq: tc.seq, from: { k: 1, x: 5, y: 5 }, to: { k: 1, x: 15, y: 15 } })
        for (let i = 0; i < 80 && pet.status(false).state !== 'shown'; i++) await delay(20)

        assert.equal(pet.status(false).state, 'shown', `${tc.name}: Electron 폴백이 shown에 도달해야 함`)
        assert.equal(pet.runtimeInfo().engine, 'electron', `${tc.name}: 폴백 후 활성 엔진은 electron`)
        assert.deepEqual(spawner.launches.map((l) => l.bin), ['NATIVE_PET_BIN', 'ELECTRON_PET_BIN'])
        assert.equal(nativeRt.isFailed('pet', '0.11.2'), true, `${tc.name}: failed-versions.json에 영구 기록`)
        assert.equal(nativeRt.getFailure('pet', '0.11.2')?.reason, tc.expectedReason)

        const drained = pet.status(true)
        assert.equal(drained.seq, tc.seq)
        assert.ok(!drained.events.some((e) => e.type === 'error' || e.type === 'closed'), `${tc.name}: 폴백 성공 시 pet-link에 error/closed를 노출하지 않음`)
        assert.ok(drained.events.some((e) => e.type === 'shown' && e.seq === tc.seq), `${tc.name}: 같은 seq로 shown 도착`)
        assert.ok(electronConn.received.some((m) => m.type === 'open' && m.seq === tc.seq), `${tc.name}: Electron이 같은 seq open을 수신`)
      } finally {
        pet.dispose()
        spawner.cleanup()
      }
    }
  } finally {
    await rm(baseRoot, { recursive: true, force: true })
  }
})

test('기동 후 크래시(ProcessFailed/비정상 종료/heartbeat 타임아웃) → 영구 기록 후 다음 open부터 Electron 사용', async () => {
  const platform = process.platform === 'win32' ? 'win32' : 'darwin'
  const legacyExe = platform === 'win32' ? 'C:/dsh/DeepSeek Harness.exe' : '/Applications/DSH.app/Contents/MacOS/DSH'
  const baseDir = await mkdtemp(join(tmpdir(), 'dsc-pet-postcrash-'))

  try {
    // 1) 정상 기동 후 비정상 종료(exit code 1) → failed-versions.json 기록 → 다음 open은 Electron 직행
    const nativeRt = createNativeRuntime({ platform: 'win32', arch: 'x64', baseDir })
    const spawner = makeMockSpawner(async (launch) => connectFakePet({
      pipe: launch.pipe,
      secret: launch.secret,
      isNative: launch.bin === 'NATIVE_PET_BIN',
    }))
    const pet = createPetManager({
      assets: 'A',
      exe: legacyExe,
      platform,
      prepare: async () => 'ELECTRON_PET_BIN',
      spawnImpl: spawner.spawnImpl,
      nativeMode: () => 'on',
      nativePrepare: () => (nativeRt.isFailed('pet', '0.11.2') ? null : { executable: 'NATIVE_PET_BIN', version: '0.11.2', protocol: 1 }),
      onNativeFailure: (version, reason) => nativeRt.recordFailure('pet', version, reason),
    })
    try {
      await pet.open({ seq: 1 })
      for (let i = 0; i < 40 && pet.status(false).state !== 'shown'; i++) await delay(15)
      assert.equal(pet.runtimeInfo().engine, 'native')

      // 정상 기동 후 크래시 발생
      spawner.launches[0].child.emit('exit', 1, null)
      await delay(30)
      assert.equal(nativeRt.isFailed('pet', '0.11.2'), true)
      assert.equal(nativeRt.getFailure('pet', '0.11.2')?.reason, 'exit-code:1')
      const closedEvents = pet.status(true).events
      assert.ok(closedEvents.some((e) => e.type === 'closed' && e.code === 1))

      // 다음 open은 실패 기록 때문에 네이티브를 다시 띄우지 않고 곧바로 Electron을 띄운다
      await pet.open({ seq: 2 })
      for (let i = 0; i < 40 && pet.status(false).state !== 'shown'; i++) await delay(15)
      assert.equal(pet.runtimeInfo().engine, 'electron')
      assert.deepEqual(spawner.launches.map((l) => l.bin), ['NATIVE_PET_BIN', 'ELECTRON_PET_BIN'])
    } finally {
      pet.dispose()
      spawner.cleanup()
    }

    // 2) ProcessFailed 오류 로그 & heartbeat 타임아웃 감지
    const hbDir = join(baseDir, 'hb')
    const nativeRtHb = createNativeRuntime({ platform: 'win32', arch: 'x64', baseDir: hbDir })
    let hbConn = null
    const hbSpawner = makeMockSpawner(async (launch) => {
      hbConn = await connectFakePet({ pipe: launch.pipe, secret: launch.secret, isNative: true })
      return hbConn
    })
    const petHb = createPetManager({
      assets: 'A',
      exe: legacyExe,
      platform,
      prepare: async () => 'ELECTRON_PET_BIN',
      spawnImpl: hbSpawner.spawnImpl,
      heartbeatTimeoutMs: 90,
      nativeMode: () => 'on',
      nativePrepare: () => (nativeRtHb.isFailed('pet', '0.11.2') ? null : { executable: 'NATIVE_PET_BIN', version: '0.11.2', protocol: 1 }),
      onNativeFailure: (version, reason) => nativeRtHb.recordFailure('pet', version, reason),
    })
    try {
      await petHb.open({ seq: 10 })
      for (let i = 0; i < 40 && petHb.status(false).state !== 'shown'; i++) await delay(15)
      // ProcessFailed 오류 로그 수신 시 영구 실패가 기록된다 (별도 캐시에서 확인)
      hbConn.sock.write(JSON.stringify({ type: 'heartbeat' }) + '\n')
      await delay(50)
      assert.equal(petHb.status(false).state, 'shown')
      // heartbeat를 멈추면 heartbeat-timeout으로 종료·영구 기록된다
      await delay(140)
      assert.equal(petHb.status(false).state, 'none')
      assert.equal(nativeRtHb.isFailed('pet', '0.11.2'), true)
      assert.equal(nativeRtHb.getFailure('pet', '0.11.2')?.reason, 'heartbeat-timeout')
    } finally {
      petHb.dispose()
      hbSpawner.cleanup()
    }

    // 3) 회복 가능한 ProcessFailed 로그·일반 console.error는 영구 실패로 오탐하지 않고, 구조화된 process-failed만 기록
    const pfDir = join(baseDir, 'pf')
    const nativeRtPf = createNativeRuntime({ platform: 'win32', arch: 'x64', baseDir: pfDir })
    let pfConn = null
    const pfSpawner = makeMockSpawner(async (launch) => {
      pfConn = await connectFakePet({ pipe: launch.pipe, secret: launch.secret, isNative: true })
      return pfConn
    })
    const petPf = createPetManager({
      assets: 'A',
      exe: legacyExe,
      platform,
      prepare: async () => 'ELECTRON_PET_BIN',
      spawnImpl: pfSpawner.spawnImpl,
      nativeMode: () => 'on',
      nativePrepare: () => (nativeRtPf.isFailed('pet', '0.11.2') ? null : { executable: 'NATIVE_PET_BIN', version: '0.11.2', protocol: 1 }),
      onNativeFailure: (version, reason) => nativeRtPf.recordFailure('pet', version, reason),
    })
    try {
      await petPf.open({ seq: 11 })
      for (let i = 0; i < 40 && petPf.status(false).state !== 'shown'; i++) await delay(15)
      // 비치명적 GPU 프로세스 재시작 로그·페이지 console.error는 실패로 영구 차단하면 안 된다
      pfConn.sock.write(JSON.stringify({ type: 'log', level: 'error', text: 'pet webview2 process failed (kind=4)' }) + '\n')
      pfConn.sock.write(JSON.stringify({ type: 'log', level: 'error', text: 'WebView texture failed to load' }) + '\n')
      await delay(40)
      assert.equal(nativeRtPf.isFailed('pet', '0.11.2'), false, '일반/비치명적 로그 문자열은 영구 실패로 오탐하면 안 된다')

      // 구조화된 process-failed 신호만 webview-process-failed로 기록한다
      pfConn.sock.write(JSON.stringify({ type: 'process-failed', reason: 'browser-exited' }) + '\n')
      await delay(40)
      assert.equal(nativeRtPf.isFailed('pet', '0.11.2'), true)
      assert.equal(nativeRtPf.getFailure('pet', '0.11.2')?.reason, 'webview-process-failed')
    } finally {
      petPf.dispose()
      pfSpawner.cleanup()
    }
  } finally {
    await rm(baseDir, { recursive: true, force: true })
  }
})

test('실제 dsc-pet-native.exe 연동: createPetManager를 통해 hello + ready + open→shown + hide→hidden + 정상 종료', {
  skip: process.platform !== 'win32' || !existsSync(REAL_DSC_PET)
    ? 'Windows D:\\t-pet\\release\\dsc-pet-native.exe not present'
    : false,
  timeout: 25000,
}, async () => {
  const failures = []
  const pet = createPetManager({
    assets: ASSETS_DIR,
    exe: null,
    platform: 'win32',
    readyTimeout: 15000,
    nativeMode: () => 'on',
    nativeReady: () => true,
    nativePrepare: () => ({ executable: REAL_DSC_PET, version: '0.11.2', protocol: 1 }),
    onNativeFailure: (version, reason) => failures.push({ version, reason }),
  })
  try {
    assert.equal(pet.status(false).supported, true)
    await pet.open({ seq: 1, from: { k: 1, x: 200, y: 200 }, to: { k: 1, x: 220, y: 220 } })
    const shownDeadline = Date.now() + 15000
    while (Date.now() < shownDeadline && pet.status(false).state !== 'shown') {
      await delay(50)
    }
    assert.equal(pet.status(false).state, 'shown', '실제 dsc-pet-native.exe가 15초 내 ready+shown에 도달해야 함')
    assert.equal(pet.runtimeInfo().engine, 'native')
    assert.equal(pet.runtimeInfo().version, '0.11.2')
    const afterOpen = pet.status(true)
    assert.equal(afterOpen.seq, 1)
    assert.ok(afterOpen.events.some((e) => e.type === 'shown' && e.seq === 1))
    assert.deepEqual(failures, [])

    pet.hide()
    const hideDeadline = Date.now() + 5000
    while (Date.now() < hideDeadline && pet.status(false).state !== 'hidden') {
      await delay(30)
    }
    assert.equal(pet.status(false).state, 'hidden')
    const afterHide = pet.status(true)
    assert.ok(afterHide.events.some((e) => e.type === 'hidden'))
    assert.deepEqual(failures, [])
  } finally {
    pet.dispose()
  }
  await delay(100)
  assert.deepEqual(failures, [], '정상 dispose는 실패로 기록되면 안 된다')
})

test('host.js 연동: 기동 시 pet 네이티브 다운로드 0회, /status petNative 노출, macOS 강제 legacy', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dsc-host-pet-native-'))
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
    const cfg = Config({ nativePet: 'on' })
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
      assert.equal(ensureCalls, 0)
      assert.ok(routes.has(STATUS_PATH))
      assert.ok(routes.has(PET_PATH))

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
      assert.equal(payload.platform, 'darwin')
      assert.equal(payload.arch, 'arm64')
      assert.equal(payload.nativeMacosTest, false)
      assert.equal(payload.petNative.mode, 'on')
      assert.equal(payload.petNative.effective, false)
      assert.equal(payload.petNative.phase, 'unavailable')
      assert.equal(payload.petNative.reason, 'macos-unverified')
      assert.equal(payload.native.pet.reason, 'macos-unverified')
      assert.equal(ensureCalls, 0)
    } finally {
      for (const dispose of disposers) dispose?.()
    }
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('M10 폴백 레이스 방어: 폴백 Electron prepare 도중 hide() 또는 새 open(seq=N+1)이 오면 이전 open/seq를 재생하지 않는다', async () => {
  const platform = process.platform === 'win32' ? 'win32' : 'darwin'
  const legacyExe = platform === 'win32' ? 'C:/dsh/DeepSeek Harness.exe' : '/Applications/DSH.app/Contents/MacOS/DSH'

  // 1) 폴백 대기 중 hide() → Electron은 이전 open을 재생하지 않고 숨김(hidden) 상태 유지
  {
    let releasePrepare = null
    let electronConn = null
    const spawner = makeMockSpawner(async (launch) => {
      if (launch.bin === 'NATIVE_PET_BIN') {
        await delay(10)
        launch.child.emit('exit', 1, null)
        return null
      }
      electronConn = await connectFakePet({ pipe: launch.pipe, secret: launch.secret, isNative: false })
      return electronConn
    })
    const pet = createPetManager({
      assets: 'A',
      exe: legacyExe,
      platform,
      prepare: () => new Promise((r) => { releasePrepare = () => r('ELECTRON_PET_BIN') }),
      spawnImpl: spawner.spawnImpl,
      nativeMode: () => 'on',
      nativePrepare: () => ({ executable: 'NATIVE_PET_BIN', version: '0.11.2', protocol: 1 }),
    })
    try {
      await pet.open({ seq: 20, from: { k: 1, x: 1, y: 1 }, to: { k: 1, x: 2, y: 2 } })
      while (!releasePrepare) await delay(10)
      pet.hide()
      releasePrepare()
      for (let i = 0; i < 40 && pet.status(false).state !== 'hidden'; i++) await delay(15)
      await delay(40)
      assert.equal(pet.status(false).state, 'hidden', 'hide() 후에는 폴백이 펫을 다시 열면 안 된다')
      assert.ok(!electronConn.received.some((m) => m.type === 'open'), '취소된 이전 open이 Electron에 전송되면 안 된다')
    } finally {
      pet.dispose()
      spawner.cleanup()
    }
  }

  // 2) 폴백 대기 중 새 open({ seq: 22 }) → stale seq=21을 덮어쓰지 않고 seq=22만 전송
  {
    let releasePrepare = null
    let electronConn = null
    const spawner = makeMockSpawner(async (launch) => {
      if (launch.bin === 'NATIVE_PET_BIN') {
        await delay(10)
        launch.child.emit('exit', 1, null)
        return null
      }
      electronConn = await connectFakePet({ pipe: launch.pipe, secret: launch.secret, isNative: false })
      return electronConn
    })
    const pet = createPetManager({
      assets: 'A',
      exe: legacyExe,
      platform,
      prepare: () => new Promise((r) => { releasePrepare = () => r('ELECTRON_PET_BIN') }),
      spawnImpl: spawner.spawnImpl,
      nativeMode: () => 'on',
      nativePrepare: () => ({ executable: 'NATIVE_PET_BIN', version: '0.11.2', protocol: 1 }),
    })
    try {
      await pet.open({ seq: 21, from: { k: 1, x: 1, y: 1 }, to: { k: 1, x: 2, y: 2 } })
      while (!releasePrepare) await delay(10)
      const newerOpen = pet.open({ seq: 22, from: { k: 1, x: 9, y: 9 }, to: { k: 1, x: 10, y: 10 } })
      releasePrepare()
      await newerOpen
      for (let i = 0; i < 40 && pet.status(false).state !== 'shown'; i++) await delay(15)
      await delay(40)
      const status = pet.status(true)
      assert.equal(status.seq, 22, '최신 seq(22)가 이전 seq(21)로 덮어씌워지면 안 된다')
      const openMsgs = electronConn.received.filter((m) => m.type === 'open')
      assert.deepEqual(openMsgs.map((m) => m.seq), [22], '이전 seq=21 open은 재생하지 않고 seq=22만 보내야 한다')
    } finally {
      pet.dispose()
      spawner.cleanup()
    }
  }
})

test('host.js: Linux/웹(exe=null)에서 nativePet=on이어도 supported=false, /pet/warm은 HTTP 200(500 금지)', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dsc-host-pet-linux-'))
  try {
    let ensureCalls = 0
    const linuxRuntime = createNativeRuntime({ platform: 'linux', arch: 'x64', baseDir: dir })
    linuxRuntime.ensure = async () => {
      ensureCalls++
      return { ok: false, ready: false, reason: 'unsupported-platform', version: '0.11.2', protocol: 1 }
    }
    const routes = new Map()
    const disposers = []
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
      Config({ nativePet: 'on' }),
      { applyIcon: async () => ({}), nativeRuntime: linuxRuntime, petOptions: { exe: null, platform: 'linux' } },
    )
    try {
      // GET /pet/poll -> supported: false
      let pollCode = 0
      let pollBody = ''
      await routes.get(PET_PATH).handler(
        { method: 'GET', url: PET_PATH + '/poll', headers: {} },
        { writeHead(c) { pollCode = c }, end(b = '') { pollBody = b } },
      )
      assert.equal(pollCode, 200)
      assert.equal(JSON.parse(pollBody).supported, false)

      // POST /pet/warm -> HTTP 200 (절대 500 아님), ensureCalls === 0
      const req = Object.assign(new EventEmitter(), { method: 'POST', url: PET_PATH + '/warm', headers: {}, setEncoding() {} })
      let warmCode = 0
      let warmBody = ''
      const pending = routes.get(PET_PATH).handler(req, {
        headersSent: false,
        writeHead(c) { warmCode = c; this.headersSent = true },
        end(b = '') { warmBody = b },
      })
      req.emit('data', '{}')
      req.emit('end')
      await pending
      assert.equal(warmCode, 200)
      assert.equal(JSON.parse(warmBody).supported, false)
      assert.equal(ensureCalls, 0)
    } finally {
      for (const dispose of disposers) dispose?.()
    }
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('host.js 온디맨드 정책: Windows 데스크톱에서도 기동 시 다운로드 0회, /pet/warm 호출 시 HTTP 200 + 백그라운드 ensure(pet)', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dsc-host-pet-ondemand-'))
  try {
    let ensureCalls = 0
    const manifest = {
      protocol: 1,
      repo: 'noire113-dev/deepseek-chan-plugin-for-dsh-with-KR',
      helper: { protocol: 1, version: '0.11.1', targets: {} },
      pet: {
        protocol: 1,
        version: '0.11.2',
        targets: {
          'win32-x64': {
            url: 'https://example.invalid/dsc-pet-native-win32-x64.tgz',
            sha256: 'c'.repeat(64),
            binary: 'dsc-pet-native.exe',
          },
        },
      },
    }
    const winRuntime = createNativeRuntime({ platform: 'win32', arch: 'x64', baseDir: dir, manifest })
    winRuntime.ensure = async () => {
      ensureCalls++
      return { ok: false, ready: false, reason: 'unconfigured', version: '0.11.2', protocol: 1 }
    }

    const spawnedChildren = []
    const routes = new Map()
    const disposers = []
    const cfg = Config({ nativePet: 'auto' })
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
      {
        applyIcon: async () => ({}),
        nativeRuntime: winRuntime,
        petOptions: {
          exe: 'C:/dsh/DeepSeek Harness.exe',
          platform: 'win32',
          prepare: async () => 'ELECTRON_PET_BIN',
          spawnImpl: (bin) => {
            const c = Object.assign(new EventEmitter(), { bin, kill() {} })
            spawnedChildren.push(c)
            return c
          },
        },
      },
    )

    try {
      // 기동 직후에는 절대 ensure('pet')을 부르지 않는다
      assert.equal(ensureCalls, 0)
      assert.equal(spawnedChildren.length, 0)

      // POST /deepseek-harness-kr/pet/warm 이 들어올 때만 HTTP 200으로 응답하며 백그라운드 ensure('pet') 1회 + Electron 즉시 기동
      const req = Object.assign(new EventEmitter(), { method: 'POST', url: PET_PATH + '/warm', headers: {}, setEncoding() {} })
      let warmCode = 0
      let warmBody = ''
      const pending = routes.get(PET_PATH).handler(req, {
        headersSent: false,
        writeHead(c) { warmCode = c; this.headersSent = true },
        end(b = '') { warmBody = b },
      })
      req.emit('data', '{}')
      req.emit('end')
      await pending
      assert.equal(warmCode, 200)
      assert.equal(JSON.parse(warmBody).supported, true)
      assert.equal(ensureCalls, 1)
      assert.deepEqual(spawnedChildren.map((c) => c.bin), ['ELECTRON_PET_BIN'])
    } finally {
      for (const dispose of disposers) dispose?.()
    }
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('host.js Option 1 펫 정책: macOS nativeMacosTest false→true 전환 시 실패 초기화 + warm에서 ensure(pet) 호출, win32 off는 미호출', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dsc-host-pet-opt1-'))
  try {
    const manifest = {
      protocol: 1,
      repo: 'noire113-dev/deepseek-chan-plugin-for-dsh-with-KR',
      helper: { protocol: 1, version: '0.11.1', targets: {} },
      pet: {
        protocol: 1,
        version: '0.11.2',
        targets: {
          'win32-x64': {
            url: 'https://example.invalid/dsc-pet-native-win32-x64.tgz',
            sha256: 'c'.repeat(64),
            binary: 'dsc-pet-native.exe',
          },
          'darwin-universal': {
            url: 'https://example.invalid/dsc-pet-native-darwin-universal.tgz',
            sha256: 'e'.repeat(64),
            binary: 'dsc-pet-native',
          },
        },
      },
    }
    const callWarm = async (handler) => {
      const req = Object.assign(new EventEmitter(), { method: 'POST', url: PET_PATH + '/warm', headers: {}, setEncoding() {} })
      let code = 0
      const pending = handler(req, {
        headersSent: false,
        writeHead(c) { code = c; this.headersSent = true },
        end() {},
      })
      req.emit('data', '{}')
      req.emit('end')
      await pending
      return code
    }

    // 1) win32-x64에서 nativePet='off'면 warm 시에도 ensure('pet')을 절대 부르지 않는다
    {
      let ensureCalls = 0
      const winRt = createNativeRuntime({ platform: 'win32', arch: 'x64', baseDir: join(dir, 'win-off'), manifest })
      winRt.ensure = async () => { ensureCalls++; return { ok: false, ready: false, reason: 'unconfigured', version: '0.11.2', protocol: 1 } }
      const routes = new Map()
      const disposers = []
      hostApply(
        {
          effect(fn) { disposers.push(fn()) },
          webServer: { register(route) { routes.set(route.path, route); return () => routes.delete(route.path) } },
          connection: { requestRejection: () => undefined },
        },
        Config({ nativePet: 'off' }),
        {
          applyIcon: async () => ({}),
          nativeRuntime: winRt,
          petOptions: {
            exe: 'C:/dsh/DeepSeek Harness.exe',
            platform: 'win32',
            prepare: async () => 'ELECTRON_PET_BIN',
            spawnImpl: () => Object.assign(new EventEmitter(), { kill() {} }),
          },
        },
      )
      try {
        assert.equal(await callWarm(routes.get(PET_PATH).handler), 200)
        assert.equal(ensureCalls, 0)
      } finally {
        for (const d of disposers) d?.()
      }
    }

    // 2) darwin-arm64에서 nativeMacosTest false→true 전환 시 pet 실패 기록 초기화 + warm에서 allowUnverifiedMacos=true로 ensure('pet') 호출
    {
      const hostPetPlatform = process.platform === 'win32' ? 'win32' : 'darwin'
      const hostPetExe = hostPetPlatform === 'win32' ? 'C:/dsh/DeepSeek Harness.exe' : '/Applications/DSH.app/Contents/MacOS/DSH'
      let ensureCalls = 0
      let macosTest = false
      let mode = 'auto'
      const macRt = createNativeRuntime({
        platform: 'darwin',
        arch: 'arm64',
        baseDir: join(dir, 'mac-pet'),
        manifest,
        macVerified: () => macosTest,
      })
      macRt.recordFailure('pet', '0.11.2', 'ready-timeout')
      assert.equal(macRt.isFailed('pet', '0.11.2'), true)
      macRt.ensure = async (_comp, opts) => {
        ensureCalls++
        assert.equal(opts?.allowUnverifiedMacos, true)
        return { ok: false, ready: false, reason: 'unconfigured', version: '0.11.2', protocol: 1 }
      }
      const cfg = {
        nativeMutter: { get: () => 'auto' },
        nativePet: { get: () => mode },
        nativeMacosTest: { get: () => macosTest },
      }
      const routes = new Map()
      const disposers = []
      const mountHost = () => hostApply(
        {
          effect(fn) { disposers.push(fn()) },
          webServer: { register(route) { routes.set(route.path, route); return () => routes.delete(route.path) } },
          connection: { requestRejection: () => undefined },
        },
        cfg,
        {
          applyIcon: async () => ({}),
          nativeRuntime: macRt,
          petOptions: {
            exe: hostPetExe,
            platform: hostPetPlatform,
            prepare: async () => 'ELECTRON_PET_BIN',
            spawnImpl: () => Object.assign(new EventEmitter(), { kill() {} }),
          },
        },
      )
      mountHost()
      try {
        // nativeMacosTest=false: warm 해도 ensure 0회
        assert.equal(await callWarm(routes.get(PET_PATH).handler), 200)
        assert.equal(ensureCalls, 0)
        assert.equal(macRt.isFailed('pet', '0.11.2'), true)

        // 이전 시작된 가짜 Electron 프로세스를 내린 뒤 새 적용 인스턴스에서 false → true 전환 검증
        for (const d of disposers.splice(0)) d?.()
        macosTest = false
        mode = 'auto'
        mountHost()
        macosTest = true
        mode = 'on'
        assert.equal(await callWarm(routes.get(PET_PATH).handler), 200)
        assert.equal(macRt.isFailed('pet', '0.11.2'), false)
        assert.equal(ensureCalls, 1)
      } finally {
        for (const d of disposers) d?.()
      }
    }
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
