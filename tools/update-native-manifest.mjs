#!/usr/bin/env node
// @ts-check
// CI 산출물(SHA256SUMS.txt)을 읽어 plugin/native-runtime.json을 결정적으로 갱신한다.
// 사용 예:
//   node tools/update-native-manifest.mjs \
//     --manifest plugin/native-runtime.json \
//     --component helper \
//     --version 0.11.1 \
//     --tag native-v0.11.1 \
//     --sums SHA256SUMS.txt
import { randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { basename, dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const DEFAULT_REPO = 'noire113-dev/deepseek-chan-plugin-for-dsh-with-KR'
const SHA256_LINE = /^([0-9a-fA-F]{64})\s+\*?(.+?)\s*$/
const SAFE_TOKEN = /^[A-Za-z0-9._-]+$/
const TARGET_ORDER = ['win32-x64', 'darwin-universal', 'darwin-arm64', 'darwin-x64']

const COMPONENT_PATTERNS = {
  helper: /^(?:dsc-helper|helper)(?:-[v0-9][A-Za-z0-9._-]*)?-(win32-x64|darwin-universal|darwin-arm64|darwin-x64)\.tgz$/,
  pet: /^(?:dsc-pet-native|dsc-pet|pet)(?:-[v0-9][A-Za-z0-9._-]*)?-(win32-x64|darwin-universal|darwin-arm64|darwin-x64)\.tgz$/,
}

const DEFAULT_BINARIES = {
  helper: { win32: 'dsc-helper.exe', posix: 'dsc-helper' },
  pet: { win32: 'dsc-pet-native.exe', posix: 'dsc-pet-native' },
}

/**
 * @typedef {'helper' | 'pet'} ComponentName
 * @typedef {{ url: string, sha256: string, binary: string }} TargetEntry
 * @typedef {{ protocol: number, version: string, targets: Record<string, TargetEntry> }} ComponentManifest
 * @typedef {{ protocol: number, repo: string, helper: ComponentManifest, pet: ComponentManifest }} NativeManifest
 */

/**
 * SHA256SUMS.txt 내용 파싱 (`<64-hex>  <filename>` / `<64-hex> *<filename>`).
 * @param {string} text
 * @returns {Map<string, string>} 파일명(basename) → 소문자 SHA-256 hex
 */
export function parseSha256Sums(text) {
  /** @type {Map<string, string>} */
  const sums = new Map()
  const lines = text.replace(/\r\n/g, '\n').split('\n')
  for (let i = 0; i < lines.length; i++) {
    const trimmed = lines[i].trim()
    if (!trimmed || trimmed.startsWith('#')) continue
    const match = SHA256_LINE.exec(trimmed)
    if (!match) {
      throw new Error(`SHA256SUMS.txt ${i + 1}행 형식이 잘못되었습니다: ${trimmed}`)
    }
    const digest = match[1].toLowerCase()
    const rawFile = match[2].replace(/\\/g, '/')
    const file = basename(rawFile)
    if (!file || file === '.' || file === '..') {
      throw new Error(`SHA256SUMS.txt ${i + 1}행 파일명이 잘못되었습니다: ${rawFile}`)
    }
    const existing = sums.get(file)
    if (existing !== undefined && existing !== digest) {
      throw new Error(`SHA256SUMS.txt에 같은 파일의 서로 다른 해시가 중복되어 있습니다: ${file}`)
    }
    sums.set(file, digest)
  }
  return sums
}

/**
 * 아카이브 파일명이 지정된 구성요소(helper|pet)의 어느 타깃에 해당하는지 판별
 * @param {ComponentName} component
 * @param {string} filename
 * @returns {{ targetKey: string, binary: string } | null}
 */
export function matchAssetForComponent(component, filename) {
  const pattern = COMPONENT_PATTERNS[component]
  if (!pattern) throw new Error(`알 수 없는 component입니다: ${String(component)}`)
  const match = pattern.exec(filename)
  if (!match) return null
  const targetKey = match[1]
  const binary = targetKey.startsWith('win32-')
    ? DEFAULT_BINARIES[component].win32
    : DEFAULT_BINARIES[component].posix
  return { targetKey, binary }
}

/**
 * 타깃 키를 결정적 순서로 정렬
 * @param {Record<string, TargetEntry>} targets
 * @returns {Record<string, TargetEntry>}
 */
function sortTargets(targets) {
  const keys = Object.keys(targets).sort((a, b) => {
    const ia = TARGET_ORDER.indexOf(a)
    const ib = TARGET_ORDER.indexOf(b)
    if (ia >= 0 && ib >= 0) return ia - ib
    if (ia >= 0) return -1
    if (ib >= 0) return 1
    return a.localeCompare(b)
  })
  /** @type {Record<string, TargetEntry>} */
  const ordered = {}
  for (const key of keys) ordered[key] = targets[key]
  return ordered
}

/**
 * 구성요소 기본 빈 타깃 뼈대 생성
 * @param {ComponentName} component
 * @returns {Record<string, TargetEntry>}
 */
function defaultTargetsFor(component) {
  return {
    'win32-x64': { url: '', sha256: '', binary: DEFAULT_BINARIES[component].win32 },
    'darwin-universal': { url: '', sha256: '', binary: DEFAULT_BINARIES[component].posix },
  }
}

/**
 * 매니페스트 객체를 결정적으로 갱신해 새 객체를 반환한다.
 * @param {Partial<NativeManifest>} manifest
 * @param {object} options
 * @param {ComponentName} options.component
 * @param {string} options.version
 * @param {string} options.tag
 * @param {Map<string, string> | string} options.sums
 * @param {string} [options.repo]
 * @param {number} [options.protocol]
 * @param {string} [options.baseUrl]
 * @returns {{ manifest: NativeManifest, updatedTargets: string[] }}
 */
export function updateNativeManifest(manifest, { component, version, tag, sums, repo, protocol, baseUrl }) {
  if (component !== 'helper' && component !== 'pet') {
    throw new Error(`--component는 helper 또는 pet이어야 합니다 (입력값: ${String(component)})`)
  }
  if (!version || !SAFE_TOKEN.test(version)) {
    throw new Error(`유효하지 않은 --version 값입니다: ${String(version)}`)
  }
  if (!tag || !SAFE_TOKEN.test(tag)) {
    throw new Error(`유효하지 않은 --tag 값입니다: ${String(tag)}`)
  }

  const sumMap = typeof sums === 'string' ? parseSha256Sums(sums) : sums
  if (!(sumMap instanceof Map)) {
    throw new Error('sums는 SHA256SUMS.txt 문자열 또는 Map이어야 합니다')
  }

  const topProtocol = typeof manifest?.protocol === 'number' ? manifest.protocol : 1
  const effectiveRepo = (repo || manifest?.repo || DEFAULT_REPO).trim()
  const downloadBase = (
    baseUrl
      ? baseUrl.trim()
      : `https://github.com/${effectiveRepo}/releases/download/${encodeURIComponent(tag)}`
  ).replace(/\/+$/, '')

  /** @type {Record<string, TargetEntry>} */
  const matched = {}
  /** @type {Map<string, string>} */
  const matchedByFile = new Map()
  const sortedFilenames = [...sumMap.keys()].sort((a, b) => a.localeCompare(b))
  for (const filename of sortedFilenames) {
    const info = matchAssetForComponent(component, filename)
    if (!info) continue
    if (matchedByFile.has(info.targetKey)) {
      throw new Error(
        `같은 타깃(${info.targetKey})에 매칭되는 아카이브가 여러 개입니다: ${matchedByFile.get(info.targetKey)}, ${filename}`,
      )
    }
    matchedByFile.set(info.targetKey, filename)
    const digest = /** @type {string} */ (sumMap.get(filename))
    matched[info.targetKey] = {
      url: `${downloadBase}/${encodeURIComponent(filename)}`,
      sha256: digest.toLowerCase(),
      binary: info.binary,
    }
  }

  const updatedTargets = Object.keys(matched)
  if (updatedTargets.length === 0) {
    throw new Error(`SHA256SUMS.txt에서 ${component} 구성요소에 해당하는 .tgz 항목을 찾지 못했습니다`)
  }

  const prevComp = manifest?.[component]
  const compProtocol = typeof protocol === 'number'
    ? protocol
    : (typeof prevComp?.protocol === 'number' ? prevComp.protocol : topProtocol)

  // 같은 버전 추가 빌드면 기존 타깃 유지, 새 버전이면 기본 뼈대 위에서 이번 릴리즈 타깃만 채움
  /** @type {Record<string, TargetEntry>} */
  const baseTargets = prevComp?.version === version && prevComp?.targets
    ? { ...defaultTargetsFor(component), ...prevComp.targets }
    : defaultTargetsFor(component)

  const nextTargets = sortTargets({ ...baseTargets, ...matched })

  /** @param {ComponentName} name @returns {ComponentManifest} */
  const normalizeOther = (name) => {
    const existing = manifest?.[name]
    return {
      protocol: typeof existing?.protocol === 'number' ? existing.protocol : topProtocol,
      version: typeof existing?.version === 'string' ? existing.version : (name === 'helper' ? '0.11.1' : '0.11.2'),
      targets: sortTargets(existing?.targets ? { ...existing.targets } : defaultTargetsFor(name)),
    }
  }

  /** @type {NativeManifest} */
  const nextManifest = {
    protocol: topProtocol,
    repo: effectiveRepo,
    helper: component === 'helper'
      ? { protocol: compProtocol, version, targets: nextTargets }
      : normalizeOther('helper'),
    pet: component === 'pet'
      ? { protocol: compProtocol, version, targets: nextTargets }
      : normalizeOther('pet'),
  }

  return { manifest: nextManifest, updatedTargets: Object.keys(sortTargets(matched)) }
}

/**
 * CLI 인자 파싱 (`--key value` 및 `--key=value` 모두 지원)
 * @param {string[]} argv
 */
export function parseCliArgs(argv) {
  /** @type {Record<string, string | boolean>} */
  const args = {}
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i]
    if (token === '-h' || token === '--help') {
      args.help = true
      continue
    }
    if (!token.startsWith('--')) {
      throw new Error(`알 수 없는 위치 인자입니다: ${token}`)
    }
    const eq = token.indexOf('=')
    if (eq > 0) {
      args[token.slice(2, eq)] = token.slice(eq + 1)
    } else {
      const key = token.slice(2)
      const next = argv[i + 1]
      if (next === undefined || next.startsWith('--')) {
        throw new Error(`옵션 값이 누락되었습니다: --${key}`)
      }
      args[key] = next
      i++
    }
  }
  return args
}

/**
 * 파일 기반 매니페스트 갱신 (원자적 임시 파일 쓰기 → rename)
 * @param {object} options
 * @param {string} options.manifestPath
 * @param {ComponentName} options.component
 * @param {string} options.version
 * @param {string} options.tag
 * @param {string} options.sumsPath
 * @param {string} [options.repo]
 * @param {number} [options.protocol]
 * @param {string} [options.baseUrl]
 */
export async function updateManifestFile({ manifestPath, component, version, tag, sumsPath, repo, protocol, baseUrl }) {
  const [manifestRaw, sumsRaw] = await Promise.all([
    readFile(manifestPath, 'utf8'),
    readFile(sumsPath, 'utf8'),
  ])
  const current = JSON.parse(manifestRaw)
  const { manifest: next, updatedTargets } = updateNativeManifest(current, {
    component,
    version,
    tag,
    sums: sumsRaw,
    repo,
    protocol,
    baseUrl,
  })
  const output = JSON.stringify(next, null, 2) + '\n'
  await mkdir(dirname(manifestPath), { recursive: true })
  const tmpPath = `${manifestPath}.${process.pid}.${randomUUID()}.tmp`
  try {
    await writeFile(tmpPath, output, 'utf8')
    await rename(tmpPath, manifestPath)
  } catch (error) {
    await rm(tmpPath, { force: true }).catch(() => {})
    throw error
  }
  return { manifest: next, updatedTargets }
}

const USAGE = [
  'Usage: node tools/update-native-manifest.mjs --component <helper|pet> --version <semver> --tag <git-tag> --sums <SHA256SUMS.txt> [options]',
  '',
  'Options:',
  '  --manifest <path>   Manifest JSON path (default: plugin/native-runtime.json)',
  '  --component <name>  Target component: helper | pet (required)',
  '  --version <semver>  Component binary version, e.g. 0.11.1 (required)',
  '  --tag <tag>         Immutable GitHub Release tag, e.g. native-v0.11.1 (required)',
  '  --sums <path>       Path to SHA256SUMS.txt file (required)',
  '  --repo <owner/name> Override GitHub repository slug',
  '  --protocol <int>    Override component protocol number',
  '  --base-url <url>    Override release download base URL',
].join('\n')

/** @param {string[]} argv */
async function main(argv) {
  const args = parseCliArgs(argv)
  if (args.help) {
    console.log(USAGE)
    return
  }
  const root = dirname(dirname(fileURLToPath(import.meta.url)))
  const manifestPath = resolve(String(args.manifest || join(root, 'plugin', 'native-runtime.json')))
  const component = /** @type {ComponentName} */ (String(args.component || ''))
  const version = String(args.version || '')
  const tag = String(args.tag || '')
  const sumsPath = args.sums ? resolve(String(args.sums)) : ''
  if (!component || !version || !tag || !sumsPath) {
    throw new Error(`필수 옵션(--component, --version, --tag, --sums)이 누락되었습니다.\n\n${USAGE}`)
  }
  const protocol = args.protocol !== undefined ? Number.parseInt(String(args.protocol), 10) : undefined
  if (protocol !== undefined && (!Number.isSafeInteger(protocol) || protocol <= 0)) {
    throw new Error(`--protocol은 양의 정수여야 합니다: ${String(args.protocol)}`)
  }
  const { updatedTargets } = await updateManifestFile({
    manifestPath,
    component,
    version,
    tag,
    sumsPath,
    repo: typeof args.repo === 'string' ? args.repo : undefined,
    protocol,
    baseUrl: typeof args['base-url'] === 'string' ? args['base-url'] : undefined,
  })
  console.error(
    `${manifestPath}: updated ${component}@${version} (tag=${tag}, targets=${updatedTargets.join(', ')})`,
  )
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).catch((error) => {
    console.error('[update-native-manifest]', error?.message ?? error)
    process.exitCode = 1
  })
}
