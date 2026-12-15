// @ts-check
import z from '@deepseek-ai/schemastery'
import { createReadStream } from 'node:fs'
import { realpath, stat } from 'node:fs/promises'
import { extname, isAbsolute, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { pipeline } from 'node:stream/promises'
import { normalize as normalizeTts } from '../plugins/dsh-tts/src/config.js'
import { registerSpeechRoutes } from '../plugins/dsh-tts/src/index.js'
import { connectionRejection } from '../plugins/dsh-tts/src/host.js'
import { createPetHandler, createPetManager, PET_PATH } from './pet-host.js'
import { applyShortcutIcon } from './app-icon.js'
import { AVATAR_CACHE_PATH, createAoCacheHandler } from './avatar-cache.js'
import { OUTFIT_ITEMS, BODY_TYPES, TEXTURE_QUALITIES, RENDER_SCALES, FPS_MODES, PERF_DEFAULTS, NATIVE_MODES, NATIVE_DEFAULTS } from '../shared/settings.js'
import { createMutterHandler, MUTTER_KO_PATH } from './mutter-ko.js'
import { createMutterWorker } from './mutter-worker.js'
import { createMutterRuntime } from './mutter-runtime.js'
import { createNativeRuntime } from './native-runtime.js'
import { shortenAuthCookies } from './auth-cookie.js'

export const name = 'deepseek-harness-kr'
export const inject = ['webServer', 'connection']

/** @typedef {import('node:http').IncomingMessage} IncomingMessage */
/** @typedef {import('node:http').ServerResponse} ServerResponse */
/** @typedef {(req: IncomingMessage, res: ServerResponse) => Promise<void>} RequestHandler */
/**
 * DSH 컨텍스트 중 이 플러그인이 쓰는 범위 (registerSpeechRoutes 에도 그대로 넘김)
 * @typedef {object} HostContext
 * @property {(fn: () => (() => void) | void | undefined, label: string) => void} effect
 * @property {{ register(route: { kind: 'prefix' | 'exact', path: string, auth?: 'anonymous' | 'required' | 'deny', handler: RequestHandler }): (() => void) | undefined }} webServer auth 는 DSH 0.3+ 인증 정책 (0.2.x 는 무시)
 * @property {{ requestRejection?: (req: IncomingMessage) => number | undefined, admit?: unknown } | undefined} connection DSH 0.2.x 는 requestRejection, 0.3.x+ 는 admit
 */
/**
 * 설정 중 이 파일이 읽는 값 (volatile 참조일 수 있어 readLive로 읽음)
 * @typedef {{ tts?: unknown, appIcon?: unknown, avatarModelDir?: unknown, mutterKo?: unknown, mutterKoModel?: unknown, nativeMutter?: unknown, nativePet?: unknown, nativeMacosTest?: unknown, authCookieShort?: unknown, perfPetPrewarm?: unknown, perfPetIdleExitMinutes?: unknown, perfTextureQuality?: unknown, perfRenderScale?: unknown, perfFpsMode?: unknown, perfMutterIdleMinutes?: unknown }} HostConfig
 */

// 말풍선 음성(TTS). 설정 화면이 쓰는 값은 모두 volatile이어야 한다(Settings는 volatile 필드만 쓴다).
// 값의 범위·형식 검사는 요청마다 dsh-tts normalize가 맡고, 잘못된 값은 /dsh-tts/state가 이유를 알려 준다.
/**
 * 스키마의 volatile 변환 (설정 화면에서 바꾼 값을 요청마다 다시 읽기 위함)
 * @template R @param {{ volatile(): R }} schema @returns {R}
 */
const live = (schema) => schema.volatile()
export const TtsConfig = z.object({
  enabled: live(z.boolean().default(false)),
  openai: z.object({
    baseUrl: live(z.string().default('')),
    model: live(z.string().default('')),
    voice: live(z.string().default('')),
    // API 키 자체가 아니라 credentials 참조 이름. 저장된 키가 먼저, 없으면 같은 이름의 환경변수.
    apiKeyEnv: live(z.string().role('credential-ref').default('DSH_TTS_API_KEY')),
    extraBody: live(z.dict(z.any()).default({})),
    headers: live(z.dict(z.string()).default({})),
    textPrefix: live(z.string().default('')),
    timeoutMs: live(z.number().min(1000).max(600000).step(1).default(30000)),
  }),
  stream: z.object({
    pcmSampleRate: live(z.number().min(8000).max(48000).step(1).default(24000)),
  }),
  voiceLines: z.object({
    reactions: live(z.boolean().default(true)),
    status: live(z.boolean().default(false)),
    mutters: live(z.boolean().default(false)),
    others: live(z.boolean().default(true)),
  }),
  cache: z.object({
    enabled: live(z.boolean().default(true)),
  }),
})

/**
 * volatile 참조(.get())가 섞인 설정의 그 시점 평범한 값 변환
 * @param {any} value 설정 값 아무거나 (volatile 참조·객체·원시값이 섞임)
 * @returns {unknown}
 */
export function readLive(value) {
  if (value && typeof value.get === 'function') return structuredClone(value.get())
  if (!value || typeof value !== 'object' || Array.isArray(value)) return value
  return Object.fromEntries(Object.entries(value).map(([key, child]) => [key, readLive(child)]))
}

export const Config = z.object({
  character: z.boolean().default(true).volatile(),
  theme: z.boolean().default(true).volatile(),
  translation: z.boolean().default(true).volatile(),
  // 소품·옷·체형: 항목 정의는 shared/settings.js 하나 (펫 창 메뉴·설정 화면·캐릭터와 같은 목록)
  ...Object.fromEntries(OUTFIT_ITEMS.map(({ key }) => [key, z.boolean().default(false).volatile()])),
  bodyType: z.union(BODY_TYPES.map(({ key }) => z.const(key))).default('default').volatile(),
  // '대사 ex': 켜면 assets/dsc-lines-ex.json의 대사를 덮어쓴다 (기본 꺼짐)
  extraLines: z.boolean().default(false).volatile(),
  // 인증 쿠키 3일만 유지: DSH가 켤 때마다 만드는 인증 쿠키가 30일씩 쌓여 시작 오류("Web authentication failed")가 나는 것을 막음 (plugin/auth-cookie.js)
  authCookieShort: z.boolean().default(true).volatile(),
  tts: TtsConfig,
  // 한국어 혼잣말: 영어 추론 요약을 로컬 LLM(CPU)으로 캐릭터 말투 한국어로 바꿔 중얼거림 (기본 꺼짐. 켜면 엔진·기본 모델 약 1.6GB를 자동으로 받음)
  mutterKo: z.boolean().default(false).volatile(),
  // 한국어 혼잣말에 쓸 GGUF 모델 파일 (절대 경로). 비우면 기본 모델(Kanana 1.5 2.1B Q4_K_M)을 받아 쓴다
  mutterKoModel: z.string().default('').volatile(),
  // 시작할 때 가운데에서 크게 인사하는 등장 연출 (끄면 처음부터 제자리에 뜬다)
  intro: z.boolean().default(true).volatile(),
  // 모바일(터치 전용) 화면에서도 캐릭터를 보여 줄지 (기본 표시)
  mobileCharacter: z.boolean().default(true).volatile(),
  // 앱 아이콘을 DeepSeek짱 아이콘으로 (Windows는 바로가기, macOS는 앱의 Finder 아이콘. 실행 중 창·작업 표시줄 아이콘은 해당 없음)
  appIcon: z.boolean().default(true).volatile(),
  // 절전: 입력이 없으면 캐릭터가 화면 밖으로 나가 렌더링을 멈춤
  idleSleep: z.boolean().default(true).volatile(),
  idleSleepMinutes: z.number().min(0.5).max(60).default(1).volatile(),
  // 캐릭터 토글 단축키 (비워 두면 단축키 없음). 예: "Ctrl+Shift+D", "Alt+C"
  characterToggleKey: z.string().default('Ctrl+Shift+D').volatile(),
  // 캐릭터를 집어 옮길 때 누르고 있어야 하는 키 하나 (수식 키 또는 일반 키). 기본은 없음 (어깨 꾹 누르기·왼쪽·오른쪽 버튼 함께)
  dragKey: z.string().default('').volatile(),
  // 어깨를 1초 꾹 누른 뒤 끌어 옮기기 (트랙패드용, 기본 켜짐)
  shoulderGrab: z.boolean().default(true).volatile(),
  // 바깥 펫 창으로 내보내기·돌아오기 단축키 (비워 두면 단축키 없음). 예: "Ctrl+Shift+P"
  petToggleKey: z.string().default('Ctrl+Shift+P').volatile(),
  // 캔버스만 숨김/표시: 캐릭터를 내리지 않고 그리기만 멈춰 즉시 전환한다. 성능 부담이 있어 기본 꺼짐(원하는 사람만 켬).
  canvasToggle: z.boolean().default(false).volatile(),
  // 캔버스 숨김/표시 단축키 (canvasToggle이 켜져 있을 때만 동작, 비우면 없음). 예: "Ctrl+Shift+H"
  canvasToggleKey: z.string().default('Ctrl+Shift+H').volatile(),
  // 실험: 3D 모델 폴더(절대 경로, avatar.json과 모델 파일). 비우면 기본 Live2D 캐릭터. 모델은 배포하지 않고 사용자 폴더에서만 읽는다
  avatarModelDir: z.string().default('').volatile(),
  // 실험: 3D 외곽선 법선. smooth = 같은 위치 법선 평균(기본), model = 모델에 든 외곽선 메시(다듬은 법선·두께)
  avatarOutline: z.union([z.const('smooth'), z.const('model')]).default('smooth').volatile(),
  // 실험: 3D 눈썹 움직임 세기(배율, 0~2). 동작 코드의 눈썹 값은 Live2D 기준이라 3D 모델에서는 클 수 있음
  avatarBrowScale: z.number().min(0).max(2).default(1).volatile(),
  // 실험: 3D 눈썹이 목표로 부드럽게 따라가는 시간(ms, 0~300). 말할 때 눈썹이 툭 튀지 않게
  avatarBrowSmooth: z.number().min(0).max(300).default(80).volatile(),
  // 실험: 3D 앰비언트 오클루전(AO). 모델에 AO 맵이 없으면 정점 AO를 자동으로 굽고 캐시 파일로 남김 (avatar.json ao.enabled가 켜져 있어도 켜짐, 끄고 켜면 바로 반영)
  avatarAo: z.boolean().default(false).volatile(),
  // 실험: 3D AO 세기 (0~1). 간접광을 AO만큼 어둡게 하고 그림자 쪽으로 미는 정도, 매 프레임 반영
  avatarAoStrength: z.number().min(0).max(1).default(0.6).volatile(),
  // 성능 및 절약 (기본값은 0.10.2 호환 유지, 설정 화면에서 프리셋·개별 토글로 절약 적용)
  perfPetPrewarm: z.boolean().default(PERF_DEFAULTS.perfPetPrewarm).volatile(),
  perfPetIdleExitMinutes: z.number().min(0).max(60).default(PERF_DEFAULTS.perfPetIdleExitMinutes).volatile(),
  perfTextureQuality: z.union(TEXTURE_QUALITIES.map(({ key }) => z.const(key))).default(PERF_DEFAULTS.perfTextureQuality).volatile(),
  perfRenderScale: z.union(RENDER_SCALES.map(({ key }) => z.const(key))).default(PERF_DEFAULTS.perfRenderScale).volatile(),
  perfFpsMode: z.union(FPS_MODES.map(({ key }) => z.const(key))).default(PERF_DEFAULTS.perfFpsMode).volatile(),
  perfMutterIdleMinutes: z.number().min(0).max(60).default(PERF_DEFAULTS.perfMutterIdleMinutes).volatile(),
  // 한국어 혼잣말 네이티브(Rust dsc-helper) 엔진 (기본 auto = Windows x64 Rust 네이티브·macOS 기존 엔진, 실패 시 자동 폴백)
  nativeMutter: z.union(NATIVE_MODES.map(({ key }) => z.const(key))).default(NATIVE_DEFAULTS.nativeMutter).volatile(),
  // 바깥 펫 창 네이티브(Tauri v2 dsc-pet-native) 엔진 (기본 auto = Windows x64 Tauri v2·macOS 기존 Electron, 실패 시 자동 폴백)
  nativePet: z.union(NATIVE_MODES.map(({ key }) => z.const(key))).default(NATIVE_DEFAULTS.nativePet).volatile(),
  // macOS 실기 미검증 네이티브 테스트 옵트인 (기본 false = macOS 기존 엔진 유지, true로 전환 시 실패 기록 초기화 후 macOS universal 바이너리 테스트 허용)
  nativeMacosTest: z.boolean().default(NATIVE_DEFAULTS.nativeMacosTest).volatile(),
})
export const ASSET_PATH = '/deepseek-harness-kr/assets'
/** 호스트 쪽 진단 상태 조회 경로 (설정 화면이 시작 후 한 번 읽어 콘솔에 남김) */
export const STATUS_PATH = '/deepseek-harness-kr/status'
/** 3D 모델 폴더(avatarModelDir) 파일 경로 (인증된 요청만) */
export const AVATAR_PATH = '/deepseek-harness-kr/avatar'
const assets = fileURLToPath(new URL('../assets/', import.meta.url))
/** @type {Record<string, string | undefined>} */
const types = { '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.png': 'image/png', '.moc3': 'application/octet-stream', '.fbx': 'application/octet-stream', '.vrm': 'application/octet-stream', '.glb': 'model/gltf-binary', '.jpg': 'image/jpeg' }

/**
 * 자산 파일 요청 처리기 생성. GET·HEAD만 받고 ETag가 같으면 304
 * @param {string} [root] 자산 폴더 (기본 assets/)
 * @param {string} [prefix] 요청 경로 앞부분 (기본 ASSET_PATH)
 * @returns {RequestHandler}
 */
export function createAssetHandler(root = assets, prefix = ASSET_PATH) {
  return async (req, res) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405, { Allow: 'GET, HEAD' }); res.end(); return
    }
    try {
      // 경로 해석 전에 디코딩. 경로 문자열로 벗어나기·심볼릭 링크로 벗어나기 모두 거절로 처리
      const path = decodeURIComponent((req.url || '').split('?')[0])
      if (!path.startsWith(prefix + '/')) { res.writeHead(404); res.end(); return }
      const suffix = path.slice(prefix.length + 1)
      if (!suffix || suffix.includes('\\') || suffix.includes('\0')) { res.writeHead(404); res.end(); return }
      const base = await realpath(root)
      const target = await realpath(resolve(base, suffix))
      const rel = relative(base, target)
      if (!rel || rel === '..' || rel.startsWith('..' + sep) || isAbsolute(rel)) { res.writeHead(404); res.end(); return }
      const type = types[extname(target)]
      const info = await stat(target)
      if (!type || !info.isFile()) { res.writeHead(404); res.end(); return }
      // 자산 파일명은 고정이라, 캐시를 막아 두면 새로고침마다 무거운 자산을 통째로 다시 받는다.
      // 크기·수정시각으로 ETag를 만들고 If-None-Match와 같으면 304로 본문 없이 끝낸다.
      // 파일이 바뀌면 값도 바뀌므로 갱신은 그대로 반영된다.
      const etag = `"${info.size.toString(16)}-${Math.floor(info.mtimeMs).toString(16)}"`
      const validators = { 'cache-control': 'no-cache', 'x-content-type-options': 'nosniff', etag }
      if (req.headers['if-none-match'] === etag) { res.writeHead(304, validators); res.end(); return }
      res.writeHead(200, { 'content-type': type, 'content-length': info.size, ...validators })
      if (req.method === 'HEAD') res.end()
      else await pipeline(createReadStream(target), res)
    } catch (error) {
      if (!res.headersSent) { res.writeHead(error instanceof URIError ? 400 : 404); res.end() }
      else if (!res.destroyed) res.destroy(/** @type {Error} */ (error))
    }
  }
}

/**
 * 네이티브 사이드카 모드 정규화 ('auto' | 'on' | 'off', 기본 'auto')
 * @param {unknown} value
 * @returns {'auto' | 'on' | 'off'}
 */
export function normalizeNativeMode(value) {
  return value === 'on' || value === 'off' ? value : 'auto'
}

/**
 * 현재 플랫폼·아키텍처·설정 모드·macOS 테스트 플래그로 네이티브 Rust 엔진 활성 여부를 판정한다.
 * - 'off': 항상 legacy 고정
 * - win32-x64: 'auto'·'on' 모두 Rust 네이티브 활성
 * - darwin (arm64/x64): nativeMacosTest === true일 때만 'auto'·'on' 활성 (기본 false → legacy)
 * - 기타 플랫폼(win32-arm64·Linux 등): 항상 legacy
 * @param {'auto' | 'on' | 'off'} mode
 * @param {string} platform
 * @param {string} arch
 * @param {boolean} macosTest
 * @returns {boolean}
 */
export function isNativeModeEffective(mode, platform, arch, macosTest) {
  if (mode === 'off') return false
  if (platform === 'win32' && arch === 'x64') return true
  if (platform === 'darwin' && (arch === 'arm64' || arch === 'x64')) return macosTest === true
  return false
}

/**
 * 앱 바로가기 아이콘 적용 결과 중 알릴 만한 실패만 추림 (Windows가 아니거나 실행 경로가 없는 경우는 정상으로 봄)
 * @param {{ skipped?: string, message?: string } | undefined} result applyShortcutIcon 결과
 * @returns {{ reason: string, message?: string } | null} 실패면 사유, 아니면 null
 */
export function iconProblem(result) {
  if (!result?.skipped || result.skipped === 'platform' || result.skipped === 'no-exec-path') return null
  return { reason: result.skipped, ...(result.message ? { message: result.message } : {}) }
}

/**
 * 진단 상태 요청 처리기 생성. 인증을 통과한 GET만 받아 지금 상태를 JSON으로 응답
 * @param {() => object} read 지금 상태 읽기
 * @param {(req: IncomingMessage) => number | undefined} rejection 거절할 HTTP 상태 코드 (통과면 undefined)
 * @returns {RequestHandler}
 */
export function createStatusHandler(read, rejection) {
  return async (req, res) => {
    const denied = rejection(req)
    if (denied !== undefined) { res.writeHead(denied); res.end(); return }
    if (req.method !== 'GET') { res.writeHead(405, { Allow: 'GET' }); res.end(); return }
    res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
    res.end(JSON.stringify(read()))
  }
}

/**
 * 플러그인 시작: 자산·음성·펫 경로 등록, 앱 바로가기 아이콘 동기화
 * @param {HostContext} ctx @param {HostConfig | undefined} config 플러그인 설정 (volatile 참조가 섞임)
 * @param {{ applyIcon?: typeof applyShortcutIcon, avatarCacheDir?: string, nativeRuntime?: ReturnType<typeof createNativeRuntime>, mutterRuntime?: ReturnType<typeof createMutterRuntime>, petOptions?: Parameters<typeof createPetManager>[0] }} [options] 앱 아이콘 적용 함수·AO 캐시 폴더·런타임·펫 옵션 대체 (시험용, DSH는 넘기지 않음)
 */
export function apply(ctx, config, { applyIcon = applyShortcutIcon, avatarCacheDir, nativeRuntime: injectedNativeRuntime, mutterRuntime: injectedMutterRuntime, petOptions } = {}) {
  ctx.effect(() => ctx.webServer.register({ kind: 'prefix', path: ASSET_PATH, handler: createAssetHandler() }), 'deepseek-harness-kr: assets')
  // 말풍선 음성: 설정 화면에서 바꾼 값(volatile)을 요청마다 다시 읽는다. 꺼져 있으면 404.
  registerSpeechRoutes(ctx, () => normalizeTts(readLive(config?.tts)))
  // 펫·상태 경로 요청의 거절 상태 코드 (통과면 undefined). DSH 0.2.x 는 requestRejection, 0.3.x+ 는 WebServer 의 auth: 'required' 인증 (connectionRejection 참고)
  const rejection = connectionRejection(ctx)
  /** 앱 바로가기 아이콘의 마지막 실패 사유 (성공하거나 해당 없으면 null) */
  let appIconProblem = /** @type {{ reason: string, message?: string } | null} */ (null)
  // 3D 모델 폴더: 설정값(volatile)을 요청마다 읽고, 비어 있으면 404. 사용자 폴더라 인증된 요청만 받는다
  ctx.effect(() => ctx.webServer.register({ kind: 'prefix', path: AVATAR_PATH, auth: 'required', handler: async (req, res) => {
    const denied = rejection(req)
    if (denied !== undefined) { res.writeHead(denied); res.end(); return }
    const dir = readLive(config?.avatarModelDir)
    if (typeof dir !== 'string' || !dir.trim()) { res.writeHead(404); res.end(); return }
    await createAssetHandler(dir.trim(), AVATAR_PATH)(req, res)
  } }), 'deepseek-harness-kr: avatar')
  // 3D 모델 AO 굽기 캐시: 키는 모델 폴더 안 실제 파일·크기·수정 시각·굽기 설정으로 호스트가 정함 (avatar-cache.js)
  ctx.effect(() => ctx.webServer.register({ kind: 'exact', path: AVATAR_CACHE_PATH, auth: 'required',
    handler: createAoCacheHandler({ modelDir: () => readLive(config?.avatarModelDir), rejection, ...(avatarCacheDir ? { cacheDir: avatarCacheDir } : {}) }) }), 'deepseek-harness-kr: avatar cache')
  // 인증 쿠키 3일만 유지: 설정(volatile)을 몇 초마다 확인해 켜면 감싸고 끄면 되돌림. DSH 구조가 달라 감쌀 수 없으면 아무것도 하지 않음
  ctx.effect(() => {
    /** @type {(() => void) | null} */
    let restore = null
    const sync = () => {
      const want = readLive(config?.authCookieShort) !== false
      if (want && !restore) restore = shortenAuthCookies(ctx.connection)
      else if (!want && restore) { restore(); restore = null }
    }
    sync()
    const timer = setInterval(sync, 4000)
    timer.unref?.()
    return () => { clearInterval(timer); restore?.() }
  }, 'deepseek-harness-kr: auth cookie lifetime')
  // 한국어 혼잣말: 켜면 엔진·기본 모델을 사용자 폴더에 자동으로 받고(mutter-runtime.js) 모델을 메모리에 불러 둔다(끌 때까지 유지).
  // DSH 시작을 늦추지 않게, 시작 화면이 뜬 뒤 화면 쪽이 보내는 warm 요청에서 준비한다.
  // 경로는 설정값(volatile)을 요청마다 읽고, 꺼져 있으면 404, 준비 중이면 503(화면 쪽은 영어로 중얼거림)
  const log = (/** @type {string} */ message) => console.info('[deepseek-harness-kr]', message)
  const runtime = injectedMutterRuntime ?? createMutterRuntime({ log })
  const readNativeMutterMode = () => normalizeNativeMode(readLive(config?.nativeMutter))
  const readNativePetMode = () => normalizeNativeMode(readLive(config?.nativePet))
  const readNativeMacosTest = () => readLive(config?.nativeMacosTest) === true
  // 네이티브 사이드카 런타임(Option 1/S8): macOS는 nativeMacosTest===true일 때만 동적으로 허용, 기동 시점에는 절대 내려받지 않음
  const nativeRuntime = injectedNativeRuntime ?? createNativeRuntime({ log, macVerified: readNativeMacosTest })
  const runtimePlatform = nativeRuntime.platform ?? process.platform
  const runtimeArch = nativeRuntime.arch ?? process.arch
  let lastMacosTest = readNativeMacosTest()
  /**
   * nativeMacosTest가 false → true로 전환되는 순간 영구 실패 기록(failed-versions.json)을 비워
   * macOS 테스터가 이전 실패 스탬프에 막히지 않고 깨끗하게 재시도할 수 있게 한다.
   * @returns {boolean}
   */
  const syncNativeMacosTest = () => {
    const current = readNativeMacosTest()
    if (current && !lastMacosTest) {
      try { nativeRuntime.clearFailures?.() } catch {}
    }
    lastMacosTest = current
    return current
  }
  const nativeCallOpts = () => ({ allowUnverifiedMacos: syncNativeMacosTest() })
  const isNativeMutterEnabled = () => isNativeModeEffective(readNativeMutterMode(), runtimePlatform, runtimeArch, syncNativeMacosTest())
  const isNativePetEnabled = () => isNativeModeEffective(readNativePetMode(), runtimePlatform, runtimeArch, syncNativeMacosTest())
  /** 현재 활성 펫 매니저의 런타임 진단 정보 조회 (pet effect 수명과 연동) */
  let petRuntimeInfo = () => ({
    mode: readNativePetMode(),
    engine: /** @type {'none' | 'electron' | 'native'} */ ('none'),
    version: /** @type {string | null} */ (null),
    state: 'none',
    supported: false,
    lastFallbackReason: /** @type {string | null} */ (null),
  })
  const readCustomModel = () => {
    const model = readLive(config?.mutterKoModel)
    return typeof model === 'string' ? model.trim().replace(/^"|"$/g, '') : ''
  }
  const resolveNativeHelper = () => {
    if (!isNativeMutterEnabled()) return null
    const info = nativeRuntime.check('helper', nativeCallOpts())
    if (!info.ok || !info.ready) return null
    return { executable: info.executable, version: info.version, protocol: info.protocol }
  }
  /** 준비가 끝난 모델 파일 (꺼져 있거나 준비 중·유휴 종료 상태면 빈 문자열) */
  let activeModel = ''
  // 엔진은 별도 프로세스에서(낮은 CPU 우선순위): 이 호스트는 엔진을 불러오지 않아 DSH가 멈추거나 느려지지 않는다
  const mutter = createMutterWorker({
    engineEntry: async () => {
      if (!runtime.ready()) await runtime.prepare(readCustomModel())
      return runtime.engineEntry()
    },
    resolveNative: resolveNativeHelper,
    onNativeFailure: (version, reason) => {
      try { nativeRuntime.recordFailure('helper', version, reason) } catch {}
    },
    log,
    onIdleUnload: () => { activeModel = '' },
  })
  ctx.effect(() => {
    const readMutterIdleMs = () => {
      const m = Number(readLive(config?.perfMutterIdleMinutes) ?? 0)
      return Number.isFinite(m) && m > 0 ? m * 60000 : Infinity
    }
    const settings = () => ({
      enabled: readLive(config?.mutterKo) === true,
      custom: readCustomModel(),
      nativeMode: readNativeMutterMode(),
      nativeEnabled: isNativeMutterEnabled(),
    })
    const read = () => ({ enabled: settings().enabled, modelPath: activeModel })
    let last = ''
    let lastNativeEnabled = isNativeMutterEnabled()
    /**
     * 네이티브 dsc-helper가 활성 상태이고 아직 미설치면 백그라운드에서 온디맨드 내려받기 시작(S8).
     * 내려받는 동안은 기존 legacy 엔진을 그대로 쓰고, 완료되면 다음 warm으로 안전 전환한다.
     */
    const ensureNativeHelperBackground = (/** @type {string} */ key) => {
      if (!isNativeMutterEnabled()) return
      const opts = nativeCallOpts()
      const check = nativeRuntime.check('helper', opts)
      if (!check.ok || check.ready) return
      void nativeRuntime.ensure('helper', opts).then((result) => {
        if (!result.ok || last !== key || !isNativeMutterEnabled() || !activeModel) return
        void mutter.warm(activeModel)
      }, (error) => {
        log('네이티브 dsc-helper 준비 실패(legacy 유지): ' + (error?.message ?? error))
      })
    }
    /** 준비 시작: 엔진·모델 확인(없으면 받기) 뒤 모델을 메모리에 불러 둠. 같은 설정으로 이미 준비됐으면 불러오기만 */
    const warmUp = () => {
      const key = last
      if (!key) return
      const { custom, nativeEnabled } = settings()
      if (nativeEnabled) {
        const helperCheck = nativeRuntime.check('helper', nativeCallOpts())
        if (helperCheck.ok && helperCheck.ready && custom) {
          activeModel = custom
          void mutter.warm(custom)
          return
        }
        ensureNativeHelperBackground(key)
      }
      runtime.prepare(custom).then((file) => {
        if (last !== key) return
        activeModel = file
        void mutter.warm(file)
      }, (error) => log('한국어 혼잣말 준비 실패: ' + (error?.message ?? error)))
    }
    const unregister = ctx.webServer.register({ kind: 'exact', path: MUTTER_KO_PATH, auth: 'required', handler: createMutterHandler(mutter, read, rejection, warmUp) })
    // DSH가 시작될 때는 아무것도 하지 않고, 화면이 뜬 뒤 화면 쪽이 보내는 warm 요청에서 준비한다(시작을 늦추지 않게).
    // 시작한 뒤에 켜거나 모델 파일을 바꾸면 바로 준비, 끄면 메모리에서 내림 (설정은 volatile이라 몇 초마다 확인, 바뀐 경우에만. 실패하면 껐다 켜서 다시 시도)
    let starting = true
    const sync = () => {
      mutter.setIdleMs(readMutterIdleMs())
      const { enabled, custom, nativeEnabled } = settings()
      const key = enabled ? 'on:' + custom : ''
      const nativeChanged = nativeEnabled !== lastNativeEnabled
      lastNativeEnabled = nativeEnabled
      if (key !== last) {
        last = key
        activeModel = ''
        if (!key) { void mutter.dispose(); return }
        if (!starting) warmUp()
        return
      }
      if (!starting && key && nativeChanged) {
        if (nativeEnabled) {
          const check = nativeRuntime.check('helper', nativeCallOpts())
          if (check.ok && check.ready && activeModel) void mutter.warm(activeModel)
          else if (check.ok && !check.ready) ensureNativeHelperBackground(key)
        } else if (mutter.engine() === 'native') {
          void mutter.dispose().then(() => {
            if (last === key && activeModel) void mutter.warm(activeModel)
          })
        }
      }
    }
    sync()
    starting = false
    const timer = setInterval(sync, 4000)
    timer.unref?.()
    return () => { clearInterval(timer); unregister?.(); void mutter.dispose() }
  }, 'deepseek-harness-kr: korean mutters')
  ctx.effect(() => ctx.webServer.register({
    kind: 'exact',
    path: STATUS_PATH,
    auth: 'required',
    handler: createStatusHandler(() => {
      const macosTest = syncNativeMacosTest()
      const nativeStatus = nativeRuntime.status({ allowUnverifiedMacos: macosTest })
      const petRt = petRuntimeInfo()
      return {
        platform: runtimePlatform,
        arch: runtimeArch,
        nativeMacosTest: macosTest,
        appIcon: appIconProblem,
        mutterKo: {
          ...runtime.status(),
          model: mutter.status(),
          native: {
            mode: readNativeMutterMode(),
            effective: isNativeMutterEnabled(),
            engine: mutter.engine(),
            nativeMacosTest: macosTest,
            ...nativeStatus.helper,
          },
        },
        petNative: {
          ...nativeStatus.pet,
          mode: petRt.mode,
          effective: isNativePetEnabled(),
          engine: petRt.engine,
          petState: petRt.state,
          lastFallbackReason: petRt.lastFallbackReason,
          nativeMacosTest: macosTest,
        },
        native: {
          ...nativeStatus,
          nativeMacosTest: macosTest,
        },
      }
    }, rejection),
  }), 'deepseek-harness-kr: status')
  ctx.effect(() => {
    const readPetIdleMs = () => {
      const m = Number(readLive(config?.perfPetIdleExitMinutes) ?? 0)
      return Number.isFinite(m) && m > 0 ? m * 60000 : 0
    }
    const readPetPerf = () => ({
      textureQuality: readLive(config?.perfTextureQuality),
      renderScale: readLive(config?.perfRenderScale),
      fpsMode: readLive(config?.perfFpsMode),
    })
    /**
     * 온디맨드 네이티브 펫 준비(S8/Option 1): 펫을 실제로 열거나 워밍할 때만 호출된다(DSH 기동 시 절대 호출 안 됨).
     * 이미 설치돼 있으면 실행 파일 정보를 반환하고, 미설치면 백그라운드 다운로드만 시작한 뒤 이번 세션은 Electron으로 즉시 실행한다.
     * macOS(nativeMacosTest=false)·미지원 플랫폼·실패 버전은 다운로드 없이 즉시 null(Electron 폴백)을 반환한다.
     */
    const prepareNativePet = () => {
      if (!isNativePetEnabled()) return null
      const opts = nativeCallOpts()
      const info = nativeRuntime.check('pet', opts)
      if (info.ok && info.ready) {
        return { executable: info.executable, version: info.version, protocol: info.protocol }
      }
      if (info.ok && !info.ready) {
        void nativeRuntime.ensure('pet', opts).catch((error) => {
          log('네이티브 dsc-pet-native 준비 실패(Electron 유지): ' + (error?.message ?? error))
        })
      }
      return null
    }
    const pet = createPetManager({
      assets,
      avatarDir: () => readLive(config?.avatarModelDir),
      perf: readPetPerf,
      idleExitMs: readPetIdleMs,
      nativeMode: readNativePetMode,
      nativeReady: () => isNativePetEnabled() && nativeRuntime.check('pet', nativeCallOpts()).ready,
      nativePrepare: prepareNativePet,
      onNativeFailure: (version, reason) => {
        try { nativeRuntime.recordFailure('pet', version, reason) } catch {}
      },
      ...petOptions,
    })
    petRuntimeInfo = () => pet.runtimeInfo()
    const unregister = ctx.webServer.register({ kind: 'prefix', path: PET_PATH, auth: 'required', handler: createPetHandler(pet, rejection) })
    let lastIdle = readPetIdleMs()
    const timer = setInterval(() => {
      syncNativeMacosTest()
      const next = readPetIdleMs()
      if (next !== lastIdle) { lastIdle = next; pet.refreshIdleExit() }
    }, 4000)
    timer.unref?.()
    return () => {
      clearInterval(timer)
      unregister?.()
      pet.dispose()
      petRuntimeInfo = () => ({ mode: readNativePetMode(), engine: 'none', version: null, state: 'none', supported: false, lastFallbackReason: null })
    }
  }, 'deepseek-harness-kr: pet')
  // 앱 아이콘(Windows 바로가기·macOS 앱 Finder 아이콘): 켜면 시작할 때·플러그인 업데이트 후에 적용하고, 끄면 원래 아이콘으로 되돌린다.
  // 설정은 volatile이라 몇 초마다 확인해 바뀐 경우에만 실행한다(같은 값이면 아무 것도 하지 않음).
  ctx.effect(() => {
    let last = /** @type {boolean | null} */ (null), stopped = false
    /** 앱 아이콘 설정이 바뀐 경우에만 바로가기 아이콘 적용 (멈춘 뒤에는 무시) */
    const sync = () => {
      if (stopped) return
      const enabled = readLive(config?.appIcon) !== false
      if (enabled === last) return
      last = enabled
      applyIcon({ assetsDir: assets, enabled })
        .then((result) => { appIconProblem = iconProblem(result) })
        .catch((error) => { appIconProblem = { reason: 'failed', message: String(error?.message ?? error) } })
    }
    sync()
    const timer = setInterval(sync, 4000)
    timer.unref?.()
    return () => { stopped = true; clearInterval(timer) }
  }, 'deepseek-harness-kr: app icon')
}
