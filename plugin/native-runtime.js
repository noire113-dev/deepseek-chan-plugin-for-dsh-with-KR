// @ts-check
// 네이티브 사이드카(dsc-helper, dsc-pet-native) 온디맨드 내려받기·검증·실패 기록 관리자.
// - DSH 기동 시점에는 절대 내려받지 않고, 사용자가 해당 기능을 실제로 켤 때만 ensure(component)를 호출한다.
// - macOS는 macVerified === true가 명시될 때까지 legacy 폴백(macos-unverified)으로 강제한다(M1).
// - win32-arm64·Linux 등 미지원 플랫폼은 unsupported-platform을 반환해 legacy로 유지한다(S14).
//   x64 DSH가 ARM64 Windows에서 에뮬레이션으로 돌 때도 hostArch()로 win32-arm64로 본다.
// - .tgz를 고유 임시 파일로 내려받아 SHA-256을 엄격히 검증하고, 경로 탈출·링크를 차단한 뒤 원자적으로 설치한다(S8).
// - 실행 중 크래시/명령어 오류(STATUS_ILLEGAL_INSTRUCTION 등)가 난 버전은 failed-versions.json에 영구 기록해
//   새 바이너리 버전이 나올 때까지 legacy로 폴백한다(M10, M11).
import { createHash, randomUUID } from 'node:crypto'
import { createWriteStream, existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { chmod, mkdir, open, readFile, rename, rm, stat, unlink, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { gunzipSync } from 'node:zlib'
import defaultManifest from './native-runtime.json' with { type: 'json' }

/** 기본 네이티브 IPC 핸드셰이크 프로토콜 버전(M3) */
export const DEFAULT_PROTOCOL = 1

/** 지원하는 네이티브 구성요소 이름 목록 */
export const COMPONENTS = /** @type {const} */ (['helper', 'pet'])

const SHA256_HEX = /^[0-9a-f]{64}$/i
const DRIVE_PREFIX = /^[a-zA-Z]:/
const SAFE_SEGMENT = /^[A-Za-z0-9._-]+$/

/**
 * @typedef {'helper' | 'pet'} NativeComponent
 * @typedef {{ url: string, sha256: string, binary: string, protocol?: number, version?: string }} NativeTargetEntry
 * @typedef {{ protocol?: number, version: string, targets: Record<string, NativeTargetEntry | undefined> }} NativeComponentManifest
 * @typedef {{ protocol?: number, repo?: string, helper: NativeComponentManifest, pet: NativeComponentManifest }} NativeManifest
 * @typedef {{ reason: string, at: string }} FailureRecord
 * @typedef {{ helper: Record<string, FailureRecord>, pet: Record<string, FailureRecord> }} FailureStore
 * @typedef {'idle' | 'downloading' | 'verifying' | 'extracting' | 'ready' | 'error' | 'unavailable' | 'failed'} ComponentPhase
 * @typedef {{ done: number, total: number, ratio: number }} ProgressInfo
 * @typedef {{
 *   component: NativeComponent,
 *   version: string | null,
 *   protocol: number,
 *   phase: ComponentPhase,
 *   progress: ProgressInfo,
 *   ready: boolean,
 *   failed: boolean,
 *   reason: string | null,
 *   executable: string | null,
 * }} ComponentStatus
 * @typedef {{
 *   ok: true,
 *   reason: null,
 *   platformKey: string,
 *   targetKey: string,
 *   version: string,
 *   protocol: number,
 *   target: { url: string, sha256: string, binary: string },
 * } | {
 *   ok: false,
 *   reason: 'macos-unverified' | 'unsupported-platform' | 'unconfigured',
 *   platformKey: string,
 *   targetKey: string | null,
 *   version: string | null,
 *   protocol: number,
 *   target: null,
 * }} PlatformResolution
 * @typedef {{
 *   ok: true,
 *   ready: true,
 *   executable: string,
 *   dir: string,
 *   version: string,
 *   protocol: number,
 *   targetKey: string,
 *   sha256: string,
 *   downloaded: boolean,
 * } | {
 *   ok: false,
 *   ready: false,
 *   reason: 'macos-unverified' | 'unsupported-platform' | 'unconfigured' | 'failed-version',
 *   version: string | null,
 *   protocol: number,
 *   failureReason?: string,
 * }} EnsureResult
 * @typedef {{
 *   ok: true,
 *   ready: true,
 *   reason: null,
 *   executable: string,
 *   dir: string,
 *   version: string,
 *   protocol: number,
 *   targetKey: string,
 *   sha256: string,
 * } | {
 *   ok: true,
 *   ready: false,
 *   reason: 'not-installed',
 *   executable: null,
 *   dir: string,
 *   version: string,
 *   protocol: number,
 *   targetKey: string,
 *   sha256: string,
 * } | {
 *   ok: false,
 *   ready: false,
 *   reason: 'macos-unverified' | 'unsupported-platform' | 'unconfigured' | 'failed-version',
 *   executable: null,
 *   dir: null,
 *   version: string | null,
 *   protocol: number,
 *   targetKey: string | null,
 *   sha256: null,
 *   failureReason?: string,
 * }} CheckResult
 * @typedef {{
 *   ok: true,
 *   reason: null,
 *   protocol: number,
 *   version: string | null,
 * } | {
 *   ok: false,
 *   reason: 'invalid-message' | 'unexpected-type' | 'protocol-mismatch' | 'invalid-expected-protocol',
 *   protocol: number | null,
 *   version: string | null,
 * }} HelloVerification
 */

/**
 * 오류 코드가 붙은 Error 생성
 * @param {string} code
 * @param {string} message
 * @returns {Error & { code: string }}
 */
function codedError(code, message) {
  return Object.assign(new Error(message), { code })
}

/**
 * 구성요소 이름 검증
 * @param {string} component
 * @returns {asserts component is NativeComponent}
 */
function assertComponent(component) {
  if (component !== 'helper' && component !== 'pet') {
    throw codedError('ERR_INVALID_COMPONENT', `알 수 없는 네이티브 구성요소입니다: ${String(component)}`)
  }
}

/**
 * 네이티브 바이너리 기본 저장 폴더
 * - Windows: %LOCALAPPDATA%\deepseek-harness-kr\native
 * - macOS:   ~/Library/Application Support/deepseek-harness-kr/native
 * - 기타:    ~/.cache/deepseek-harness-kr/native
 * @param {string} [platform]
 * @param {Record<string, string | undefined>} [env]
 * @returns {string}
 */
export function defaultNativeBase(platform = process.platform, env = process.env) {
  if (platform === 'darwin') {
    return join(homedir(), 'Library', 'Application Support', 'deepseek-harness-kr', 'native')
  }
  if (platform === 'win32' && env.LOCALAPPDATA) {
    return join(env.LOCALAPPDATA, 'deepseek-harness-kr', 'native')
  }
  return join(homedir(), '.cache', 'deepseek-harness-kr', 'native')
}

/**
 * M3 기동 핸드셰이크 검사: `{ type: 'hello', protocol: expectedProtocol, ... }`
 * @param {unknown} message
 * @param {number} [expectedProtocol]
 * @returns {HelloVerification}
 */
export function verifyHello(message, expectedProtocol = DEFAULT_PROTOCOL) {
  if (!Number.isSafeInteger(expectedProtocol) || expectedProtocol <= 0) {
    return { ok: false, reason: 'invalid-expected-protocol', protocol: null, version: null }
  }
  if (!message || typeof message !== 'object' || Array.isArray(message)) {
    return { ok: false, reason: 'invalid-message', protocol: null, version: null }
  }
  const record = /** @type {Record<string, unknown>} */ (message)
  const protocol = typeof record.protocol === 'number' ? record.protocol : null
  const version = typeof record.version === 'string' ? record.version : null
  if (record.type !== 'hello') {
    return { ok: false, reason: 'unexpected-type', protocol, version }
  }
  if (record.protocol !== expectedProtocol) {
    return { ok: false, reason: 'protocol-mismatch', protocol, version }
  }
  return { ok: true, reason: null, protocol: record.protocol, version }
}

/**
 * 안전한 다운로드 URL인지 확인 (빈 값·플레이스홀더·비 HTTP 스킴 거절)
 * @param {unknown} value
 * @returns {value is string}
 */
function isValidDownloadUrl(value) {
  if (typeof value !== 'string') return false
  const trimmed = value.trim()
  if (!trimmed || /[<>]/.test(trimmed)) return false
  try {
    const parsed = new URL(trimmed)
    return (parsed.protocol === 'https:' || parsed.protocol === 'http:') && Boolean(parsed.hostname)
  } catch {
    return false
  }
}

/**
 * 경로 이탈 위험이 없는 단일 실행 파일명인지 확인
 * @param {unknown} value
 * @returns {value is string}
 */
function isSafeBinaryName(value) {
  if (typeof value !== 'string') return false
  const trimmed = value.trim()
  if (!trimmed || trimmed === '.' || trimmed === '..') return false
  if (trimmed.includes('/') || trimmed.includes('\\') || trimmed.includes('\0') || DRIVE_PREFIX.test(trimmed)) return false
  return SAFE_SEGMENT.test(trimmed)
}

/**
 * 디렉터리 이름 조각으로 안전한 버전 문자열인지 확인
 * @param {unknown} value
 * @returns {value is string}
 */
function isSafeVersion(value) {
  if (typeof value !== 'string') return false
  const trimmed = value.trim()
  if (!trimmed || trimmed === '.' || trimmed === '..') return false
  return SAFE_SEGMENT.test(trimmed)
}

/**
 * 네이티브 사이드카를 고를 때 쓰는 실제 하드웨어 아키텍처.
 * Windows on ARM 에서 x64 에뮬레이션으로 도는 DSH(x64 빌드)는 process.arch·os.machine() 이 x64 로 보이지만,
 * PROCESSOR_IDENTIFIER 에는 실제 CPU(`ARMv8 (64-bit) …`)가 남는다. 이때 arm64 로 보아 win32-arm64(미지원)로 처리해
 * x64 사이드카를 에뮬레이션으로 돌리지 않고 기존 엔진(Electron 펫 · node-llama-cpp)을 유지한다.
 * (x64 사이드카를 ARM64 에뮬레이션으로 띄우면 펫 창이 숨김 상태로 남아 캐릭터가 사라지는 문제가 있었다)
 * @param {string} [platform] @param {string} [arch] @param {Record<string, string | undefined>} [env]
 * @returns {string}
 */
export function hostArch(platform = process.platform, arch = process.arch, env = process.env) {
  if (platform !== 'win32' || arch !== 'x64') return arch
  if (/^ARM/i.test(env.PROCESSOR_IDENTIFIER ?? '') || /^ARM64$/i.test(env.PROCESSOR_ARCHITEW6432 ?? '')) return 'arm64'
  return arch
}

/**
 * 현재 플랫폼·아키텍처·macVerified 정책에 따라 매니페스트 대상 항목을 결정한다.
 * @param {NativeManifest} manifest
 * @param {NativeComponent} component
 * @param {string} [platform]
 * @param {string} [arch]
 * @param {boolean} [macVerified]
 * @returns {PlatformResolution}
 */
export function resolvePlatformTarget(
  manifest,
  component,
  platform = process.platform,
  arch = hostArch(platform),
  macVerified = false,
) {
  assertComponent(component)
  const platformKey = `${platform}-${arch}`
  const comp = manifest?.[component]
  const protocol = typeof comp?.protocol === 'number'
    ? comp.protocol
    : (typeof manifest?.protocol === 'number' ? manifest.protocol : DEFAULT_PROTOCOL)
  const compVersion = isSafeVersion(comp?.version) ? comp.version.trim() : null

  /** @type {string[]} */
  let candidateKeys
  if (platform === 'win32' && arch === 'x64') {
    candidateKeys = ['win32-x64']
  } else if (platform === 'darwin' && (arch === 'arm64' || arch === 'x64')) {
    if (macVerified !== true) {
      return { ok: false, reason: 'macos-unverified', platformKey, targetKey: null, version: compVersion, protocol, target: null }
    }
    candidateKeys = [`darwin-${arch}`, 'darwin-universal']
  } else {
    return { ok: false, reason: 'unsupported-platform', platformKey, targetKey: null, version: compVersion, protocol, target: null }
  }

  const targets = comp?.targets && typeof comp.targets === 'object' ? comp.targets : null
  /** @type {string | null} */
  let matchedKey = null
  /** @type {NativeTargetEntry | null} */
  let matchedEntry = null
  if (targets) {
    for (const key of candidateKeys) {
      const entry = targets[key]
      if (entry && typeof entry === 'object') {
        matchedKey = key
        matchedEntry = entry
        break
      }
    }
  }

  const effectiveVersion = isSafeVersion(matchedEntry?.version) ? matchedEntry.version.trim() : compVersion
  const effectiveProtocol = typeof matchedEntry?.protocol === 'number' ? matchedEntry.protocol : protocol

  if (
    !matchedKey ||
    !matchedEntry ||
    !effectiveVersion ||
    !isValidDownloadUrl(matchedEntry.url) ||
    typeof matchedEntry.sha256 !== 'string' ||
    !SHA256_HEX.test(matchedEntry.sha256.trim()) ||
    !isSafeBinaryName(matchedEntry.binary)
  ) {
    return {
      ok: false,
      reason: 'unconfigured',
      platformKey,
      targetKey: matchedKey,
      version: effectiveVersion,
      protocol: effectiveProtocol,
      target: null,
    }
  }

  return {
    ok: true,
    reason: null,
    platformKey,
    targetKey: matchedKey,
    version: effectiveVersion,
    protocol: effectiveProtocol,
    target: {
      url: matchedEntry.url.trim(),
      sha256: matchedEntry.sha256.trim().toLowerCase(),
      binary: matchedEntry.binary.trim(),
    },
  }
}

/**
 * 512바이트 tar 블록이 전부 0(아카이브 끝 표시)인지 확인
 * @param {Buffer} buf
 * @param {number} offset
 */
function isZeroBlock(buf, offset) {
  for (let i = 0; i < 512; i++) {
    if (buf[offset + i] !== 0) return false
  }
  return true
}

/**
 * PAX 확장 헤더(type 'x')에서 path/linkpath 레코드 추출
 * @param {Buffer} body
 * @returns {{ path: string | null, hasLinkPath: boolean }}
 */
function parsePaxHeader(body) {
  /** @type {string | null} */
  let path = null
  let hasLinkPath = false
  let pos = 0
  while (pos < body.length) {
    const space = body.indexOf(0x20, pos)
    if (space < 0) break
    const len = Number.parseInt(body.subarray(pos, space).toString('ascii'), 10)
    if (!Number.isFinite(len) || len <= 0 || pos + len > body.length) break
    const record = body.subarray(space + 1, pos + len).toString('utf8').replace(/\n$/, '')
    const eq = record.indexOf('=')
    if (eq > 0) {
      const key = record.slice(0, eq)
      const value = record.slice(eq + 1)
      if (key === 'path') path = value
      else if (key === 'linkpath') hasLinkPath = true
    }
    pos += len
  }
  return { path, hasLinkPath }
}

/**
 * 압축 항목 경로를 검증해 dest 내부의 안전한 절대 경로로 변환한다.
 * `..`, 절대경로(`/`, `\`), 드라이브 문자(`C:`), NUL 바이트를 모두 거절한다.
 * @param {string} rawName
 * @param {string} root
 * @param {string} type
 * @returns {string | null}
 */
function sanitizeArchivePath(rawName, root, type) {
  if (!rawName || rawName.includes('\0')) {
    throw codedError('ERR_TAR_SLIP', `잘못된 압축 항목 경로입니다: ${JSON.stringify(rawName)}`)
  }
  if (rawName.startsWith('/') || rawName.startsWith('\\')) {
    throw codedError('ERR_TAR_SLIP', `절대 경로는 허용되지 않습니다: ${rawName}`)
  }
  if (DRIVE_PREFIX.test(rawName)) {
    throw codedError('ERR_TAR_SLIP', `드라이브 경로는 허용되지 않습니다: ${rawName}`)
  }
  const rawParts = rawName.split(/[/\\]/)
  /** @type {string[]} */
  const parts = []
  for (const segment of rawParts) {
    if (segment === '..') {
      throw codedError('ERR_TAR_SLIP', `상위 폴더 탈출(..)은 허용되지 않습니다: ${rawName}`)
    }
    if (DRIVE_PREFIX.test(segment)) {
      throw codedError('ERR_TAR_SLIP', `드라이브 경로는 허용되지 않습니다: ${rawName}`)
    }
    if (!segment || segment === '.') continue
    parts.push(segment)
  }
  if (parts.length === 0) {
    if (type === '5') return null
    throw codedError('ERR_TAR_SLIP', `비어 있는 파일 경로는 허용되지 않습니다: ${rawName}`)
  }
  const target = resolve(root, ...parts)
  const rel = relative(root, target)
  if (!rel || rel === '..' || rel.startsWith('..' + sep) || isAbsolute(rel)) {
    throw codedError('ERR_TAR_SLIP', `압축 안 경로가 폴더 밖을 가리킵니다: ${rawName}`)
  }
  return target
}

/**
 * 안전한 .tgz 압축 풀기 (일반 파일·디렉터리만 허용, `..`·절대경로·드라이브 문자·심볼릭/하드링크·특수파일은 모두 거절).
 * @param {Buffer} tgz
 * @param {string} dest
 * @returns {Promise<number>} 쓴 파일 수
 */
export async function extractTgzSafe(tgz, dest) {
  const tar = gunzipSync(tgz)
  /** @param {number} start @param {number} length */
  const readStr = (start, length) => {
    const raw = tar.subarray(start, start + length)
    const nul = raw.indexOf(0)
    return raw.subarray(0, nul < 0 ? length : nul).toString('utf8')
  }

  const root = resolve(dest)
  await mkdir(root, { recursive: true })

  let offset = 0
  let files = 0
  /** @type {string | null} */
  let longName = null

  while (offset + 512 <= tar.length) {
    if (isZeroBlock(tar, offset)) break
    const modeStr = readStr(offset + 100, 8).trim()
    const sizeStr = readStr(offset + 124, 12).trim()
    if ((modeStr && !/^[0-7]+$/.test(modeStr)) || (sizeStr && !/^[0-7]+$/.test(sizeStr))) {
      throw codedError('ERR_TAR_CORRUPT', `손상된 tar 8진수 헤더입니다 (offset=${offset})`)
    }
    const mode = modeStr ? Number.parseInt(modeStr, 8) : 0
    const size = sizeStr ? Number.parseInt(sizeStr, 8) : 0
    if (!Number.isSafeInteger(size) || size < 0 || offset + 512 + size > tar.length) {
      throw codedError('ERR_TAR_CORRUPT', `손상된 tar 헤더 크기입니다 (offset=${offset})`)
    }
    const typeByte = tar[offset + 156]
    const type = typeByte === 0 ? '0' : String.fromCharCode(typeByte)
    const body = tar.subarray(offset + 512, offset + 512 + size)
    const prefix = readStr(offset + 345, 155)
    const baseName = readStr(offset, 100)
    const name = longName ?? (prefix ? `${prefix}/${baseName}` : baseName)
    longName = null
    offset += 512 + Math.ceil(size / 512) * 512

    if (type === 'x') {
      const pax = parsePaxHeader(body)
      if (pax.hasLinkPath) {
        throw codedError('ERR_TAR_SYMLINK', `압축 안 링크 항목(PAX linkpath)은 허용되지 않습니다: ${name}`)
      }
      if (pax.path !== null) longName = pax.path
      continue
    }
    if (type === 'g') continue
    if (type === 'L') {
      longName = body.toString('utf8').replace(/\0+$/, '')
      continue
    }
    if (type === 'K' || type === '1' || type === '2') {
      throw codedError('ERR_TAR_SYMLINK', `압축 안 심볼릭/하드 링크는 허용되지 않습니다: ${name}`)
    }
    if (type !== '0' && type !== '5') {
      throw codedError('ERR_TAR_UNSUPPORTED_TYPE', `허용되지 않는 압축 항목 형식입니다(${type}): ${name}`)
    }

    const target = sanitizeArchivePath(name, root, type)
    if (!target) continue
    if (type === '5') {
      await mkdir(target, { recursive: true })
      continue
    }
    await mkdir(dirname(target), { recursive: true })
    await writeFile(target, body)
    if (process.platform !== 'win32' && Number.isFinite(mode) && (mode & 0o111) !== 0) {
      await chmod(target, 0o755)
    }
    files++
  }

  return files
}

/** @param {number} ms */
const delay = (ms) => new Promise((resolvePromise) => setTimeout(resolvePromise, ms))

/**
 * 프로세스 간 락 파일 획득 (O_CREAT | O_EXCL). 오래된 락(stale)은 자동 회수한다.
 * @param {string} lockPath
 * @param {{ timeoutMs: number, staleMs: number, pollMs: number }} opts
 * @returns {Promise<() => Promise<void>>}
 */
async function acquireFileLock(lockPath, { timeoutMs, staleMs, pollMs }) {
  await mkdir(dirname(lockPath), { recursive: true })
  const deadline = Date.now() + timeoutMs
  const lockId = randomUUID()
  while (true) {
    try {
      const handle = await open(lockPath, 'wx')
      try {
        await handle.writeFile(JSON.stringify({ pid: process.pid, id: lockId, at: Date.now() }))
      } finally {
        await handle.close()
      }
      let released = false
      return async () => {
        if (released) return
        released = true
        try {
          const current = JSON.parse(await readFile(lockPath, 'utf8'))
          if (current?.id !== lockId) return
        } catch {
          return
        }
        await unlink(lockPath).catch(() => {})
      }
    } catch (error) {
      const code = /** @type {NodeJS.ErrnoException} */ (error)?.code
      if (code !== 'EEXIST') throw error
      const info = await stat(lockPath).catch(() => null)
      if (!info) continue
      if (Date.now() - info.mtimeMs >= staleMs) {
        await rm(lockPath, { force: true }).catch(() => {})
        continue
      }
      if (Date.now() >= deadline) {
        throw codedError('ERR_LOCK_TIMEOUT', `네이티브 런타임 설치 락 획득 시간이 초과되었습니다: ${lockPath}`)
      }
      await delay(pollMs)
    }
  }
}

/**
 * Windows 백신 스캔 등으로 순간적인 EPERM/EBUSY/EACCES가 발생할 수 있어 짧게 재시도하는 rename
 * @param {string} src
 * @param {string} dst
 */
async function renameWithRetry(src, dst) {
  const retryable = new Set(['EPERM', 'EBUSY', 'EACCES'])
  for (let attempt = 0; attempt < 4; attempt++) {
    try {
      await rename(src, dst)
      return
    } catch (error) {
      const code = /** @type {NodeJS.ErrnoException} */ (error)?.code
      if (!code || !retryable.has(code) || attempt === 3) throw error
      await delay(50 * (attempt + 1))
    }
  }
}

/**
 * 빈 실패 기록 객체 생성
 * @returns {FailureStore}
 */
function emptyFailureStore() {
  return { helper: {}, pet: {} }
}

/**
 * failed-versions.json 안전하게 읽기 (없거나 손상되면 빈 객체)
 * @param {string} filePath
 * @returns {FailureStore}
 */
function readFailureStore(filePath) {
  try {
    const parsed = JSON.parse(readFileSync(filePath, 'utf8'))
    if (!parsed || typeof parsed !== 'object') return emptyFailureStore()
    return {
      helper: parsed.helper && typeof parsed.helper === 'object' && !Array.isArray(parsed.helper) ? { ...parsed.helper } : {},
      pet: parsed.pet && typeof parsed.pet === 'object' && !Array.isArray(parsed.pet) ? { ...parsed.pet } : {},
    }
  } catch {
    return emptyFailureStore()
  }
}

/**
 * failed-versions.json 원자적 쓰기 (고유 임시 파일 → rename)
 * @param {string} filePath
 * @param {FailureStore} store
 */
function writeFailureStore(filePath, store) {
  mkdirSync(dirname(filePath), { recursive: true })
  const tmpPath = `${filePath}.${process.pid}.${randomUUID()}.tmp`
  try {
    writeFileSync(tmpPath, JSON.stringify(store, null, 2) + '\n', 'utf8')
    renameSync(tmpPath, filePath)
  } catch (error) {
    try { rmSync(tmpPath, { force: true }) } catch { /* ignore cleanup error */ }
    throw error
  }
}

/**
 * 설치 완료 스탬프와 실행 파일이 모두 유효한지 동기 확인
 * @param {string} installDir
 * @param {NativeComponent} component
 * @param {string} version
 * @param {number} protocol
 * @param {string} binary
 * @param {string} sha256
 * @returns {string | null} 유효하면 실행 파일 절대 경로, 아니면 null
 */
function findValidInstalledExecutable(installDir, component, version, protocol, binary, sha256) {
  const stampPath = join(installDir, '.installed')
  const execPath = join(installDir, binary)
  if (!existsSync(stampPath) || !existsSync(execPath)) return null
  try {
    const info = statSync(execPath)
    if (!info.isFile()) return null
    const stamp = JSON.parse(readFileSync(stampPath, 'utf8'))
    if (
      !stamp ||
      stamp.component !== component ||
      stamp.version !== version ||
      stamp.protocol !== protocol ||
      stamp.binary !== binary ||
      stamp.sha256 !== sha256
    ) {
      return null
    }
    return execPath
  } catch {
    return null
  }
}

/**
 * 진행률 객체 계산
 * @param {number} done
 * @param {number} total
 * @returns {ProgressInfo}
 */
function makeProgress(done, total) {
  const safeDone = Math.max(0, done)
  const safeTotal = Math.max(0, total)
  const ratio = safeTotal > 0 ? Math.min(1, safeDone / safeTotal) : 0
  return { done: safeDone, total: safeTotal, ratio }
}

/**
 * 네이티브 사이드카 런타임 관리자 생성.
 * 생성만으로는 네트워크 요청이나 디스크 쓰기를 수행하지 않는다(온디맨드 전용).
 * @param {object} [options]
 * @param {string} [options.platform]
 * @param {string} [options.arch]
 * @param {string} [options.baseDir]
 * @param {NativeManifest} [options.manifest]
 * @param {typeof fetch} [options.fetchImpl]
 * @param {(message: string) => void} [options.log]
 * @param {boolean | (() => boolean)} [options.macVerified]
 * @param {number} [options.lockTimeoutMs]
 * @param {number} [options.lockStaleMs]
 * @param {number} [options.lockPollMs]
 */
export function createNativeRuntime({
  platform = process.platform,
  arch = hostArch(platform),
  baseDir = defaultNativeBase(platform),
  manifest = /** @type {NativeManifest} */ (defaultManifest),
  fetchImpl = (...args) => fetch(...args),
  log = () => {},
  macVerified = false,
  lockTimeoutMs = 120_000,
  lockStaleMs = 5 * 60_000,
  lockPollMs = 50,
} = {}) {
  const failedPath = join(baseDir, 'failed-versions.json')

  /**
   * 현재 시점의 macOS 네이티브 허용 여부 평가 (동적 boolean 콜백 + 호출별 override 지원)
   * @param {{ allowUnverifiedMacos?: boolean }} [opts]
   * @returns {boolean}
   */
  const isMacAllowed = (opts) => {
    if (opts?.allowUnverifiedMacos === true) return true
    if (typeof macVerified === 'function') {
      try { return macVerified() === true } catch { return false }
    }
    return macVerified === true
  }

  /**
   * 구성요소별 런타임 내부 진행 상태 (다운로드 중·최근 오류 추적)
   * @type {Record<NativeComponent, { phase: ComponentPhase, done: number, total: number, reason: string | null }>}
   */
  const liveState = {
    helper: { phase: 'idle', done: 0, total: 0, reason: null },
    pet: { phase: 'idle', done: 0, total: 0, reason: null },
  }

  /** @type {Map<NativeComponent, Promise<EnsureResult>>} */
  const inFlight = new Map()

  /** @param {NativeComponent} component @param {string} [version] @param {{ allowUnverifiedMacos?: boolean }} [opts] */
  const effectiveVersionOf = (component, version, opts) => {
    if (typeof version === 'string' && version.trim()) return version.trim()
    const resolved = resolvePlatformTarget(manifest, component, platform, arch, isMacAllowed(opts))
    return resolved.version ?? ''
  }

  /** @param {NativeComponent} component @param {string} version */
  const installDirOf = (component, version) => join(baseDir, `${component}-${version}`)

  /**
   * 특정 구성요소·버전의 영구 실패 기록 조회
   * @param {NativeComponent} component
   * @param {string} [version]
   * @returns {FailureRecord | null}
   */
  const getFailure = (component, version) => {
    assertComponent(component)
    const ver = effectiveVersionOf(component, version)
    if (!ver) return null
    const store = readFailureStore(failedPath)
    return store[component]?.[ver] ?? null
  }

  /**
   * 특정 구성요소·버전이 영구 실패로 기록돼 있는지 확인
   * @param {NativeComponent} component
   * @param {string} [version]
   * @returns {boolean}
   */
  const isFailed = (component, version) => getFailure(component, version) !== null

  /**
   * 특정 구성요소·버전의 실패를 failed-versions.json에 영구 기록
   * @param {NativeComponent} component
   * @param {string} version
   * @param {string} reason
   * @returns {{ component: NativeComponent, version: string, reason: string, at: string }}
   */
  const recordFailure = (component, version, reason) => {
    assertComponent(component)
    const ver = effectiveVersionOf(component, version)
    if (!isSafeVersion(ver)) {
      throw codedError('ERR_INVALID_VERSION', `유효하지 않은 버전입니다: ${String(version)}`)
    }
    const cleanReason = String(reason || 'unknown')
    const entry = { reason: cleanReason, at: new Date().toISOString() }
    const store = readFailureStore(failedPath)
    store[component][ver] = entry
    writeFailureStore(failedPath, store)
    liveState[component] = { phase: 'failed', done: 0, total: 0, reason: cleanReason }
    log(`네이티브 ${component} ${ver} 실행 실패 기록(legacy 폴백 고정): ${cleanReason}`)
    return { component, version: ver, ...entry }
  }

  /**
   * 기록된 실패 제거 (테스트·복구용)
   * @param {NativeComponent} component
   * @param {string} [version]
   */
  const clearFailure = (component, version) => {
    assertComponent(component)
    if (existsSync(failedPath)) {
      const store = readFailureStore(failedPath)
      if (version === undefined) {
        store[component] = {}
      } else {
        delete store[component][version]
      }
      writeFailureStore(failedPath, store)
    }
    if (liveState[component].phase === 'failed' || liveState[component].phase === 'error') {
      liveState[component] = { phase: 'idle', done: 0, total: 0, reason: null }
    }
  }

  /**
   * 하나 또는 모든 구성요소의 영구 실패 기록(failed-versions.json)을 초기화한다.
   * macOS 사용자가 옵트인 테스트 버튼을 명시적으로 켤 때 이전 실패 스탬프에 막히지 않도록 재시도를 허용한다.
   * @param {NativeComponent} [component] 생략하면 helper·pet 모두 초기화
   */
  const clearFailures = (component) => {
    if (component !== undefined) {
      clearFailure(component)
      return
    }
    if (existsSync(failedPath)) {
      writeFailureStore(failedPath, emptyFailureStore())
    }
    for (const comp of COMPONENTS) {
      if (liveState[comp].phase === 'failed' || liveState[comp].phase === 'error') {
        liveState[comp] = { phase: 'idle', done: 0, total: 0, reason: null }
      }
    }
  }

  /**
   * 네트워크 요청 없이 현재 구성요소의 지원 여부·실패 기록·설치 상태를 확인한다.
   * @param {NativeComponent} component
   * @param {{ allowUnverifiedMacos?: boolean }} [opts]
   * @returns {CheckResult}
   */
  const check = (component, opts) => {
    assertComponent(component)
    const resolved = resolvePlatformTarget(manifest, component, platform, arch, isMacAllowed(opts))
    if (!resolved.ok) {
      return {
        ok: false,
        ready: false,
        reason: resolved.reason,
        executable: null,
        dir: null,
        version: resolved.version,
        protocol: resolved.protocol,
        targetKey: resolved.targetKey,
        sha256: null,
      }
    }
    const failure = getFailure(component, resolved.version)
    if (failure) {
      return {
        ok: false,
        ready: false,
        reason: 'failed-version',
        executable: null,
        dir: null,
        version: resolved.version,
        protocol: resolved.protocol,
        targetKey: resolved.targetKey,
        sha256: null,
        failureReason: failure.reason,
      }
    }
    const dir = installDirOf(component, resolved.version)
    const executable = findValidInstalledExecutable(
      dir,
      component,
      resolved.version,
      resolved.protocol,
      resolved.target.binary,
      resolved.target.sha256,
    )
    if (executable) {
      return {
        ok: true,
        ready: true,
        reason: null,
        executable,
        dir,
        version: resolved.version,
        protocol: resolved.protocol,
        targetKey: resolved.targetKey,
        sha256: resolved.target.sha256,
      }
    }
    return {
      ok: true,
      ready: false,
      reason: 'not-installed',
      executable: null,
      dir,
      version: resolved.version,
      protocol: resolved.protocol,
      targetKey: resolved.targetKey,
      sha256: resolved.target.sha256,
    }
  }

  /**
   * .tgz를 고유 임시 파일로 내려받으면서 SHA-256 계산과 진행률 갱신을 동시에 수행
   * @param {NativeComponent} component
   * @param {string} url
   * @param {string} tmpFile
   * @returns {Promise<string>} 계산된 소문자 SHA-256 hex
   */
  const downloadToTempFile = async (component, url, tmpFile) => {
    await mkdir(dirname(tmpFile), { recursive: true })
    const response = await fetchImpl(url)
    if (!response.ok) {
      throw codedError('ERR_HTTP', `네이티브 바이너리 내려받기 실패 (HTTP ${response.status}): ${url}`)
    }
    const contentLength = Number.parseInt(response.headers?.get('content-length') || '0', 10)
    const total = Number.isFinite(contentLength) && contentLength > 0 ? contentLength : 0
    liveState[component] = { phase: 'downloading', done: 0, total, reason: null }

    const hash = createHash('sha256')
    if (response.body) {
      const out = createWriteStream(tmpFile)
      try {
        for await (const chunk of /** @type {AsyncIterable<Uint8Array>} */ (/** @type {unknown} */ (response.body))) {
          hash.update(chunk)
          liveState[component].done += chunk.length
          if (!out.write(chunk)) {
            await new Promise((resolveDrain) => out.once('drain', () => resolveDrain(undefined)))
          }
        }
        await new Promise((resolveEnd, rejectEnd) => {
          out.end((/** @type {Error | null | undefined} */ err) => (err ? rejectEnd(err) : resolveEnd(undefined)))
        })
      } catch (error) {
        out.destroy()
        throw error
      }
    } else {
      const data = Buffer.from(await response.arrayBuffer())
      hash.update(data)
      liveState[component].done = data.length
      if (liveState[component].total === 0) liveState[component].total = data.length
      await writeFile(tmpFile, data)
    }
    return hash.digest('hex')
  }

  /**
   * 온디맨드 설치: 지원 플랫폼·실패 기록 확인 → 락 획득 → 재확인 → 다운로드·SHA-256 검증 → 안전 추출 → chmod → 원자적 rename.
   * 미지원 플랫폼·macOS 미검증·미설정 매니페스트·실패 버전은 예외 대신 `{ ok: false, reason }`을 반환한다.
   * @param {NativeComponent} component
   * @param {{ allowUnverifiedMacos?: boolean }} [opts]
   * @returns {Promise<EnsureResult>}
   */
  const ensure = (component, opts) => {
    assertComponent(component)
    const existing = inFlight.get(component)
    if (existing) return existing

    const task = (async () => {
      const preflight = check(component, opts)
      if (!preflight.ok) {
        return /** @type {EnsureResult} */ ({
          ok: false,
          ready: false,
          reason: preflight.reason,
          version: preflight.version,
          protocol: preflight.protocol,
          ...(preflight.failureReason ? { failureReason: preflight.failureReason } : {}),
        })
      }
      if (preflight.ready) {
        liveState[component] = { phase: 'ready', done: 0, total: 0, reason: null }
        return /** @type {EnsureResult} */ ({
          ok: true,
          ready: true,
          executable: preflight.executable,
          dir: preflight.dir,
          version: preflight.version,
          protocol: preflight.protocol,
          targetKey: preflight.targetKey,
          sha256: preflight.sha256,
          downloaded: false,
        })
      }

      const resolved = resolvePlatformTarget(manifest, component, platform, arch, isMacAllowed(opts))
      if (!resolved.ok) {
        return /** @type {EnsureResult} */ ({
          ok: false,
          ready: false,
          reason: resolved.reason,
          version: resolved.version,
          protocol: resolved.protocol,
        })
      }

      const { version, protocol, targetKey, target } = resolved
      const installDir = installDirOf(component, version)
      const lockPath = join(baseDir, `${component}-${version}.lock`)
      const nonce = `${process.pid}.${randomUUID()}`
      const tmpFile = join(baseDir, `${component}-${version}.${nonce}.tmp`)
      const stageDir = join(baseDir, `${component}-${version}.${nonce}.stage`)

      const releaseLock = await acquireFileLock(lockPath, {
        timeoutMs: lockTimeoutMs,
        staleMs: lockStaleMs,
        pollMs: lockPollMs,
      })

      try {
        // 락을 기다리는 동안 다른 인스턴스가 이미 설치를 끝냈으면 바로 재사용
        const alreadyInstalled = findValidInstalledExecutable(
          installDir,
          component,
          version,
          protocol,
          target.binary,
          target.sha256,
        )
        if (alreadyInstalled) {
          liveState[component] = { phase: 'ready', done: 0, total: 0, reason: null }
          return /** @type {EnsureResult} */ ({
            ok: true,
            ready: true,
            executable: alreadyInstalled,
            dir: installDir,
            version,
            protocol,
            targetKey,
            sha256: target.sha256,
            downloaded: false,
          })
        }

        // 락을 기다리는 동안 다른 인스턴스가 실패를 기록했을 수 있음
        const failureNow = getFailure(component, version)
        if (failureNow) {
          return /** @type {EnsureResult} */ ({
            ok: false,
            ready: false,
            reason: 'failed-version',
            version,
            protocol,
            failureReason: failureNow.reason,
          })
        }

        log(`네이티브 ${component} ${version} (${targetKey}) 내려받기 시작: ${target.url}`)
        const actualSha256 = await downloadToTempFile(component, target.url, tmpFile)

        liveState[component].phase = 'verifying'
        if (actualSha256 !== target.sha256) {
          throw codedError(
            'ERR_SHA256_MISMATCH',
            `SHA-256 무결성 값이 맞지 않습니다 (${component} ${version}): expected ${target.sha256}, got ${actualSha256}`,
          )
        }

        liveState[component].phase = 'extracting'
        const tgzBuffer = await readFile(tmpFile)
        await extractTgzSafe(tgzBuffer, stageDir)

        const stagedBinary = join(stageDir, target.binary)
        const binInfo = await stat(stagedBinary).catch(() => null)
        if (!binInfo?.isFile()) {
          throw codedError('ERR_BINARY_MISSING', `압축 해제 결과에 실행 파일(${target.binary})이 없습니다`)
        }

        if (platform !== 'win32' || process.platform !== 'win32') {
          await chmod(stagedBinary, 0o755)
        }

        await writeFile(
          join(stageDir, '.installed'),
          JSON.stringify(
            {
              component,
              version,
              protocol,
              platform,
              arch,
              targetKey,
              binary: target.binary,
              sha256: target.sha256,
              installedAt: new Date().toISOString(),
            },
            null,
            2,
          ) + '\n',
          'utf8',
        )

        // 이전 불완전 디렉터리가 남아 있으면 정리한 뒤 원자적 rename
        if (existsSync(installDir)) {
          await rm(installDir, { recursive: true, force: true })
        }
        await renameWithRetry(stageDir, installDir)

        const finalExecutable = join(installDir, target.binary)
        liveState[component] = {
          phase: 'ready',
          done: liveState[component].done,
          total: liveState[component].total || liveState[component].done,
          reason: null,
        }
        log(`네이티브 ${component} ${version} 설치 완료: ${finalExecutable}`)
        return /** @type {EnsureResult} */ ({
          ok: true,
          ready: true,
          executable: finalExecutable,
          dir: installDir,
          version,
          protocol,
          targetKey,
          sha256: target.sha256,
          downloaded: true,
        })
      } catch (error) {
        const message = String(/** @type {Error} */ (error)?.message ?? error)
        liveState[component] = {
          phase: 'error',
          done: liveState[component].done,
          total: liveState[component].total,
          reason: message,
        }
        throw error
      } finally {
        await rm(tmpFile, { force: true }).catch(() => {})
        await rm(stageDir, { recursive: true, force: true }).catch(() => {})
        await releaseLock()
      }
    })()

    inFlight.set(component, task)
    task.finally(() => {
      if (inFlight.get(component) === task) inFlight.delete(component)
    }).catch(() => {})
    return task
  }

  /**
   * 단일 구성요소의 /deepseek-harness-kr/status 용 상태 스냅샷 생성
   * @param {NativeComponent} component
   * @param {{ allowUnverifiedMacos?: boolean }} [opts]
   * @returns {ComponentStatus}
   */
  const componentStatus = (component, opts) => {
    const live = liveState[component]
    const resolved = resolvePlatformTarget(manifest, component, platform, arch, isMacAllowed(opts))
    const version = resolved.version
    const protocol = resolved.protocol

    if (live.phase === 'downloading' || live.phase === 'verifying' || live.phase === 'extracting') {
      return {
        component,
        version,
        protocol,
        phase: live.phase,
        progress: makeProgress(live.done, live.total),
        ready: false,
        failed: false,
        reason: null,
        executable: null,
      }
    }

    if (!resolved.ok) {
      return {
        component,
        version,
        protocol,
        phase: 'unavailable',
        progress: makeProgress(0, 0),
        ready: false,
        failed: false,
        reason: resolved.reason,
        executable: null,
      }
    }

    if (version) {
      const failure = getFailure(component, version)
      if (failure) {
        return {
          component,
          version,
          protocol,
          phase: 'failed',
          progress: makeProgress(0, 0),
          ready: false,
          failed: true,
          reason: failure.reason,
          executable: null,
        }
      }
    }

    const installed = findValidInstalledExecutable(
      installDirOf(component, resolved.version),
      component,
      resolved.version,
      resolved.protocol,
      resolved.target.binary,
      resolved.target.sha256,
    )
    if (installed) {
      return {
        component,
        version: resolved.version,
        protocol: resolved.protocol,
        phase: 'ready',
        progress: makeProgress(live.done, live.total || live.done),
        ready: true,
        failed: false,
        reason: null,
        executable: installed,
      }
    }

    if (live.phase === 'error') {
      return {
        component,
        version: resolved.version,
        protocol: resolved.protocol,
        phase: 'error',
        progress: makeProgress(live.done, live.total),
        ready: false,
        failed: false,
        reason: live.reason,
        executable: null,
      }
    }

    return {
      component,
      version: resolved.version,
      protocol: resolved.protocol,
      phase: 'idle',
      progress: makeProgress(0, 0),
      ready: false,
      failed: false,
      reason: null,
      executable: null,
    }
  }

  return {
    platform,
    arch,
    baseDir,
    check,
    ensure,
    recordFailure,
    isFailed,
    getFailure,
    clearFailure,
    clearFailures,
    /**
     * /deepseek-harness-kr/status 노출용 전체 상태 스냅샷
     * @param {{ allowUnverifiedMacos?: boolean }} [opts]
     */
    status(opts) {
      return {
        platform: `${platform}-${arch}`,
        macVerified: isMacAllowed(opts),
        helper: componentStatus('helper', opts),
        pet: componentStatus('pet', opts),
      }
    },
    /** 현재 로드된 매니페스트 복사본 */
    manifest() {
      return structuredClone(manifest)
    },
  }
}
