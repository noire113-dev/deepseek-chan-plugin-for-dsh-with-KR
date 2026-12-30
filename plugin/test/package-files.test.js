import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile, stat } from 'node:fs/promises'
import { dirname, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

// 패키지 tarball(npm pack, git 의존성 설치)에 실제로 무엇이 들어가는지 검사한다.
// npm은 files 화이트리스트 밖의 파일을 tarball에서 빼므로, 엔트리에서 상대 import로
// 도달하는 파일이 목록에 없으면 설치본이 ERR_MODULE_NOT_FOUND로 죽는다(이슈 #18).
const root = fileURLToPath(new URL('../../', import.meta.url))

// npm은 files 목록과 무관하게 package.json을 항상 넣는다(README/LICENSE도 마찬가지).
const alwaysIncluded = new Set(['package.json'])

const posix = (path) => path.split(sep).join('/')
const stripDot = (path) => path.replace(/^\.\//, '')

/** files 항목 하나가 패키지 기준 상대 경로를 덮는지. 디렉터리(`assets/`)와 정확한 파일을 모두 처리한다. */
export function isListed(relPath, files) {
  const target = posix(stripDot(relPath))
  return files.some((item) => {
    const entry = posix(stripDot(String(item)))
    if (!entry) return false
    if (entry.endsWith('/')) return target.startsWith(entry)
    if (!entry.includes('*')) return target === entry
    // npm files는 glob도 받는다. 검사에 필요한 만큼만 흉내 낸다.
    const pattern = entry
      .replace(/[.+^${}()|[\]\\]/g, '\\$&')
      .replace(/\*\*/g, '\u0000')
      .replace(/\*/g, '[^/]*')
      .replace(/\u0000/g, '.*')
    return new RegExp('^' + pattern + '$').test(target)
  })
}

// 정적 import/export(JSON import 포함)와 new URL('./...', import.meta.url) 상대 참조를 함께 추적한다(S9).
const staticImport = /^[ \t]*(?:import|export)\b[^'"]*?['"](\.{1,2}\/[^'"]*)['"]/gm
const relativeUrlRef = /\bnew\s+URL\(\s*['"](\.{1,2}\/[^'"]*)['"]\s*,\s*import\.meta\.url\s*\)/g

async function relativeReferences(file) {
  const source = await readFile(file, 'utf8')
  const imports = [...source.matchAll(staticImport)].map((match) => ({ specifier: match[1], isDir: false }))
  const urls = [...source.matchAll(relativeUrlRef)].map((match) => ({ specifier: match[1], isDir: match[1].endsWith('/') }))
  return [...imports, ...urls]
}

/** main과 exports가 가리키는 로컬 파일들(패키지 기준 상대 경로). */
function entryFiles(pkg) {
  const specs = []
  const visit = (value) => {
    if (typeof value === 'string') { if (value.startsWith('./')) specs.push(stripDot(value)); return }
    if (Array.isArray(value)) { for (const item of value) visit(item); return }
    if (value && typeof value === 'object') for (const child of Object.values(value)) visit(child)
  }
  visit(pkg.main)
  visit(pkg.exports)
  return [...new Set(specs.map((spec) => posix(spec)))]
}

/** 엔트리에서 상대 import 및 new URL(..., import.meta.url)을 따라 도달하는 모든 파일·디렉터리(패키지 기준 상대 경로). */
async function reachable(files) {
  const seen = new Set()
  const queue = [...entryFiles(JSON.parse(await readFile(resolve(root, 'package.json'), 'utf8')))]
  while (queue.length) {
    const rel = queue.shift()
    if (seen.has(rel)) continue
    seen.add(rel)
    if (rel === 'package.json') continue
    if (rel.endsWith('/')) {
      const absoluteDir = resolve(root, rel)
      const dirInfo = await stat(absoluteDir).catch(() => null)
      assert.ok(dirInfo?.isDirectory(), `new URL이 가리키는 디렉터리가 없습니다: ${rel}`)
      continue
    }
    const absolute = resolve(root, rel)
    const info = await stat(absolute).catch(() => null)
    assert.ok(info?.isFile(), `패키지 엔트리가 가리키는 파일이 없습니다: ${rel}`)
    if (rel.endsWith('.json')) continue
    for (const ref of await relativeReferences(absolute)) {
      const next = posix(relative(root, resolve(dirname(absolute), ref.specifier)))
      queue.push(ref.isDir ? (next.endsWith('/') ? next : next + '/') : next)
    }
  }
  return seen
}

/** files 화이트리스트가 덮지 못하는 도달 파일 목록. */
async function missingFiles(files) {
  const reached = await reachable(files)
  return { reached, missing: [...reached].filter((rel) => !alwaysIncluded.has(rel) && !isListed(rel, files)) }
}

test('DSH 호환 버전은 package.json 최상위 engines에 선언한다', async () => {
  const pkg = JSON.parse(await readFile(resolve(root, 'package.json'), 'utf8'))
  assert.equal(pkg.engines.dsh, '>=0.2.1-rc.5 <0.5.0')
  assert.equal(pkg.dsh.engines, undefined)
})

test('files 화이트리스트가 엔트리에서 도달하는 모든 상대 import를 덮는다', async () => {
  const pkg = JSON.parse(await readFile(resolve(root, 'package.json'), 'utf8'))
  const files = pkg.files
  assert.ok(Array.isArray(files), 'package.json에 files 배열이 있어야 한다')
  const { reached, missing } = await missingFiles(files)
  assert.deepEqual(missing, [], `tarball에서 빠질 파일:\n${missing.join('\n')}`)
  // 이슈 #18 + S9: host.js가 정적으로 가져오는 파일들(재귀, 정적 JSON import, new URL 포함)이 실제로 검사 대상인지 확인한다.
  for (const expected of [
    'plugin/host.js',
    'plugin/app-icon.js',
    'plugin/pet-host.js',
    'plugin/mutter-runtime.js',
    'plugin/mutter-runtime.json',
    'plugin/native-runtime.js',
    'plugin/native-runtime.json',
    'plugins/dsh-tts/src/config.js',
    'plugins/dsh-tts/src/index.js',
    'plugins/dsh-tts/src/host.js',
    'plugins/dsh-tts/src/cache.js',
  ]) assert.ok(reached.has(expected), `검사 그래프에 ${expected}가 없습니다`)
  // 브라우저 쪽은 빌드 산출물만 배포한다 (소스 character/·plugin/client.ts는 번들에 들어가 있다)
  for (const built of ['lib/client.js', 'assets/dsc.js', 'pet/settings.cjs']) assert.ok(isListed(built, files), `빌드 산출물 ${built}가 files에 없습니다`)
})

test('files에서 plugin/app-icon.js 또는 JSON 매니페스트를 빼면 회귀를 잡는다', async () => {
  const pkg = JSON.parse(await readFile(resolve(root, 'package.json'), 'utf8'))
  for (const removed of ['plugin/app-icon.js', 'plugin/native-runtime.js', 'plugin/native-runtime.json', 'plugin/mutter-runtime.json']) {
    const broken = pkg.files.filter((item) => posix(stripDot(item)) !== removed)
    const { missing } = await missingFiles(broken)
    assert.deepEqual(missing, [removed], `${removed} 누락을 잡아야 한다`)
  }
})

test('화이트리스트 매칭: 디렉터리 항목과 정확한 파일 항목', () => {
  assert.equal(isListed('assets/dsc/dsc.js', ['assets/']), true)
  assert.equal(isListed('assets/app-icon.ico', ['assets/']), true)
  assert.equal(isListed('assets-other/app-icon.ico', ['assets/']), false)
  assert.equal(isListed('plugin/host.js', ['plugin/host.js']), true)
  assert.equal(isListed('./plugin/host.js', ['plugin/host.js']), true)
  assert.equal(isListed('plugin/app-icon.js', ['plugin/host.js']), false)
  assert.equal(isListed('plugin/host.js', ['plugin/']), true)
  assert.equal(isListed('plugin/host.js', []), false)
})
