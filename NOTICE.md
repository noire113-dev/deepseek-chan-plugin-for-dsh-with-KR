# NOTICE

## DeepSeek Harness
`plugin/locales.ko.json`의 UI 번역은 DeepSeek Harness의 영어 문구를 옮긴 것입니다.
Copyright (c) 2026 DeepSeek — MIT License. 원문의 사용 조건은 각 패키지의 LICENSE 파일을 따릅니다.

## Live2D Cubism Core
`assets/vendor/live2dcubismcore.min.js`
Copyright (c) Live2D Inc. — Live2D Proprietary Software License
https://www.live2d.com/eula/live2d-proprietary-software-license-agreement_en.html

## pixi.js · pixi-live2d-display
MIT License.

## 3D 렌더러 (실험)
`assets/vendor/rig-three.js` — three.js(FBXLoader 포함)를 함께 묶은 파일입니다. Copyright (c) 2010-2026 three.js authors — MIT License.
`character/toon-material.ts`의 빛·그림자·림·외곽선 수식은 MToon(three-vrm)을 옮긴 것입니다. Copyright (c) 2019-2026 pixiv Inc. — MIT License.
같은 파일에 VRM 모델 불러오기용 three-vrm(@pixiv/three-vrm, 사람형 뼈·표정·흔들림 뼈·노드 제약·MToon 값 읽기)을 함께 묶었습니다. Copyright (c) 2019-2026 pixiv Inc. — MIT License.
`character/taa.ts`(실험 TAA)의 AABB 클리핑은 Playdead INSIDE TAA(Copyright (c) 2015 Playdead — MIT License), 히스토리 Catmull-Rom 5탭 샘플링은 MJP(Matt Pettineo)의 공개 코드(MIT License)를 참고해 다시 쓴 것입니다.

## 한국어 혼잣말 (기능을 켤 때 내려받는 구성 요소)
저장소에는 들어 있지 않고, 사용자가 기능을 켜면 사용자 폴더로 받습니다.
- node-llama-cpp와 의존 패키지(`plugin/mutter-runtime.json` 목록) — Copyright (c) Gilad S. — MIT License. 함께 받는 llama.cpp 실행 파일은 Copyright (c) Georgi Gerganov — MIT License.
- Kanana 1.5 2.1B Instruct (kakaocorp/kanana-1.5-2.1b-instruct-2505)의 Q4_K_M GGUF 변환본 — Copyright (c) Kakao Corp. — Apache License 2.0.

## 선택형 Rust 네이티브 사이드카 (옵트인, 기능 활성화 시 온디맨드 내려받기)
소스 코드는 `native/dsc-helper/`와 `native/dsc-pet/`에 있으며, 미리 빌드된 바이너리는 사용자가 옵트인(`nativeMutter` · `nativePet`)을 켜고 기능을 처음 사용할 때 `plugin/native-runtime.json`에 고정된 불변 릴리즈에서 SHA-256 검증 후 내려받습니다.
- llama.cpp — Copyright (c) The ggml authors / Georgi Gerganov — MIT License.
- llama-cpp-2 (`native/dsc-helper`) — Copyright (c) llama-cpp-rs contributors — MIT License / Apache License 2.0.
- Tauri v2 · tao · wry (`native/dsc-pet`) — Copyright (c) Tauri Programme within The Commons Conservancy — MIT License / Apache License 2.0.
- tokio — Copyright (c) Tokio Contributors — MIT License.
- windows-rs (`windows`, `windows-core`) — Copyright (c) Microsoft Corporation — MIT License / Apache License 2.0.
- webview2-com (`wravery/webview2-rs`) — MIT License.
- objc2 (`objc2`, `objc2-app-kit`, `objc2-foundation`) — Copyright (c) Mads Marquart & objc2 contributors — MIT License.

## Live2D 모델 (DeepSeek짱)
`assets/model/` — 오픈소스로 공개된 모델입니다.

## 배경 그림
`assets/wallpaper.png` — 저장소 작성자가 AI로 생성한 그림입니다.

## 독립 플러그인 패키지
플러그인과 펫 창은 공통 `assets/`의 캐릭터 코드, 모델, 테마와 배경을 사용합니다.
경로가 바뀌어도 모델, Live2D Cubism Core, PixiJS 등 기존 구성 요소의 라이선스는 그대로 적용됩니다.
