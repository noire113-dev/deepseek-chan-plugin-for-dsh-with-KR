// 렌더 루프 적응형 FPS 페이싱. place()와 rig.tick()이 항상 같은 프레임에서 실행되도록
// 프레임 시작 시점에 이번 rAF를 건너뛸지 판정하고, PIXI.Ticker.system.maxFPS와 함께 맞춰 준다.
import { FPS_MODES } from "../shared/settings.js";

export type FpsMode = "unlimited" | "adaptive" | "eco30";

const MODE_MAP = new Map<string, { idleFps: number; activeFps: number }>(
  FPS_MODES.map((item) => [item.key, { idleFps: item.idleFps, activeFps: item.activeFps }]),
);

/** 알 수 없는 값은 기본값('unlimited')으로 정리 */
export function normalizeFpsMode(value: unknown): FpsMode {
  return value === "adaptive" || value === "eco30" ? value : "unlimited";
}

/**
 * 지금 모드와 활성 여부에 따른 목표 FPS (0 = 제한 없음)
 * @param mode FPS 제한 모드
 * @param active 드래그·터치·말하기·산책·표정 전환 등 활성 상태 여부
 */
export function targetFpsFor(mode: unknown, active: boolean): number {
  const entry = MODE_MAP.get(normalizeFpsMode(mode));
  if (!entry) return 0;
  return active ? entry.activeFps : entry.idleFps;
}

/**
 * 프레임 페이서 생성.
 * 144Hz/165Hz처럼 목표 FPS의 정수 배수가 아닌 주사율에서도 평균 FPS가 목표에 맞도록
 * 누적 위상 방식 + 반 프레임 허용 오차(기본 2.5ms)를 사용한다.
 */
export function createFramePacer(toleranceMs = 2.5) {
  let nextAllowed = -Infinity;
  let lastFps = 0;

  return {
    /**
     * 이번 rAF 시각(ms)에 place()+tick()을 실행할지 판정
     * @param timeMs rAF 타임스탬프(ms)
     * @param mode FPS 제한 모드
     * @param active 활성 상태 여부
     */
    shouldRender(timeMs: number, mode: unknown, active: boolean): boolean {
      const fps = targetFpsFor(mode, active);
      if (fps <= 0) {
        lastFps = 0;
        nextAllowed = -Infinity;
        return true;
      }
      const interval = 1000 / fps;
      // 모드가 바뀌거나(예: 30→60) 처음 시작하거나 시간이 역행하면 즉시 렌더
      if (fps !== lastFps || !Number.isFinite(nextAllowed) || timeMs < nextAllowed - interval * 4) {
        lastFps = fps;
        nextAllowed = timeMs + interval;
        return true;
      }
      if (timeMs + toleranceMs < nextAllowed) return false;
      // 긴 정지(탭 비활성 등) 뒤에는 현재 시각 기준으로 다시 맞춰 연쇄 방출을 막음
      nextAllowed = timeMs - nextAllowed > interval ? timeMs + interval : nextAllowed + interval;
      return true;
    },
    /** 대기 해제·그리기 재개 시 첫 프레임을 즉시 그리도록 상태 초기화 */
    reset() {
      nextAllowed = -Infinity;
      lastFps = 0;
    },
  };
}
