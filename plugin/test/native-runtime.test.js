import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { createServer } from 'node:http'
import { copyFile, mkdtemp, readdir, readFile, rm, stat, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { gzipSync } from 'node:zlib'
import {
  createNativeRuntime,
  defaultNativeBase,
  extractTgzSafe,
  hostArch,
  resolvePlatformTarget,
  verifyHello,
} from '../native-runtime.js'

test('hostArch treats x64 DSH emulated on Windows ARM64 as arm64 so the x64 sidecars stay off', () => {
  const qualcomm = 'ARMv8 (64-bit) Family 8 Model 2 Revision 201, Qualcomm Technologies Inc'
  assert.equal(hostArch('win32', 'x64', { PROCESSOR_ARCHITECTURE: 'AMD64', PROCESSOR_IDENTIFIER: qualcomm }), 'arm64', 'x64 에뮬레이션(Prism)')
  assert.equal(hostArch('win32', 'x64', { PROCESSOR_ARCHITEW6432: 'ARM64' }), 'arm64')
  assert.equal(hostArch('win32', 'x64', { PROCESSOR_IDENTIFIER: 'Intel64 Family 6 Model 183 Stepping 1, GenuineIntel' }), 'x64', '실제 x64 PC')
  assert.equal(hostArch('win32', 'x64', { PROCESSOR_IDENTIFIER: 'AMD64 Family 25 Model 97 Stepping 2, AuthenticAMD' }), 'x64')
  assert.equal(hostArch('win32', 'x64', {}), 'x64', '정보가 없으면 그대로')
  assert.equal(hostArch('win32', 'arm64', { PROCESSOR_IDENTIFIER: qualcomm }), 'arm64')
  assert.equal(hostArch('darwin', 'x64', { PROCESSOR_IDENTIFIER: 'ARMv8' }), 'x64', 'Windows 밖에서는 바꾸지 않음')
  assert.equal(resolvePlatformTarget({ components: {} }, 'pet', 'win32', hostArch('win32', 'x64', { PROCESSOR_IDENTIFIER: qualcomm })).reason, 'unsupported-platform')
})

const repoRoot = fileURLToPath(new URL('../../', import.meta.url))
const updateManifestScript = resolve(repoRoot, 'tools/update-native-manifest.mjs')
const defaultManifestPath = resolve(repoRoot, 'plugin/native-runtime.json')

/**
 * 실제 ustar tar + gzip(.tgz) 버퍼 생성 헬퍼.
 * @param {Array<{ name: string, content?: string | Buffer, type?: string, mode?: number, linkname?: string }>} entries
 */
function makeTgz(entries) {
  const blocks = []
  for (const entry of entries) {
    const type = entry.type ?? '0'
    const body = type === '0' || type === 'x' || type === 'L'
      ? Buffer.isBuffer(entry.content) ? entry.content : Buffer.from(entry.content ?? '')
      : Buffer.alloc(0)
    const header = Buffer.alloc(512)
    header.write(entry.name, 0, Math.min(100, Buffer.byteLength(entry.name)), 'utf8')
    const mode = (entry.mode ?? 0o755).toString(8).padStart(7, '0') + '\0'
    header.write(mode, 100, 8, 'ascii')
    header.write('0000000\0', 108, 8, 'ascii')
    header.write('0000000\0', 116, 8, 'ascii')
    header.write(body.length.toString(8).padStart(11, '0') + '\0', 124, 12, 'ascii')
    header.write('00000000000\0', 136, 12, 'ascii')
    header.write('        ', 148, 8, 'ascii')
    header.write(type, 156, 1, 'ascii')
    if (entry.linkname) {
      header.write(entry.linkname, 157, Math.min(100, Buffer.byteLength(entry.linkname)), 'utf8')
    }
    header.write('ustar\0' + '00', 257, 8, 'ascii')
    let sum = 0
    for (const byte of header) sum += byte
    header.write(sum.toString(8).padStart(6, '0') + '\0 ', 148, 8, 'ascii')
    blocks.push(header)
    if (body.length > 0) {
      blocks.push(body)
      const pad = (512 - (body.length % 512)) % 512
      if (pad > 0) blocks.push(Buffer.alloc(pad))
    }
  }
  blocks.push(Buffer.alloc(1024))
  return gzipSync(Buffer.concat(blocks))
}

/** @param {Buffer} buf */
const sha256Hex = (buf) => createHash('sha256').update(buf).digest('hex')

/**
 * 로컬 HTTP 테스트 서버 생성 (127.0.0.1 임의 포트, 요청 수·지연 지원)
 * @param {Record<string, Buffer | { body: Buffer, delayMs?: number, status?: number }>} routes
 */
async function startLocalServer(routes) {
  /** @type {Record<string, number>} */
  const hits = {}
  const server = createServer(async (req, res) => {
    const path = (req.url || '/').split('?')[0]
    hits[path] = (hits[path] || 0) + 1
    const route = routes[path]
    if (!route) {
      res.writeHead(404)
      res.end('not found')
      return
    }
    const spec = Buffer.isBuffer(route) ? { body: route, delayMs: 0, status: 200 } : route
    if (spec.delayMs) await new Promise((r) => setTimeout(r, spec.delayMs))
    res.writeHead(spec.status ?? 200, {
      'content-type': 'application/gzip',
      'content-length': spec.body.length,
    })
    res.end(spec.body)
  })
  await new Promise((resolveListen) => server.listen(0, '127.0.0.1', () => resolveListen(undefined)))
  const addr = server.address()
  assert.ok(addr && typeof addr === 'object')
  const baseUrl = `http://127.0.0.1:${addr.port}`
  const close = () => new Promise((resolveClose, rejectClose) => server.close((err) => (err ? rejectClose(err) : resolveClose(undefined))))
  return { baseUrl, hits, close }
}

/**
 * 테스트용 매니페스트 생성
 * @param {object} opts
 */
function buildManifest({
  helperVersion = '0.11.1',
  petVersion = '0.11.2',
  helperWin = { url: '', sha256: '', binary: 'dsc-helper.exe' },
  helperMac = { url: '', sha256: '', binary: 'dsc-helper' },
  petWin = { url: '', sha256: '', binary: 'dsc-pet-native.exe' },
  petMac = { url: '', sha256: '', binary: 'dsc-pet-native' },
  protocol = 1,
} = {}) {
  return {
    protocol,
    repo: 'noire113-dev/deepseek-chan-plugin-for-dsh-with-KR',
    helper: {
      protocol,
      version: helperVersion,
      targets: { 'win32-x64': helperWin, 'darwin-universal': helperMac },
    },
    pet: {
      protocol,
      version: petVersion,
      targets: { 'win32-x64': petWin, 'darwin-universal': petMac },
    },
  }
}

test('defaultNativeBase: 플랫폼별 저장 경로 규칙', () => {
  assert.equal(
    defaultNativeBase('win32', { LOCALAPPDATA: 'C:\\Users\\Test\\AppData\\Local' }),
    join('C:\\Users\\Test\\AppData\\Local', 'deepseek-harness-kr', 'native'),
  )
  assert.match(defaultNativeBase('darwin', {}), /Library[\\/]Application Support[\\/]deepseek-harness-kr[\\/]native$/)
  assert.match(defaultNativeBase('linux', {}), /\.cache[\\/]deepseek-harness-kr[\\/]native$/)
})

test('빈 플레이스홀더 매니페스트는 미설정 폴백(unconfigured)으로 처리되고 생성 시 부작용이 없다', async () => {
  const baseDir = await mkdtemp(join(tmpdir(), 'dsc-native-placeholder-'))
  const childBase = join(baseDir, 'not-created-yet')
  try {
    let fetched = 0
    const runtime = createNativeRuntime({
      platform: 'win32',
      arch: 'x64',
      baseDir: childBase,
      manifest: buildManifest(),
      fetchImpl: async () => { fetched++; return new Response('unexpected', { status: 500 }) },
    })
    // 생성 직후 디렉터리 생성이나 네트워크 호출이 전혀 없어야 한다
    await assert.rejects(stat(childBase))
    assert.equal(fetched, 0)

    const status = runtime.status()
    assert.equal(status.helper.phase, 'unavailable')
    assert.equal(status.helper.ready, false)
    assert.equal(status.helper.failed, false)
    assert.equal(status.helper.reason, 'unconfigured')
    assert.equal(status.pet.phase, 'unavailable')
    assert.equal(status.pet.reason, 'unconfigured')

    const helperRes = await runtime.ensure('helper')
    assert.deepEqual(
      { ok: helperRes.ok, reason: helperRes.ok ? null : helperRes.reason },
      { ok: false, reason: 'unconfigured' },
    )
    const petRes = await runtime.ensure('pet')
    assert.deepEqual(
      { ok: petRes.ok, reason: petRes.ok ? null : petRes.reason },
      { ok: false, reason: 'unconfigured' },
    )
    assert.equal(fetched, 0)
  } finally {
    await rm(baseDir, { recursive: true, force: true })
  }
})

test('기본 native-runtime.json은 릴리즈 SHA-256이 채워져 있고 생성 시 무부작용 + macOS 강제 레거시를 유지한다', async () => {
  const baseDir = await mkdtemp(join(tmpdir(), 'dsc-native-default-'))
  const childBase = join(baseDir, 'not-created-yet')
  try {
    const raw = JSON.parse(await readFile(defaultManifestPath, 'utf8'))
    assert.equal(raw.protocol, 1)
    for (const component of ['helper', 'pet']) {
      for (const targetKey of ['win32-x64', 'darwin-universal']) {
        const entry = raw[component].targets[targetKey]
        assert.match(entry.url, /^https:\/\/github\.com\/noire113-dev\/deepseek-chan-plugin-for-dsh-with-KR\/releases\/download\/native-v/)
        assert.match(entry.sha256, /^[0-9a-f]{64}$/)
        assert.ok(entry.binary.length > 0)
      }
    }

    let fetched = 0
    const winRuntime = createNativeRuntime({
      platform: 'win32',
      arch: 'x64',
      baseDir: childBase,
      fetchImpl: async () => { fetched++; return new Response('unexpected', { status: 500 }) },
    })
    await assert.rejects(stat(childBase))
    assert.equal(fetched, 0)
    const winStatus = winRuntime.status()
    assert.equal(winStatus.helper.phase, 'idle')
    assert.equal(winStatus.helper.ready, false)
    assert.equal(winStatus.helper.reason, null)
    assert.equal(winStatus.pet.phase, 'idle')
    assert.equal(winStatus.pet.ready, false)
    assert.equal(winStatus.pet.reason, null)

    const macRuntime = createNativeRuntime({
      platform: 'darwin',
      arch: 'arm64',
      baseDir: childBase,
      fetchImpl: async () => { fetched++; return new Response('unexpected', { status: 500 }) },
    })
    assert.equal(macRuntime.status().helper.reason, 'macos-unverified')
    assert.equal(macRuntime.status().pet.reason, 'macos-unverified')
    const macRes = await macRuntime.ensure('helper')
    assert.equal(macRes.ok, false)
    if (!macRes.ok) assert.equal(macRes.reason, 'macos-unverified')
    assert.equal(fetched, 0)
  } finally {
    await rm(baseDir, { recursive: true, force: true })
  }
})

test('정상 .tgz 다운로드 + SHA-256 검증 + 실행 파일 준비 및 캐시 재사용 (helper·pet 분리)', async () => {
  const baseDir = await mkdtemp(join(tmpdir(), 'dsc-native-ok-'))
  const helperPayload = Buffer.from('MZ-fake-dsc-helper-binary-v0.11.1')
  const petPayload = Buffer.from('MZ-fake-dsc-pet-native-binary-v0.11.2')
  const helperTgz = makeTgz([{ name: 'dsc-helper.exe', content: helperPayload, mode: 0o755 }])
  const petTgz = makeTgz([{ name: './dsc-pet-native.exe', content: petPayload, mode: 0o755 }])
  const server = await startLocalServer({
    '/dsc-helper-win32-x64.tgz': helperTgz,
    '/dsc-pet-native-win32-x64.tgz': petTgz,
  })
  try {
    const manifest = buildManifest({
      helperWin: { url: `${server.baseUrl}/dsc-helper-win32-x64.tgz`, sha256: sha256Hex(helperTgz), binary: 'dsc-helper.exe' },
      petWin: { url: `${server.baseUrl}/dsc-pet-native-win32-x64.tgz`, sha256: sha256Hex(petTgz), binary: 'dsc-pet-native.exe' },
    })
    const runtime = createNativeRuntime({ platform: 'win32', arch: 'x64', baseDir, manifest })
    assert.equal(runtime.status().helper.phase, 'idle')
    assert.equal(runtime.status().pet.phase, 'idle')

    const helperRes = await runtime.ensure('helper')
    assert.equal(helperRes.ok, true)
    assert.equal(helperRes.downloaded, true)
    assert.equal(helperRes.version, '0.11.1')
    assert.equal(helperRes.protocol, 1)
    assert.equal(helperRes.executable, join(baseDir, 'helper-0.11.1', 'dsc-helper.exe'))
    assert.deepEqual(await readFile(helperRes.executable), helperPayload)

    // helper만 설치되고 pet은 아직 idle이어야 한다
    const st1 = runtime.status()
    assert.equal(st1.helper.phase, 'ready')
    assert.equal(st1.helper.ready, true)
    assert.equal(st1.helper.failed, false)
    assert.equal(st1.helper.reason, null)
    assert.equal(st1.pet.phase, 'idle')
    assert.equal(st1.pet.ready, false)

    // 임시·락 파일이 남지 않았는지 확인
    const entries = await readdir(baseDir)
    assert.deepEqual(entries, ['helper-0.11.1'])

    // 새 인스턴스에서도 이미 설치된 바이너리를 그대로 재사용 (재다운로드 0회)
    const runtime2 = createNativeRuntime({ platform: 'win32', arch: 'x64', baseDir, manifest })
    assert.equal(runtime2.status().helper.ready, true)
    const reuseRes = await runtime2.ensure('helper')
    assert.equal(reuseRes.ok, true)
    assert.equal(reuseRes.downloaded, false)
    assert.equal(server.hits['/dsc-helper-win32-x64.tgz'], 1)

    // pet도 독립적으로 다운로드·준비 가능
    const petRes = await runtime2.ensure('pet')
    assert.equal(petRes.ok, true)
    assert.equal(petRes.downloaded, true)
    assert.equal(petRes.executable, join(baseDir, 'pet-0.11.2', 'dsc-pet-native.exe'))
    assert.deepEqual(await readFile(petRes.executable), petPayload)
    assert.equal(runtime2.status().pet.ready, true)
  } finally {
    await server.close()
    await rm(baseDir, { recursive: true, force: true })
  }
})

test('SHA-256 불일치 시 거절하고 임시 파일·스테이징·락 파일을 모두 정리한다', async () => {
  const baseDir = await mkdtemp(join(tmpdir(), 'dsc-native-badhash-'))
  const tgz = makeTgz([{ name: 'dsc-helper.exe', content: 'tampered-bytes' }])
  const server = await startLocalServer({ '/dsc-helper-win32-x64.tgz': tgz })
  try {
    const manifest = buildManifest({
      helperWin: {
        url: `${server.baseUrl}/dsc-helper-win32-x64.tgz`,
        sha256: 'a'.repeat(64),
        binary: 'dsc-helper.exe',
      },
    })
    const runtime = createNativeRuntime({ platform: 'win32', arch: 'x64', baseDir, manifest })
    await assert.rejects(
      runtime.ensure('helper'),
      (err) => err?.code === 'ERR_SHA256_MISMATCH' && /SHA-256/.test(err.message),
    )
    assert.equal(runtime.status().helper.phase, 'error')
    assert.equal(runtime.status().helper.ready, false)
    assert.deepEqual(await readdir(baseDir), [])
  } finally {
    await server.close()
    await rm(baseDir, { recursive: true, force: true })
  }
})

test('Zip/Tar Slip 방어: ../ 탈출, 절대 경로, 드라이브 문자, 심볼릭/하드 링크, PAX linkpath 모두 거절', async () => {
  const baseDir = await mkdtemp(join(tmpdir(), 'dsc-native-slip-'))
  try {
    const maliciousCases = [
      { label: 'relative .. escape', tgz: makeTgz([{ name: '../escape.txt', content: 'evil' }]), code: 'ERR_TAR_SLIP' },
      { label: 'nested .. escape', tgz: makeTgz([{ name: 'a/../../escape.txt', content: 'evil' }]), code: 'ERR_TAR_SLIP' },
      { label: 'backslash .. escape', tgz: makeTgz([{ name: '..\\escape.txt', content: 'evil' }]), code: 'ERR_TAR_SLIP' },
      { label: 'unix absolute path', tgz: makeTgz([{ name: '/etc/passwd', content: 'evil' }]), code: 'ERR_TAR_SLIP' },
      { label: 'windows absolute path', tgz: makeTgz([{ name: '\\Windows\\evil.dll', content: 'evil' }]), code: 'ERR_TAR_SLIP' },
      { label: 'windows drive prefix', tgz: makeTgz([{ name: 'C:/evil.exe', content: 'evil' }]), code: 'ERR_TAR_SLIP' },
      { label: 'symlink entry', tgz: makeTgz([{ name: 'dsc-helper.exe', type: '2', linkname: '/bin/sh' }]), code: 'ERR_TAR_SYMLINK' },
      { label: 'hardlink entry', tgz: makeTgz([{ name: 'dsc-helper.exe', type: '1', linkname: '../secret' }]), code: 'ERR_TAR_SYMLINK' },
      {
        label: 'PAX linkpath header',
        tgz: makeTgz([
          { name: 'PaxHeaders/x', type: 'x', content: '22 linkpath=/etc/hosts\n' },
          { name: 'dsc-helper.exe', content: 'x' },
        ]),
        code: 'ERR_TAR_SYMLINK',
      },
    ]

    for (const tc of maliciousCases) {
      const dest = join(baseDir, 'extract-' + tc.label.replace(/[^a-z0-9]/gi, '_'))
      await assert.rejects(
        extractTgzSafe(tc.tgz, dest),
        (err) => err?.code === tc.code,
        `case "${tc.label}" should fail with ${tc.code}`,
      )
    }

    // 실제 ensure() 경로에서도 SHA-256이 일치하는 악성 tar를 거절하고 임시 파일을 전부 정리하는지 확인
    const badTgz = makeTgz([{ name: '../escape.exe', content: 'evil' }])
    const server = await startLocalServer({ '/bad.tgz': badTgz })
    try {
      const runtimeBase = join(baseDir, 'runtime')
      const manifest = buildManifest({
        helperWin: { url: `${server.baseUrl}/bad.tgz`, sha256: sha256Hex(badTgz), binary: 'dsc-helper.exe' },
      })
      const runtime = createNativeRuntime({ platform: 'win32', arch: 'x64', baseDir: runtimeBase, manifest })
      await assert.rejects(runtime.ensure('helper'), (err) => err?.code === 'ERR_TAR_SLIP')
      assert.deepEqual(await readdir(runtimeBase), [])
      await assert.rejects(stat(join(baseDir, 'escape.exe')))
    } finally {
      await server.close()
    }
  } finally {
    await rm(baseDir, { recursive: true, force: true })
  }
})

test('동시 다운로드·다중 인스턴스 락 안전성 및 오래된(stale) 락 회수', async () => {
  const baseDir = await mkdtemp(join(tmpdir(), 'dsc-native-lock-'))
  const tgz = makeTgz([{ name: 'dsc-helper.exe', content: 'concurrent-binary-ok' }])
  const server = await startLocalServer({
    '/slow-helper.tgz': { body: tgz, delayMs: 120 },
  })
  try {
    const manifest = buildManifest({
      helperWin: { url: `${server.baseUrl}/slow-helper.tgz`, sha256: sha256Hex(tgz), binary: 'dsc-helper.exe' },
    })

    // 1) 서로 다른 두 DSH 인스턴스(서로 다른 runtime 객체, 같은 baseDir) + 동일 인스턴스 중복 호출 동시 실행
    const rtA = createNativeRuntime({ platform: 'win32', arch: 'x64', baseDir, manifest, lockPollMs: 15 })
    const rtB = createNativeRuntime({ platform: 'win32', arch: 'x64', baseDir, manifest, lockPollMs: 15 })
    const [resA1, resA2, resB] = await Promise.all([
      rtA.ensure('helper'),
      rtA.ensure('helper'),
      rtB.ensure('helper'),
    ])

    assert.equal(resA1.ok, true)
    assert.equal(resA2.ok, true)
    assert.equal(resB.ok, true)
    assert.equal(resA1.executable, resB.executable)
    // 락으로 직렬화되어 실제 HTTP 다운로드는 정확히 1회만 일어나야 한다
    assert.equal(server.hits['/slow-helper.tgz'], 1)
    assert.equal(Number(resA1.downloaded) + Number(resB.downloaded), 1)
    assert.deepEqual(await readdir(baseDir), ['helper-0.11.1'])

    // 2) 오래된(stale) 락 파일이 남아 있어도 자동 회수 후 정상 설치된다
    const baseDir2 = join(baseDir, 'stale-case')
    const rtStale = createNativeRuntime({
      platform: 'win32',
      arch: 'x64',
      baseDir: baseDir2,
      manifest,
      lockStaleMs: 100,
      lockPollMs: 15,
    })
    await rm(baseDir2, { recursive: true, force: true })
    const { mkdir } = await import('node:fs/promises')
    await mkdir(baseDir2, { recursive: true })
    const lockPath = join(baseDir2, 'helper-0.11.1.lock')
    await writeFile(lockPath, JSON.stringify({ pid: 999999, at: Date.now() - 60_000 }))
    const oldTime = new Date(Date.now() - 10_000)
    await utimes(lockPath, oldTime, oldTime)

    const resStale = await rtStale.ensure('helper')
    assert.equal(resStale.ok, true)
    assert.equal(resStale.downloaded, true)
    assert.deepEqual(await readdir(baseDir2), ['helper-0.11.1'])
  } finally {
    await server.close()
    await rm(baseDir, { recursive: true, force: true })
  }
})

test('failed-versions.json 영구 실패 기록: 인스턴스 재시작 후에도 유지되고 새 버전에서는 해제된다', async () => {
  const baseDir = await mkdtemp(join(tmpdir(), 'dsc-native-fail-'))
  const tgzV1 = makeTgz([{ name: 'dsc-helper.exe', content: 'v0.11.1' }])
  const tgzV2 = makeTgz([{ name: 'dsc-helper.exe', content: 'v0.11.2' }])
  const server = await startLocalServer({
    '/v1.tgz': tgzV1,
    '/v2.tgz': tgzV2,
  })
  try {
    const manifestV1 = buildManifest({
      helperVersion: '0.11.1',
      helperWin: { url: `${server.baseUrl}/v1.tgz`, sha256: sha256Hex(tgzV1), binary: 'dsc-helper.exe' },
    })
    const rt1 = createNativeRuntime({ platform: 'win32', arch: 'x64', baseDir, manifest: manifestV1 })
    assert.equal(rt1.isFailed('helper', '0.11.1'), false)

    rt1.recordFailure('helper', '0.11.1', 'STATUS_ILLEGAL_INSTRUCTION')
    assert.equal(rt1.isFailed('helper', '0.11.1'), true)
    assert.equal(rt1.isFailed('helper', '0.11.2'), false)
    assert.equal(rt1.isFailed('pet', '0.11.1'), false)

    // 새 런타임 인스턴스에서도 디스크 기록이 그대로 유지되어야 한다
    const rt2 = createNativeRuntime({ platform: 'win32', arch: 'x64', baseDir, manifest: manifestV1 })
    assert.equal(rt2.isFailed('helper', '0.11.1'), true)
    assert.equal(rt2.status().helper.phase, 'failed')
    assert.equal(rt2.status().helper.failed, true)
    assert.equal(rt2.status().helper.ready, false)
    assert.equal(rt2.status().helper.reason, 'STATUS_ILLEGAL_INSTRUCTION')

    const resBlocked = await rt2.ensure('helper')
    assert.equal(resBlocked.ok, false)
    if (!resBlocked.ok) {
      assert.equal(resBlocked.reason, 'failed-version')
      assert.equal(resBlocked.failureReason, 'STATUS_ILLEGAL_INSTRUCTION')
    }
    assert.equal(server.hits['/v1.tgz'] ?? 0, 0)

    // 새 버전(0.11.2)이 배포되면 실패 기록에 막히지 않고 정상 설치된다
    const manifestV2 = buildManifest({
      helperVersion: '0.11.2',
      helperWin: { url: `${server.baseUrl}/v2.tgz`, sha256: sha256Hex(tgzV2), binary: 'dsc-helper.exe' },
    })
    const rt3 = createNativeRuntime({ platform: 'win32', arch: 'x64', baseDir, manifest: manifestV2 })
    assert.equal(rt3.isFailed('helper', '0.11.2'), false)
    const resV2 = await rt3.ensure('helper')
    assert.equal(resV2.ok, true)
    assert.equal(resV2.version, '0.11.2')
    assert.equal(server.hits['/v2.tgz'], 1)
  } finally {
    await server.close()
    await rm(baseDir, { recursive: true, force: true })
  }
})

test('플랫폼 정책: macOS는 macVerified=false일 때 강제 legacy(macos-unverified), win32-arm64·Linux는 미지원', async () => {
  const baseDir = await mkdtemp(join(tmpdir(), 'dsc-native-plat-'))
  const macTgz = makeTgz([{ name: 'dsc-helper', content: 'macho-universal-stub', mode: 0o644 }])
  const server = await startLocalServer({ '/mac.tgz': macTgz })
  try {
    const manifest = buildManifest({
      helperMac: { url: `${server.baseUrl}/mac.tgz`, sha256: sha256Hex(macTgz), binary: 'dsc-helper' },
    })

    for (const arch of ['arm64', 'x64']) {
      const macLegacy = createNativeRuntime({ platform: 'darwin', arch, baseDir, manifest, macVerified: false })
      const res = await macLegacy.ensure('helper')
      assert.equal(res.ok, false)
      if (!res.ok) assert.equal(res.reason, 'macos-unverified')
      assert.equal(macLegacy.status().helper.reason, 'macos-unverified')
    }
    assert.equal(server.hits['/mac.tgz'] ?? 0, 0)

    for (const [platform, arch] of [['win32', 'arm64'], ['linux', 'x64'], ['linux', 'arm64']]) {
      const unsupported = createNativeRuntime({ platform, arch, baseDir, manifest, macVerified: true })
      const res = await unsupported.ensure('helper')
      assert.equal(res.ok, false)
      if (!res.ok) assert.equal(res.reason, 'unsupported-platform')
      assert.equal(unsupported.status().helper.reason, 'unsupported-platform')
    }
    assert.equal(server.hits['/mac.tgz'] ?? 0, 0)

    // macVerified: true로 명시하면 darwin-universal 타깃이 정상 설치된다
    const macEnabled = createNativeRuntime({ platform: 'darwin', arch: 'arm64', baseDir, manifest, macVerified: true })
    const resMac = await macEnabled.ensure('helper')
    assert.equal(resMac.ok, true)
    assert.equal(resMac.targetKey, 'darwin-universal')
    assert.equal(resMac.executable, join(baseDir, 'helper-0.11.1', 'dsc-helper'))
    assert.equal(server.hits['/mac.tgz'], 1)
    assert.equal(resolvePlatformTarget(manifest, 'helper', 'darwin', 'x64', true).ok, true)
  } finally {
    await server.close()
    await rm(baseDir, { recursive: true, force: true })
  }
})

test('verifyHello: M3 핸드셰이크 프로토콜 일치/불일치 검사', () => {
  assert.deepEqual(verifyHello({ type: 'hello', protocol: 1, version: '0.11.1' }, 1), {
    ok: true,
    reason: null,
    protocol: 1,
    version: '0.11.1',
  })
  assert.deepEqual(verifyHello({ type: 'hello', protocol: 2, version: '0.12.0' }, 1), {
    ok: false,
    reason: 'protocol-mismatch',
    protocol: 2,
    version: '0.12.0',
  })
  assert.deepEqual(verifyHello({ type: 'hello', protocol: '1' }, 1), {
    ok: false,
    reason: 'protocol-mismatch',
    protocol: null,
    version: null,
  })
  assert.deepEqual(verifyHello({ type: 'ready', protocol: 1 }, 1), {
    ok: false,
    reason: 'unexpected-type',
    protocol: 1,
    version: null,
  })
  assert.equal(verifyHello(null, 1).reason, 'invalid-message')
  assert.equal(verifyHello('hello', 1).reason, 'invalid-message')
  assert.equal(verifyHello([], 1).reason, 'invalid-message')
})

test('tools/update-native-manifest.mjs CLI 라운드트립: 결정적 갱신 + native-runtime.js 연동', async () => {
  const workDir = await mkdtemp(join(tmpdir(), 'dsc-manifest-cli-'))
  const helperWinTgz = makeTgz([{ name: 'dsc-helper.exe', content: 'helper-win-bin' }])
  const helperMacTgz = makeTgz([{ name: 'dsc-helper', content: 'helper-mac-bin' }])
  const petWinTgz = makeTgz([{ name: 'dsc-pet-native.exe', content: 'pet-win-bin' }])
  const petMacTgz = makeTgz([{ name: 'dsc-pet-native', content: 'pet-mac-bin' }])
  const sumsText = [
    `${sha256Hex(helperWinTgz)}  dsc-helper-win32-x64.tgz`,
    `${sha256Hex(helperMacTgz)}  ./dsc-helper-darwin-universal.tgz`,
    `${sha256Hex(petWinTgz)} *dsc-pet-native-win32-x64.tgz`,
    `${sha256Hex(petMacTgz)}  dsc-pet-native-darwin-universal.tgz`,
  ].join('\n') + '\n'

  const server = await startLocalServer({
    '/dsc-helper-win32-x64.tgz': helperWinTgz,
    '/dsc-pet-native-win32-x64.tgz': petWinTgz,
  })

  try {
    const manifestPath = join(workDir, 'native-runtime.json')
    const sumsPath = join(workDir, 'SHA256SUMS.txt')
    await copyFile(defaultManifestPath, manifestPath)
    const beforeManifest = JSON.parse(await readFile(manifestPath, 'utf8'))
    await writeFile(sumsPath, sumsText, 'utf8')

    // 1) helper 갱신 (기본 GitHub Release 불변 URL 확인)
    execFileSync(process.execPath, [
      updateManifestScript,
      '--manifest', manifestPath,
      '--component', 'helper',
      '--version', '0.11.1',
      '--tag', 'native-v0.11.1',
      '--sums', sumsPath,
    ], { stdio: 'pipe' })

    const firstRaw = await readFile(manifestPath, 'utf8')
    const afterHelper = JSON.parse(firstRaw)
    assert.equal(afterHelper.protocol, 1)
    assert.equal(afterHelper.helper.version, '0.11.1')
    assert.equal(
      afterHelper.helper.targets['win32-x64'].url,
      'https://github.com/noire113-dev/deepseek-chan-plugin-for-dsh-with-KR/releases/download/native-v0.11.1/dsc-helper-win32-x64.tgz',
    )
    assert.equal(afterHelper.helper.targets['win32-x64'].sha256, sha256Hex(helperWinTgz))
    assert.equal(afterHelper.helper.targets['win32-x64'].binary, 'dsc-helper.exe')
    assert.equal(
      afterHelper.helper.targets['darwin-universal'].url,
      'https://github.com/noire113-dev/deepseek-chan-plugin-for-dsh-with-KR/releases/download/native-v0.11.1/dsc-helper-darwin-universal.tgz',
    )
    assert.equal(afterHelper.helper.targets['darwin-universal'].sha256, sha256Hex(helperMacTgz))
    // pet은 아직 건드리지 않았으므로 기존 상태 그대로 유지
    assert.deepEqual(afterHelper.pet, beforeManifest.pet)

    // 2) 같은 입력으로 재실행 시 바이트 단위 결정성 보장
    execFileSync(process.execPath, [
      updateManifestScript,
      '--manifest', manifestPath,
      '--component', 'helper',
      '--version', '0.11.1',
      '--tag', 'native-v0.11.1',
      '--sums', sumsPath,
    ], { stdio: 'pipe' })
    assert.equal(await readFile(manifestPath, 'utf8'), firstRaw)

    // 3) --base-url로 로컬 서버 주소를 넣어 실제 createNativeRuntime.ensure() 라운드트립까지 검증
    execFileSync(process.execPath, [
      updateManifestScript,
      '--manifest', manifestPath,
      '--component', 'helper',
      '--version', '0.11.1',
      '--tag', 'native-v0.11.1',
      '--sums', sumsPath,
      '--base-url', server.baseUrl,
    ], { stdio: 'pipe' })
    execFileSync(process.execPath, [
      updateManifestScript,
      '--manifest', manifestPath,
      '--component', 'pet',
      '--version', '0.11.2',
      '--tag', 'native-v0.11.2',
      '--sums', sumsPath,
      '--base-url', server.baseUrl,
    ], { stdio: 'pipe' })

    const updatedManifest = JSON.parse(await readFile(manifestPath, 'utf8'))
    const runtime = createNativeRuntime({
      platform: 'win32',
      arch: 'x64',
      baseDir: join(workDir, 'cache'),
      manifest: updatedManifest,
    })
    const h = await runtime.ensure('helper')
    const p = await runtime.ensure('pet')
    assert.equal(h.ok, true)
    assert.equal(p.ok, true)
    assert.equal(await readFile(h.executable, 'utf8'), 'helper-win-bin')
    assert.equal(await readFile(p.executable, 'utf8'), 'pet-win-bin')
  } finally {
    await server.close()
    await rm(workDir, { recursive: true, force: true })
  }
})

test('status(): 다운로드 진행 중 phase=downloading과 바이트 진행률을 실시간 노출한다', async () => {
  const baseDir = await mkdtemp(join(tmpdir(), 'dsc-native-progress-'))
  const tgz = makeTgz([{ name: 'dsc-helper.exe', content: Buffer.alloc(64 * 1024, 0x41) }])
  const half = Math.floor(tgz.length / 2)
  /** @type {(() => void) | null} */
  let releaseSecondChunk = null
  const firstChunkSent = new Promise((resolveSent) => {
    // resolved inside request handler
    releaseSecondChunk = () => resolveSent(undefined)
  })
  /** @type {(() => void) | null} */
  let sendRest = null
  const server = createServer((req, res) => {
    res.writeHead(200, { 'content-type': 'application/gzip', 'content-length': tgz.length })
    res.write(tgz.subarray(0, half), () => {
      releaseSecondChunk?.()
    })
    new Promise((resolveRest) => { sendRest = () => resolveRest(undefined) }).then(() => {
      res.end(tgz.subarray(half))
    })
  })
  await new Promise((r) => server.listen(0, '127.0.0.1', () => r(undefined)))
  const addr = server.address()
  assert.ok(addr && typeof addr === 'object')
  try {
    const manifest = buildManifest({
      helperWin: { url: `http://127.0.0.1:${addr.port}/helper.tgz`, sha256: sha256Hex(tgz), binary: 'dsc-helper.exe' },
    })
    const runtime = createNativeRuntime({ platform: 'win32', arch: 'x64', baseDir, manifest })
    const ensurePromise = runtime.ensure('helper')
    await firstChunkSent
    // 첫 청크가 스트림에 도착할 때까지 잠깐 대기 후 진행 상태 확인
    const deadline = Date.now() + 2000
    while (Date.now() < deadline && runtime.status().helper.progress.done === 0) {
      await new Promise((r) => setTimeout(r, 10))
    }
    const mid = runtime.status().helper
    assert.equal(mid.phase, 'downloading')
    assert.equal(mid.ready, false)
    assert.equal(mid.progress.total, tgz.length)
    assert.ok(mid.progress.done > 0 && mid.progress.done < tgz.length)
    assert.ok(mid.progress.ratio > 0 && mid.progress.ratio < 1)

    sendRest?.()
    const done = await ensurePromise
    assert.equal(done.ok, true)
    assert.equal(runtime.status().helper.phase, 'ready')
    assert.equal(runtime.status().helper.ready, true)
    assert.equal(runtime.status().helper.progress.ratio, 1)
  } finally {
    sendRest?.()
    await new Promise((r) => server.close(() => r(undefined)))
    await rm(baseDir, { recursive: true, force: true })
  }
})

test('S9 호환: plugin/native-runtime.js는 동적 import 없이 정적 import만 사용한다', async () => {
  const source = await readFile(resolve(repoRoot, 'plugin/native-runtime.js'), 'utf8')
  assert.equal(/\bimport\s*\(/.test(source), false, '동적 import()가 없어야 한다')
  const staticImport = /^[ \t]*(?:import|export)\b[^'"]*?['"](\.{1,2}\/[^'"]*)['"]/gm
  const rels = [...source.matchAll(staticImport)].map((m) => m[1])
  assert.deepEqual(rels, ['./native-runtime.json'])
})

test('동적 macVerified 콜백 · 호출별 allowUnverifiedMacos · clearFailures() 동작 검증', async () => {
  const baseDir = await mkdtemp(join(tmpdir(), 'dsc-native-mac-dyn-'))
  const macHelperTgz = makeTgz([{ name: 'dsc-helper', content: 'macho-helper-bin', mode: 0o755 }])
  const macPetTgz = makeTgz([{ name: 'dsc-pet-native', content: 'macho-pet-bin', mode: 0o755 }])
  const server = await startLocalServer({
    '/mac-helper.tgz': macHelperTgz,
    '/mac-pet.tgz': macPetTgz,
  })
  try {
    const manifest = buildManifest({
      helperMac: { url: `${server.baseUrl}/mac-helper.tgz`, sha256: sha256Hex(macHelperTgz), binary: 'dsc-helper' },
      petMac: { url: `${server.baseUrl}/mac-pet.tgz`, sha256: sha256Hex(macPetTgz), binary: 'dsc-pet-native' },
    })

    let macOptIn = false
    const rt = createNativeRuntime({
      platform: 'darwin',
      arch: 'arm64',
      baseDir,
      manifest,
      macVerified: () => macOptIn,
    })

    // 1) 실패 파일이 없을 때 clearFailures()는 디스크에 아무 파일도 쓰지 않는다
    rt.clearFailures()
    await assert.rejects(stat(join(baseDir, 'failed-versions.json')))

    // 2) macOptIn=false일 때는 macos-unverified, 호출별 allowUnverifiedMacos=true는 즉시 허용
    assert.equal(rt.platform, 'darwin')
    assert.equal(rt.arch, 'arm64')
    assert.equal(rt.status().macVerified, false)
    assert.equal(rt.status().helper.reason, 'macos-unverified')
    assert.equal(rt.check('helper').reason, 'macos-unverified')
    assert.equal(rt.check('helper', { allowUnverifiedMacos: true }).ok, true)
    assert.equal(rt.status({ allowUnverifiedMacos: true }).macVerified, true)
    assert.equal(rt.status({ allowUnverifiedMacos: true }).helper.phase, 'idle')

    // 3) 동적 콜백을 true로 전환하면 재시작 없이 즉시 macOS universal 바이너리 설치 가능
    macOptIn = true
    assert.equal(rt.status().macVerified, true)
    const installed = await rt.ensure('helper')
    assert.equal(installed.ok, true)
    assert.equal(installed.targetKey, 'darwin-universal')
    assert.equal(server.hits['/mac-helper.tgz'], 1)

    // 4) 실패 기록 후 macOptIn을 false로 내리면 status()는 failed 대신 unavailable/macos-unverified로 표시
    rt.recordFailure('helper', '0.11.1', 'SIGILL')
    rt.recordFailure('pet', '0.11.2', 'ready-timeout')
    assert.equal(rt.status().helper.phase, 'failed')
    macOptIn = false
    assert.equal(rt.status().helper.phase, 'unavailable')
    assert.equal(rt.status().helper.reason, 'macos-unverified')

    // 5) clearFailures('helper')는 helper만 비우고, clearFailures()는 남은 pet까지 모두 비운다
    macOptIn = true
    rt.clearFailures('helper')
    assert.equal(rt.isFailed('helper', '0.11.1'), false)
    assert.equal(rt.isFailed('pet', '0.11.2'), true)
    assert.equal(rt.status().helper.phase, 'ready')

    rt.clearFailures()
    assert.equal(rt.isFailed('pet', '0.11.2'), false)
    assert.equal(rt.status().pet.phase, 'idle')
    // 디스크에도 초기화된 상태가 반영되어 새 인스턴스에서도 실패가 남아 있지 않다
    const rtReloaded = createNativeRuntime({ platform: 'darwin', arch: 'arm64', baseDir, manifest, macVerified: true })
    assert.equal(rtReloaded.isFailed('helper', '0.11.1'), false)
    assert.equal(rtReloaded.isFailed('pet', '0.11.2'), false)
  } finally {
    await server.close()
    await rm(baseDir, { recursive: true, force: true })
  }
})
