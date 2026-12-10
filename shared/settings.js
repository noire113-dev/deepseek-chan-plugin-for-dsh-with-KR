// @ts-check
// 캐릭터 외형·성능 설정 항목의 단일 정의. 아래가 모두 여기서 만들어진다:
//   plugin/host.js        설정 스키마 (저장 키·기본값)
//   plugin/client.js      설정 화면 (한국어·영어 이름), 펫 메뉴 값 검증
//   character/index.js    모델 파라미터·켰을 때 대사, 체형 값, 펫 창 설정 패널, 성능 옵션
//   pet/main.cjs          펫 창 우클릭 메뉴·성능 부트 설정 (빌드가 pet/settings.cjs로 복사)
// 항목을 더하거나 바꿀 때는 이 파일만 고친다. (Node가 빌드 없이 바로 읽으므로 순수 데이터만 둔다)

// key: 설정 저장 키. param/on: 켰을 때 모델 파라미터 값. line: 켤 때 말하는 대사 묶음.
// param·체형 value는 이 Live2D 모델 전용 값 (다른 모델로 바꿀 때 character/model-profile.ts와 함께 고침).
// 호스트(plugin/host.js)가 빌드 없이 Node로 바로 읽는 파일이라 TypeScript인 model-profile.ts를 가져오지 않고 ID를 직접 둠.
export const OUTFIT_ITEMS = [
  { key: 'glasses', ko: '뿔테 안경', en: 'Glasses', param: 'key11', on: 1, line: 'outfit_glasses' },
  { key: 'monocle', ko: '외눈 안경', en: 'Monocle', param: 'key12', on: 1, line: 'outfit_glasses' },
  { key: 'skirt', ko: '치마 길이 바꾸기', en: 'Change skirt length', param: 'Clothes1', on: -1, line: 'outfit_skirt_long' },
  { key: 'chestClothes', ko: '상의 바꾸기', en: 'Change top', param: 'Clothes3', on: 1, line: 'outfit_chest_cover' },
  { key: 'shoesOff', ko: '신발 벗기', en: 'Take off shoes', param: 'Clothes4', on: 1, line: 'outfit_shoes' },
  { key: 'tailHide', ko: '꼬리 숨기기', en: 'Hide tail', param: 'Clothes5', on: -1, line: 'outfit_tail' },
  // 동물귀는 파라미터가 아니라 모델 파트(Part159)의 불투명도로 부드럽게 감춘다 (character/index.js의 earHide)
  { key: 'earHide', ko: '동물귀 숨기기', en: 'Hide animal ears' },
]

// 체형 = 모델 파라미터 Clothes2 값 (기본 0, 체형 1 0.4, 체형 2 꼬마 1)
export const BODY_TYPES = [
  { key: 'default', ko: '기본 체형', en: 'Default', value: 0 },
  { key: 'type1', ko: '체형 1', en: 'Body type 1', value: 0.4 },
  { key: 'type2', ko: '체형 2 (꼬마)', en: 'Body type 2 (chibi)', value: 1 },
]

// Live2D 텍스처 런타임 다운스케일 품질 (original = 0.10.x 원본 4K 그대로)
export const TEXTURE_QUALITIES = [
  { key: 'original', ko: '원본 (4K · 기본)', en: 'Original (4K · default)', maxSize: 0, scale: 1 },
  { key: 'balanced', ko: '균형 (최대 2K · VRAM 약 60% 절약)', en: 'Balanced (max 2K · ~60% less VRAM)', maxSize: 2048, scale: 1 },
  { key: 'eco', ko: '절약 (절반 크기 · VRAM 약 75% 절약)', en: 'Eco (half size · ~75% less VRAM)', maxSize: 2048, scale: 0.5 },
]

// 캔버스 렌더 해상도 정책 (maxPixels = 0이면 기존 DPR×1.5×k 그대로, 양수면 캔버스 한 변 최대 물리 픽셀 상한)
export const RENDER_SCALES = [
  { key: 'sharp', ko: '선명 (기본 · 1.5×)', en: 'Sharp (default · 1.5x)', mult: 1.5, maxPixels: 0 },
  { key: 'balanced', ko: '균형 (최대 1024px)', en: 'Balanced (max 1024px)', mult: 1.15, maxPixels: 1024 },
  { key: 'eco', ko: '절약 (최대 720px)', en: 'Eco (max 720px)', mult: 1.0, maxPixels: 720 },
]

// 렌더 루프 FPS 제한 정책 (idleFps / activeFps = 0이면 모니터 주사율 그대로)
export const FPS_MODES = [
  { key: 'unlimited', ko: '제한 없음 (기본 · 모니터 주사율)', en: 'Unlimited (default · monitor refresh)', idleFps: 0, activeFps: 0 },
  { key: 'adaptive', ko: '적응형 (대기 30fps · 동작 60fps)', en: 'Adaptive (30 fps idle · 60 fps active)', idleFps: 30, activeFps: 60 },
  { key: 'eco30', ko: '절약 (30fps 고정)', en: 'Eco (30 fps cap)', idleFps: 30, activeFps: 30 },
]

// 성능·절약 설정 기본값 (0.10.2 호환 기본값 유지)
export const PERF_DEFAULTS = {
  perfPetPrewarm: true,
  perfPetIdleExitMinutes: 0,
  perfTextureQuality: 'original',
  perfRenderScale: 'sharp',
  perfFpsMode: 'unlimited',
  perfMutterIdleMinutes: 0,
}

// 원클릭 "절약 권장값 적용" 프리셋
export const PERF_ECO_PRESET = {
  perfPetPrewarm: false,
  perfPetIdleExitMinutes: 3,
  perfTextureQuality: 'balanced',
  perfRenderScale: 'balanced',
  perfFpsMode: 'adaptive',
  perfMutterIdleMinutes: 5,
}

// 네이티브 사이드카 엔진 선택 모드 (Option 1: 기본 auto = Windows x64 Rust 네이티브·macOS 기존 엔진, on = Rust 네이티브 + 자동 폴백, off = 기존 엔진 고정)
export const NATIVE_MODES = [
  { key: 'auto', ko: '자동 (기본 · Windows Rust 네이티브, macOS 기존 엔진)', en: 'Auto (default · Rust native on Windows, legacy on macOS)' },
  { key: 'on', ko: '켜기 (Rust 네이티브 · 실패 시 자동 폴백)', en: 'On (Rust native · auto-fallback on failure)' },
  { key: 'off', ko: '끄기 (기존 엔진 고정)', en: 'Off (legacy engine only)' },
]

// 네이티브 사이드카 기본값 (Windows x64는 auto로 Rust 네이티브 기본 활성, macOS는 nativeMacosTest=false로 기존 엔진 기본 유지)
export const NATIVE_DEFAULTS = {
  nativeMutter: 'auto',
  nativePet: 'auto',
  nativeMacosTest: false,
}
