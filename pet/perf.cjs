// 바깥 펫 창의 성능·절약 설정 정리 (pet/main.cjs가 씀, Electron 없이 시험할 수 있게 따로 둠)
// 호스트가 { type: 'perf', textureQuality, renderScale, fpsMode }를 보내면:
//  - 시작 설정(pageConfig / dsc-config)에 실어 펫 페이지가 처음 뜰 때부터 같은 품질로 로드한다.
//  - 텍스처 품질이 바뀌면(rig 재생성 필요) avatar와 마찬가지로 숨어 있을 때 페이지를 다시 불러온다.
//  - FPS·렌더 스케일은 rig 재생성 없이 실시간으로 페이지에 전달해 바로 반영한다.

/**
 * 호스트 perf 메시지 정리
 * @param {unknown} message
 * @returns {{ textureQuality: 'original' | 'balanced' | 'eco', renderScale: 'sharp' | 'balanced' | 'eco', fpsMode: 'unlimited' | 'adaptive' | 'eco30' }}
 */
function normalizePerf(message) {
  const raw = message && typeof message === 'object' ? /** @type {{ textureQuality?: unknown, renderScale?: unknown, fpsMode?: unknown }} */ (message) : {}
  const textureQuality = raw.textureQuality === 'balanced' || raw.textureQuality === 'eco' ? raw.textureQuality : 'original'
  const renderScale = raw.renderScale === 'balanced' || raw.renderScale === 'eco' ? raw.renderScale : 'sharp'
  const fpsMode = raw.fpsMode === 'adaptive' || raw.fpsMode === 'eco30' ? raw.fpsMode : 'unlimited'
  return { textureQuality, renderScale, fpsMode }
}

/** 페이지를 다시 불러와야 하는 차이만 담은 비교 키 (텍스처 품질만 rig 재생성 필요) */
const perfBootKey = (perf) => String(perf?.textureQuality || 'original')

/** 펫 페이지 시작 설정 (character/types.ts CharacterPrefs.perf) */
const perfBoot = (perf) => ({
  textureQuality: perf.textureQuality,
  renderScale: perf.renderScale,
  fpsMode: perf.fpsMode,
})

module.exports = { normalizePerf, perfBootKey, perfBoot }
