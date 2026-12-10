// @ts-check
// 한국어 혼잣말 엔진을 DSH 호스트 밖 별도 프로세스에서 돌린다.
// - 기본(legacy): 이 파일을 Node 모드로 띄워(DSH 데스크톱이면 DSH 실행 파일, ELECTRON_RUN_AS_NODE) node-llama-cpp를 돌린다.
// - 실험(native): resolveNative()가 준비된 dsc-helper 실행 파일을 돌려주면 JSON-line stdin/stdout으로 통신한다.
//   hello(protocol=1) 핸드셰이크를 검증하고, 출력 원문에 JS 쪽 cleanMutter + "주인님" 정리를 적용한다.
//   단일 엔진 상호 배제를 보장해 native와 node-llama-cpp가 동시에 모델을 올리지 못하게 하며,
//   STATUS_ILLEGAL_INSTRUCTION·조기 종료·핸드셰이크 실패 시 onNativeFailure로 영구 기록한 뒤 legacy로 자동 폴백한다.
// - 프로세스 쪽(DSC_MUTTER_WORKER=1로 실행됐을 때): mutter-ko.js 번역기를 IPC 메시지(load·translate·abort)로 움직인다.
import { fork, spawn as nodeSpawn } from 'node:child_process'
import { constants, setPriority } from 'node:os'
import { fileURLToPath } from 'node:url'
import { cleanMutter, createMutterTranslator } from './mutter-ko.js'
import { DEFAULT_PROTOCOL, verifyHello } from './native-runtime.js'

const WORKER_FILE = fileURLToPath(import.meta.url)
const MAX_NATIVE_LINE_BYTES = 1024 * 1024
const DEFAULT_HELLO_TIMEOUT_MS = 10_000
const EXIT_WAIT_MS = 350

/**
 * 별도 프로세스에 쓸 Node 실행 파일: DSH 데스크톱이 넘겨 주는 실행 파일, 없으면 지금 실행 파일(Electron이면 Node 모드로 띄움)
 * @returns {string}
 */
export function workerExecutable(env = process.env, execPath = process.execPath) {
  return env.DSH_DESKTOP_NODE_EXECUTABLE || execPath
}

/**
 * 네이티브 dsc-helper 원문 출력 → 말풍선 한 줄 (mutter-ko.js와 동일한 정리 + "주인님" 떼기)
 * @param {string} raw
 * @param {string} sourceText
 * @returns {string}
 */
export function formatNativeMutter(raw, sourceText) {
  const line = cleanMutter(raw)
  return /\buser\b/i.test(sourceText) ? line : line.replace(/^주인님\s*[,，]\s*/, '')
}

/**
 * 네이티브 프로세스 종료 코드·시그널을 영구 실패 사유 코드로 분류 (M10, M11)
 * @param {number | null} code
 * @param {NodeJS.Signals | null} signal
 * @returns {string}
 */
export function classifyNativeExit(code, signal) {
  if (signal === 'SIGILL' || code === 0xC000001D || code === -1073741795 || code === 132) {
    return 'STATUS_ILLEGAL_INSTRUCTION'
  }
  if (signal === 'SIGKILL' || code === 137) return 'SIGKILL'
  if (signal) return `signal:${signal}`
  if (typeof code === 'number' && code !== 0) return `exit-code:${code}`
  return 'early-exit'
}

/**
 * @typedef {{ executable: string, version: string, protocol?: number }} NativeHelperTarget
 */

/**
 * 호스트 쪽 번역기 대리자 (mutter-ko.js 번역기와 같은 모양: translate·warm·status·dispose)
 * @param {object} options
 * @param {() => Promise<string>} options.engineEntry 엔진 모듈 주소 (file:// 또는 패키지 이름)
 * @param {typeof fork} [options.forkImpl]
 * @param {typeof nodeSpawn} [options.spawnImpl]
 * @param {string} [options.execPath]
 * @param {(message: string) => void} [options.log]
 * @param {number} [options.idleMs] 유휴 시 워커 프로세스 종료 시간(ms, 기본 Infinity = 종료 안 함)
 * @param {() => void} [options.onIdleUnload] 유휴 종료 직후 호스트 알림 (activeModel 초기화용)
 * @param {() => NativeHelperTarget | null | Promise<NativeHelperTarget | null>} [options.resolveNative] 준비된 네이티브 dsc-helper 정보 조회
 * @param {(version: string, reason: string) => void} [options.onNativeFailure] 네이티브 크래시·핸드셰이크 실패 기록 콜백
 * @param {number} [options.helloTimeoutMs] 네이티브 hello 핸드셰이크 대기 제한(ms)
 */
export function createMutterWorker({
  engineEntry,
  forkImpl = fork,
  spawnImpl = nodeSpawn,
  execPath = workerExecutable(),
  log = () => {},
  idleMs = Infinity,
  onIdleUnload = () => {},
  resolveNative,
  onNativeFailure = () => {},
  helloTimeoutMs = DEFAULT_HELLO_TIMEOUT_MS,
}) {
  /** @type {import('node:child_process').ChildProcess | null} */
  let child = null
  /** @type {'none' | 'legacy' | 'native'} */
  let activeBackend = 'none'
  /** @type {NativeHelperTarget | null} */
  let activeNativeMeta = null
  let nextId = 1
  /** @type {Map<number, { resolve: (value: any) => void, reject: (error: Error) => void }>} */
  const pending = new Map()
  let loadedPath = /** @type {string | null} */ (null)
  let loadingPath = ''
  let problem = /** @type {string | null} */ (null)
  let currentIdleMs = typeof idleMs === 'number' && idleMs > 0 ? idleMs : Infinity
  let idleTimer = /** @type {NodeJS.Timeout | null} */ (null)
  let idleUnloaded = false
  /** 프로세스 종료·전환·생성을 직렬화해 두 엔진이 동시에 떠 있지 못하게 막는 락 */
  let lifecycleQueue = Promise.resolve()
  let generation = 0
  let warmGen = 0

  /**
   * 수명 전환 작업 직렬화
   * @template T
   * @param {() => Promise<T>} fn
   * @returns {Promise<T>}
   */
  const withLifecycleLock = (fn) => {
    const next = lifecycleQueue.then(fn, fn)
    lifecycleQueue = next.then(() => {}, () => {})
    return next
  }

  const clearIdleTimer = () => {
    clearTimeout(/** @type {NodeJS.Timeout | undefined} */ (idleTimer))
    idleTimer = null
  }

  /**
   * 현재 떠 있는 자식 프로세스를 완전히 내리고 종료를 짧게 기다린다 (단일 엔진 상호 배제).
   * @param {string} reason
   */
  const terminateChild = async (reason) => {
    const proc = child
    const wasNative = activeBackend === 'native'
    child = null
    activeBackend = 'none'
    activeNativeMeta = null
    loadedPath = null
    loadingPath = ''
    for (const waiter of pending.values()) {
      waiter.reject(Object.assign(new Error(reason), { code: 'disposed' }))
    }
    pending.clear()
    if (!proc || proc.exitCode !== null || proc.signalCode !== null) return

    await new Promise((resolveExit) => {
      let settled = false
      const finish = () => {
        if (settled) return
        settled = true
        clearTimeout(killTimer)
        clearTimeout(giveUpTimer)
        resolveExit(undefined)
      }
      proc.once('exit', finish)
      proc.once('close', finish)
      proc.once('error', finish)

      if (wasNative) {
        try { proc.stdin?.end() } catch {}
      } else {
        try { proc.kill() } catch {}
      }

      const killTimer = setTimeout(() => {
        if (!settled && proc.exitCode === null && proc.signalCode === null) {
          try { proc.kill() } catch {}
        }
      }, wasNative ? 120 : 0)
      killTimer.unref?.()

      const giveUpTimer = setTimeout(finish, EXIT_WAIT_MS)
      giveUpTimer.unref?.()
    })
    log('한국어 혼잣말 엔진 프로세스를 끝냈습니다')
  }

  /** 유휴 종료 타이머 갱신: 모델이 올라와 있고 진행 중인 요청이 없을 때만 예약 */
  const touchIdle = () => {
    clearIdleTimer()
    if (!child || !loadedPath || pending.size > 0 || !Number.isFinite(currentIdleMs) || currentIdleMs <= 0) return
    idleTimer = setTimeout(() => {
      idleTimer = null
      if (!child || pending.size > 0) return
      idleUnloaded = true
      log('한국어 혼잣말 유휴 시간 경과로 엔진 프로세스를 내립니다')
      void withLifecycleLock(() => terminateChild('혼잣말 엔진이 유휴 종료되었습니다')).then(() => {
        try { onIdleUnload() } catch {}
      })
    }, currentIdleMs)
    idleTimer.unref?.()
  }

  /** legacy Node 워커 프로세스 띄우기 (이미 legacy가 떠 있으면 그대로) */
  const spawnLegacyLocked = async () => {
    if (child && activeBackend === 'legacy') return child
    if (child) await terminateChild('기존 혼잣말 엔진으로 전환합니다')
    // windowsHide: 콘솔 창이 뜨지 않게 (fork가 spawn에 그대로 넘기지만 형식 정의에는 없음)
    const proc = forkImpl(WORKER_FILE, [], /** @type {import('node:child_process').ForkOptions} */ ({
      execPath,
      env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', DSC_MUTTER_WORKER: '1' },
      stdio: ['ignore', 'ignore', 'pipe', 'ipc'],
      windowsHide: true,
    }))
    child = proc
    activeBackend = 'legacy'
    activeNativeMeta = null
    try { if (proc.pid) setPriority(proc.pid, constants.priority.PRIORITY_BELOW_NORMAL) } catch {}
    proc.stderr?.on('data', () => {})   // 엔진 로그는 버림 (파이프가 차서 멈추지 않게 읽기만)
    proc.on('message', (/** @type {any} */ message) => {
      const waiter = pending.get(message?.id)
      if (!waiter) return
      pending.delete(message.id)
      if (message.error) waiter.reject(Object.assign(new Error(message.error), { code: message.code }))
      else waiter.resolve(message)
    })
    const gone = () => {
      if (child !== proc) return
      clearIdleTimer()
      child = null
      activeBackend = 'none'
      activeNativeMeta = null
      loadedPath = null
      loadingPath = ''
      for (const waiter of pending.values()) {
        waiter.reject(Object.assign(new Error('혼잣말 엔진 프로세스가 끝났습니다'), { code: 'worker-exit' }))
      }
      pending.clear()
    }
    proc.once('exit', gone)
    proc.once('error', (error) => { problem = String(error?.message ?? error); gone() })
    log('한국어 혼잣말 엔진 프로세스를 띄웠습니다 (pid ' + proc.pid + ')')
    return proc
  }

  /**
   * 네이티브 dsc-helper 프로세스 기동 및 M3 hello(protocol=1) 핸드셰이크 검증.
   * 실패 시 onNativeFailure를 호출하고 프로세스를 정리한 뒤 nativeFailed 오류를 던진다.
   * @param {NativeHelperTarget} target
   */
  const spawnNativeLocked = async (target) => {
    if (
      child &&
      activeBackend === 'native' &&
      activeNativeMeta?.executable === target.executable &&
      activeNativeMeta?.version === target.version
    ) {
      return child
    }
    if (child) await terminateChild('네이티브 혼잣말 엔진으로 전환합니다')

    const expectedProtocol = target.protocol ?? DEFAULT_PROTOCOL
    const spawnGen = generation
    let failureRecorded = false
    /** @param {string} reason */
    const reportFailureOnce = (reason) => {
      if (failureRecorded) return
      failureRecorded = true
      try { onNativeFailure(target.version, reason) } catch {}
    }

    const proc = spawnImpl(target.executable, ['mutter'], {
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    })
    if (!proc.stdin || !proc.stdout) {
      try { proc.kill() } catch {}
      reportFailureOnce('missing-stdio')
      throw Object.assign(new Error('네이티브 dsc-helper stdio 파이프를 열지 못했습니다'), {
        code: 'native-spawn',
        nativeFailed: true,
        nativeReason: 'missing-stdio',
      })
    }

    child = proc
    activeBackend = 'native'
    activeNativeMeta = target
    try { if (proc.pid) setPriority(proc.pid, constants.priority.PRIORITY_BELOW_NORMAL) } catch {}

    let stderrTail = ''
    proc.stderr?.on('data', (chunk) => {
      stderrTail = (stderrTail + chunk.toString('utf8')).slice(-512)
    })

    let handshakeDone = false
    /** @type {(value: any) => void} */
    let resolveHello = () => {}
    /** @type {(error: Error) => void} */
    let rejectHello = () => {}
    const helloPromise = new Promise((res, rej) => {
      resolveHello = res
      rejectHello = rej
    })

    const helloTimer = setTimeout(() => {
      if (handshakeDone) return
      const reason = 'hello-timeout'
      reportFailureOnce(reason)
      rejectHello(Object.assign(new Error('네이티브 dsc-helper hello 핸드셰이크 시간이 초과되었습니다'), {
        code: 'native-hello-timeout',
        nativeFailed: true,
        nativeReason: reason,
      }))
    }, helloTimeoutMs)
    helloTimer.unref?.()

    /**
     * 네이티브 치명적 오류 처리: 영구 실패 기록 + 대기 요청 모두 nativeFailed로 거절
     * @param {string} reason
     * @param {string} message
     * @param {string} code
     */
    const crashNative = (reason, message, code) => {
      clearTimeout(helloTimer)
      const isActive = child === proc
      if (isActive) {
        clearIdleTimer()
        child = null
        activeBackend = 'none'
        activeNativeMeta = null
        loadedPath = null
        loadingPath = ''
      }
      if (!isActive && handshakeDone) return
      reportFailureOnce(reason)
      const err = Object.assign(new Error(message), { code, nativeFailed: true, nativeReason: reason })
      if (!handshakeDone) {
        handshakeDone = true
        rejectHello(err)
      }
      for (const waiter of pending.values()) waiter.reject(err)
      pending.clear()
      if (proc.exitCode === null && proc.signalCode === null) {
        try { proc.kill() } catch {}
      }
    }

    let lineBuf = ''
    proc.stdout.setEncoding('utf8')
    proc.stdout.on('data', (chunk) => {
      lineBuf += chunk
      if (Buffer.byteLength(lineBuf, 'utf8') > MAX_NATIVE_LINE_BYTES) {
        crashNative('stdout-line-limit', '네이티브 dsc-helper 응답 한 줄이 1 MiB를 넘었습니다', 'native-protocol')
        return
      }
      for (let nl; (nl = lineBuf.indexOf('\n')) >= 0;) {
        const line = lineBuf.slice(0, nl).trim()
        lineBuf = lineBuf.slice(nl + 1)
        if (!line) continue
        let msg
        try {
          msg = JSON.parse(line)
        } catch {
          if (!handshakeDone) {
            crashNative('hello-invalid-json', `네이티브 dsc-helper hello 응답이 JSON이 아닙니다: ${line.slice(0, 120)}`, 'native-handshake')
            return
          }
          continue
        }
        if (!handshakeDone) {
          const check = verifyHello(msg, expectedProtocol)
          if (!check.ok) {
            const reason = `hello-${check.reason}`
            crashNative(reason, `네이티브 dsc-helper 핸드셰이크 불일치 (${check.reason})`, 'native-handshake')
            return
          }
          handshakeDone = true
          clearTimeout(helloTimer)
          resolveHello(check)
          continue
        }
        const waiter = pending.get(msg?.id)
        if (!waiter) continue
        pending.delete(msg.id)
        if (msg.error) waiter.reject(Object.assign(new Error(String(msg.error)), { code: msg.code }))
        else waiter.resolve(msg)
      }
    })

    proc.once('error', (error) => {
      const code = /** @type {NodeJS.ErrnoException} */ (error)?.code || 'spawn-error'
      crashNative(`spawn:${code}`, `네이티브 dsc-helper 실행 실패: ${error?.message ?? error}`, 'native-spawn')
    })

    proc.once('exit', (code, signal) => {
      if (child !== proc && handshakeDone) return
      const reason = classifyNativeExit(code, signal)
      const tail = stderrTail.trim() ? ` (${stderrTail.trim()})` : ''
      crashNative(reason, `네이티브 dsc-helper가 종료되었습니다: ${reason}${tail}`, 'native-exit')
    })

    try {
      await helloPromise
      if (generation !== spawnGen || child !== proc) {
        await terminateChild('혼잣말 엔진이 정리되었습니다')
        throw Object.assign(new Error('혼잣말 엔진이 정리되었습니다'), { code: 'disposed' })
      }
      log(`네이티브 dsc-helper(${target.version}) 프로세스를 띄웠습니다 (pid ${proc.pid})`)
      return proc
    } catch (error) {
      if (child === proc) await terminateChild('네이티브 핸드셰이크 실패 정리')
      else if (proc.exitCode === null && proc.signalCode === null) {
        try { proc.kill() } catch {}
      }
      throw error
    }
  }

  /**
   * 네이티브 dsc-helper로 JSON 한 줄 전송
   * @param {import('node:child_process').ChildProcess} proc
   * @param {object} payload
   */
  const writeNativeLine = (proc, payload) => {
    try {
      proc.stdin?.write(JSON.stringify(payload) + '\n')
    } catch {
      // exit/error 핸들러가 대기 요청을 정리한다
    }
  }

  /**
   * legacy 워커에 메시지 보내고 답 기다리기
   * @param {object} message
   * @returns {Promise<any>}
   */
  const callLegacy = async (message) => {
    const proc = await withLifecycleLock(() => spawnLegacyLocked())
    return await new Promise((resolve, reject) => {
      const id = nextId++
      pending.set(id, { resolve, reject })
      try {
        proc.send({ ...message, id })
      } catch (error) {
        pending.delete(id)
        reject(error)
      }
    })
  }

  /**
   * 네이티브 dsc-helper에 메시지 보내고 답 기다리기
   * @param {NativeHelperTarget} target
   * @param {object} message
   * @param {AbortSignal} [signal]
   * @returns {Promise<any>}
   */
  const callNative = async (target, message, signal) => {
    const proc = await withLifecycleLock(() => spawnNativeLocked(target))
    if (signal?.aborted) return { text: '' }
    return await new Promise((resolve, reject) => {
      const id = nextId++
      const onAbort = () => writeNativeLine(proc, { type: 'abort', target: id })
      signal?.addEventListener('abort', onAbort, { once: true })
      pending.set(id, {
        resolve: (value) => {
          signal?.removeEventListener('abort', onAbort)
          resolve(value)
        },
        reject: (error) => {
          signal?.removeEventListener('abort', onAbort)
          reject(error)
        },
      })
      writeNativeLine(proc, { ...message, id })
    })
  }

  /**
   * 현재 사용 가능한 네이티브 대상 조회 (미설정·오류면 null → legacy)
   * @returns {Promise<NativeHelperTarget | null>}
   */
  const readNativeTarget = async () => {
    if (!resolveNative) return null
    try {
      const resolved = await resolveNative()
      return resolved?.executable && resolved?.version ? resolved : null
    } catch {
      return null
    }
  }

  return {
    /**
     * 모델 불러 두기 (이미 불러왔거나 불러오는 중이면 그대로).
     * 네이티브가 사용 가능하면 dsc-helper로 시도하고, 치명적 크래시·핸드셰이크 실패 시 legacy로 자동 폴백한다.
     * @param {string} modelPath
     */
    async warm(modelPath) {
      const nativeTarget = await readNativeTarget()
      const wantBackend = nativeTarget ? 'native' : 'legacy'
      if (loadedPath === modelPath && activeBackend === wantBackend) return
      if (loadingPath === modelPath && activeBackend === wantBackend) return
      clearIdleTimer()
      idleUnloaded = false
      const mine = ++warmGen
      loadingPath = modelPath
      try {
        if (nativeTarget) {
          try {
            const reply = await callNative(nativeTarget, { type: 'load', modelPath })
            if (mine !== warmGen) return
            problem = reply.problem ?? null
            loadedPath = reply.problem ? null : modelPath
            return
          } catch (error) {
            if (!/** @type {any} */ (error)?.nativeFailed) throw error
            log(`네이티브 dsc-helper 준비 실패(${/** @type {any} */ (error)?.nativeReason ?? 'unknown'}) → legacy 엔진으로 폴백합니다`)
          }
        }
        const reply = await callLegacy({ type: 'load', modelPath, entry: await engineEntry() })
        if (mine !== warmGen) return
        problem = reply.problem ?? null
        loadedPath = reply.problem ? null : modelPath
      } catch (error) {
        if (mine === warmGen) problem = String(/** @type {Error} */ (error)?.message ?? error)
      } finally {
        if (mine === warmGen) loadingPath = ''
        touchIdle()
      }
    },
    /**
     * 영어 한 줄 → 한국어 혼잣말 (요청이 끊기면 프로세스 쪽 생성도 멈춤).
     * 네이티브 실패 시 즉시 영구 기록 후 같은 요청을 legacy 엔진으로 폴백 처리한다.
     * @param {string} modelPath @param {string} text @param {AbortSignal} [signal]
     * @returns {Promise<string>}
     */
    async translate(modelPath, text, signal) {
      clearIdleTimer()
      idleUnloaded = false
      const nativeTarget = await readNativeTarget()
      try {
        if (nativeTarget) {
          try {
            const reply = await callNative(nativeTarget, { type: 'translate', modelPath, text }, signal)
            loadedPath = modelPath
            problem = null
            return formatNativeMutter(String(reply.text ?? ''), text)
          } catch (error) {
            if (!/** @type {any} */ (error)?.nativeFailed || signal?.aborted) throw error
            log(`네이티브 dsc-helper 실행 실패(${/** @type {any} */ (error)?.nativeReason ?? 'unknown'}) → legacy 엔진으로 폴백합니다`)
          }
        }
        const entry = await engineEntry()
        const proc = await withLifecycleLock(() => spawnLegacyLocked())
        if (signal?.aborted) return ''
        const reqId = nextId++
        const onAbort = () => { try { proc.send({ type: 'abort', target: reqId }) } catch {} }
        signal?.addEventListener('abort', onAbort, { once: true })
        try {
          const reply = await new Promise((resolve, reject) => {
            pending.set(reqId, { resolve, reject })
            try {
              proc.send({ type: 'translate', modelPath, text, entry, id: reqId })
            } catch (error) {
              pending.delete(reqId)
              reject(error)
            }
          })
          loadedPath = modelPath
          problem = null
          return reply.text ?? ''
        } finally {
          signal?.removeEventListener('abort', onAbort)
        }
      } catch (error) {
        problem = String(/** @type {Error} */ (error)?.message ?? error)
        throw error
      } finally {
        touchIdle()
      }
    },
    /** 유휴 종료 시간 동적 변경 (ms, 0 이하·Infinity면 종료 안 함. 값이 같으면 타이머를 건드리지 않음) @param {number} ms */
    setIdleMs(ms) {
      const next = typeof ms === 'number' && ms > 0 ? ms : Infinity
      if (next === currentIdleMs) return
      currentIdleMs = next
      touchIdle()
    },
    /** 현재 활성화된 엔진 종류 ('native' | 'legacy' | 'none') */
    engine() { return activeBackend },
    /** 상태 조회: 불러온 모델 경로·마지막 실패 (유휴 종료 상태일 때만 idleUnloaded 표시, 네이티브 실행 시 engine: 'native') */
    status() {
      /** @type {{ loaded: string | null, problem: string | null, idleUnloaded?: boolean, engine?: 'native' }} */
      const base = idleUnloaded ? { loaded: loadedPath, problem, idleUnloaded: true } : { loaded: loadedPath, problem }
      return activeBackend === 'native' ? { ...base, engine: 'native' } : base
    },
    /** 정리: 프로세스를 끝내 메모리를 돌려줌 (다시 부르면 새로 띄움) */
    async dispose() {
      generation++
      warmGen++
      clearIdleTimer()
      idleUnloaded = false
      await withLifecycleLock(() => terminateChild('혼잣말 엔진을 껐습니다'))
    },
  }
}

// ---------- 프로세스 쪽 ----------
if (process.env.DSC_MUTTER_WORKER === '1' && typeof process.send === 'function') {
  let entry = ''
  const translator = createMutterTranslator({ loadEngine: () => import(entry) })
  /** @type {Map<number, AbortController>} */
  const running = new Map()
  /** @param {object} message */
  const reply = (message) => { try { process.send?.(message) } catch {} }
  process.on('message', async (/** @type {any} */ message) => {
    if (!message || typeof message !== 'object') return
    if (message.entry) entry = message.entry
    if (message.type === 'abort') { running.get(message.target)?.abort(); return }
    if (message.type === 'load') {
      await translator.warm(message.modelPath)
      reply({ id: message.id, problem: translator.status().problem })
      return
    }
    if (message.type === 'translate') {
      const controller = new AbortController()
      running.set(message.id, controller)
      try { reply({ id: message.id, text: await translator.translate(message.modelPath, message.text, controller.signal) }) }
      catch (error) { reply({ id: message.id, error: String(/** @type {any} */ (error)?.message ?? error), code: /** @type {any} */ (error)?.code }) }
      finally { running.delete(message.id) }
    }
  })
  // 호스트가 사라지면(IPC 끊김) 함께 끝남
  process.on('disconnect', () => process.exit(0))
}
