# DeepSeek쟝 Plugin for DSH with KR

[DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness)에 한국어 UI, 라이트·다크 전용 테마, 그리고 살아 움직이는 Live2D 버튜버 **DeepSeek짱**을 더해 주는 플러그인이에요.

**Codex에서도 함께하기** · DSH 없이 바탕화면 펫만 사용하려면 [macOS와 Windows용 실행 안내](codex/README.md)를 확인해 주세요. [ChatGPT 웹 연동](codex/chrome/README.md)도 선택할 수 있어요.

![DeepSeek짱 v1.0.0 소개 미리보기](docs/preview.gif)

<details>
<summary><b>🎬 고화질 전체 소개 영상 보기 (46초 · 1080p)</b></summary>

https://github.com/user-attachments/assets/e06589f3-9eca-4f66-9f99-977029aaab22

<sub>이전 v0.10.x 소개 영상은 <a href="https://github.com/noire113-dev/deepseek-chan-plugin-for-dsh-with-KR/issues/39">#39 아카이브 이슈</a>에서 보실 수 있어요.</sub>

</details>

---

## ⚡ 30초 설치 & 업데이트

DSH Desktop 앱과 웹 UI에서 바로 쓸 수 있어요 (CLI/TUI·headless 제외). Node/npm을 따로 깔 필요도 없어요!

1. Harness의 **Plugins** → **+ Add plugin** 클릭
2. 아래 **npm 패키지 이름**(권장 · DSH `0.3+` 공식 자동 업데이트 지원)을 입력하고 설치·활성화:
   ```text
   deepseek-harness-kr
   ```
   <sub>*(GitHub 주소로 직접 설치하려면 `git+https://github.com/noire113-dev/deepseek-chan-plugin-for-dsh-with-KR.git` 입력)*</sub>
3. 한국어가 자동으로 안 바뀌면 **Settings → General → Language → 한국어** 선택!

- **업데이트**:
  - **npm 설치본(권장)**: DSH `0.3+`의 **플러그인 목록**에서 공식 업데이트 버튼 한 번으로 안전하게 업데이트돼요 (실패 시 자동 롤백 지원).
  - **기존 GitHub 설치본**: **플러그인 → 이 플러그인 → `deepseek-harness-kr` → 아래쪽 업데이트 → 계속** 클릭 후 DSH를 트레이에서 완전히 종료했다가 다시 켜 주세요.

> **💡 기존 GitHub 설치 사용자 · DSH `0.3.0-rc.2+`에서 `v1.0.2` 이하를 쓰는 경우**  
> DSH `0.3+` API 변경으로 구버전(`v1.0.2` 이하)에서는 설정 화면의 **업데이트 확인** 버튼이 동작하지 않아요([#45](https://github.com/noire113-dev/deepseek-chan-plugin-for-dsh-with-KR/issues/45)). DSH 플러그인 목록에서 기존 플러그인을 제거한 뒤 위 **`deepseek-harness-kr`**(npm)로 다시 설치(설정은 그대로 유지돼요!)하고 DSH를 완전히 재시작하시면, 앞으로 DSH 공식 업데이터로 끊김 없이 업데이트할 수 있어요. *(DSH `0.2.x`에서는 기존처럼 설정 화면에서 바로 업데이트돼요!)*

---

## ✨ 무엇이 달라지나요?

- **작업에 반응하는 Live2D 버튜버**: 시작 인사 → 생각 중(혼잣말) → 도구 실행 → 승인 대기(식은땀) → 완료(하트 눈) / 실패(눈물)까지 실시간 표정·립싱크·물리 흔들림으로 반응해요.
- **라이트·다크 전용 배경 & 파스텔 테마**: 밝은 모드와 다크 모드 각각에 맞춘 DeepSeek짱 일러스트 배경과 파스텔/나이트 컬러 테마를 적용해요.
- **한국어 UI & 로컬 혼잣말**: UI 73개 네임스페이스 한국어 번역은 물론, 영어 추론 혼잣말을 내 PC의 작은 로컬 LLM(Kanana 1.5 2.1B)으로 자연스러운 한국어 해요체로 바꿔 줘요.
- **바깥 전신 펫 창 (`Ctrl+Shift+P`)**: Harness 창 밖으로 꺼내면 다른 앱 위에 항상 떠 있는 투명 **전신** 캐릭터가 돼요! 우클릭 메뉴에서 크기·안경·의상·꼬마 체형까지 바로 바꿀 수 있어요.
- **v1.0.0 성능 절약 & Rust 네이티브 엔진**: 원클릭 **절약 권장값** 프리셋으로 RAM·VRAM·CPU를 확 줄일 수 있고, Windows에서는 경량 Rust 네이티브 엔진(`dsc-helper` · `dsc-pet-native`)이 기본으로 돌아가요.
- **말풍선 TTS & 3D 모델 (Beta)**: 원할 때 OpenAI 호환 TTS로 목소리를 켜거나, 직접 가진 FBX·VRM 3D 모델로 바꿔 띄울 수도 있어요.

---

## 🎮 딱 이것만 알면 끝! 기본 조작 & 단축키

| 하고 싶은 것 | 조작 방법 |
|---|---|
| **캐릭터 옮기기** | 마우스 **좌+우 버튼 동시 드래그** · **어깨 1초 꾹 누르기**(트랙패드) · 설정한 이동 키+드래그 |
| **쓰다듬기 · 크기 조절** | 머리/가슴/치마 클릭·드래그로 반응 · 몸 위에서 **마우스 휠**로 크기 조절 |
| **바깥 전신 펫 창** | **`Ctrl+Shift+P`** 또는 창 밖으로 15% 넘게 끌어내기 (우클릭으로 설정·복귀) |
| **캐릭터 켜기·끄기** | **`Ctrl+Shift+D`** (캔버스만 숨기기는 설정에서 `Ctrl+Shift+H` 활성화) |
| **의상·체형·성능 설정** | **플러그인 → `deepseek-harness-kr`** (바꾸는 즉시 저장·적용!) |

---

## 🚀 v1.0.0 성능 절약 & Rust 네이티브 엔진

설정의 **성능 및 절약** 구역에서 **절약 권장값 적용** 버튼 한 번이면 가볍게 쓸 수 있어요 (개별 설정 기본값은 기존 `0.10.2` 호환 유지!).

- **VRAM·RAM·CPU 절약**: Live2D 텍스처 런타임 2K/절반 축소(**VRAM 60~75% 절약**), 렌더 해상도 상한, **적응형 프레임 제한(대기 30fps · 동작 60fps)**, 펫 온디맨드·유휴 자동 종료, 혼잣말 LLM 유휴 자동 언로드(**유휴 시 ~2GB RAM 반환**).
- **Rust 네이티브 사이드카 (`자동` 기본값)**:
  - **Windows x64**: 로컬 혼잣말(`dsc-helper`, `llama-cpp-2`)과 바깥 펫 창(`dsc-pet-native`, Tauri v2)이 기본 `자동`으로 활성화돼요. 처음 쓸 때만 온디맨드로 SHA-256 검증 후 내려받고, 오류가 나면 기존 엔진(`node-llama-cpp` / Electron)으로 즉시 자동 폴백해요.
  - **macOS / Linux / win-arm64**: 기본 `자동`에서는 기존 엔진을 안전하게 유지해요 (ARM64 Windows에서 x64 DSH를 에뮬레이션으로 실행하는 경우도 포함).

| 실측 비교 *(Windows · 120Hz · 로컬 혼잣말 ON)* | `v0.10.2` 구버전 | `v1.0.0` 기본값 | `v1.0.0` 절약 권장값 | 절약 권장값 *(5분 유휴 후)* |
|---|---:|---:|---:|---:|
| **총 RAM** *(Working Set)* | 4,531 MB | 3,740 MB **(-17%)** | 3,493 MB **(-23%)** | **~1,388 MB (-69%)** |
| **GPU VRAM** *(Dedicated)* | 582 MB | 683 MB *(4K+WV2)* | **238 MB (-59%)** | **238 MB (-59%)** |
| **화면 활성 CPU** *(1코어 환산)* | 207% *(120fps)* | 120fps 유지 | **56% (-73%)** | **56% (-73%)** |

<sub>※ 동일 조건 격리 실측(RTX 5080 · 120Hz, WebView2 하위 프로세스 포함). 바깥 펫을 실제로 띄웠을 때도 절약 권장값(2K)은 펫 VRAM을 372 MB → **218 MB(-41%)**로 줄여 줘요. 특히 고주사율(120Hz+) 모니터라면 **절약 권장값 적용** 한 번으로 CPU와 VRAM 체감이 가장 커요!</sub>

> **🍎 macOS 사용자분들의 실기 테스트를 기다려요!**  
> GitHub Actions에서 macOS Universal(`arm64` + `x86_64`) 바이너리 빌드·`codesign`·Rosetta 스모크 테스트까지 통과했지만, 실기 Mac에서 투명 창·클릭스루·혼합 DPI를 직접 확인하지 못해 **기본값은 기존 엔진으로 안전하게 유지**했어요.  
> 실기 Mac에서 체험해 보실 분은 설정 → **성능 및 절약**의 **`macOS 네이티브 테스트 켜기 (미검증 · 실험)`** 버튼을 눌러 보시고(언제든 버튼 하나로 복귀 · 오류 시 자동 폴백), 결과를 [GitHub Issues](https://github.com/noire113-dev/deepseek-chan-plugin-for-dsh-with-KR/issues)로 들려주세요!

---

## 📚 자세한 기능 · 설정 · 개발자 가이드

필요한 항목만 펼쳐서 보세요!

<details>
<summary><b>⚙️ 전체 설정 항목 한눈에 보기</b></summary>

**플러그인 → 이 플러그인 → `deepseek-harness-kr`**에서 항목별로 켜고 끌 수 있어요.

| 설정 | 설명 |
|---|---|
| 캐릭터와 말풍선 · 등장 연출 · 모바일 표시 | Live2D 캐릭터, 시작 인사 연출, 모바일 화면 표시 여부 (기본 켜짐) |
| 파스텔 테마 · 한국어 언어팩 · 앱 아이콘 | 라이트/다크 전용 배경·테마, 73개 한국어 번역, Windows 바로가기·macOS Finder 아이콘 (기본 켜짐) |
| 소품·옷 · 체형 | 뿔테/외눈 안경, 치마 길이, 상의, 신발, 꼬리·동물귀 숨기기 · 기본/체형 1/꼬마 체형 |
| 절전 | 입력이 없으면 화면 밖으로 쉬러 나가 렌더링 중단 (기본 켜짐, 0.5~60분) |
| 단축키 · 이동 키 · 어깨 꾹 누르기 | `Ctrl+Shift+D`(토글), `Ctrl+Shift+P`(펫 창), `Ctrl+Shift+H`(캔버스 숨김), 이동 키 녹음 |
| 성능 및 절약 | 원클릭 절약 프리셋/복원, 펫 미리 띄우기/유휴 종료, 텍스처 품질, 해상도 상한, FPS 제한, 혼잣말 유휴 언로드 |
| 네이티브 엔진 (`자동` / `켜기` / `끄기`) | `dsc-helper` · `dsc-pet-native` 선택 (Windows 기본 Rust, macOS 기본 기존 엔진 + 테스트 버튼) |
| 한국어 혼잣말 (로컬 LLM) | CPU 로컬 Kanana 1.5 2.1B로 영어 추론을 한국어 해요체로 변환 (기본 꺼짐) |
| 말풍선 음성 (TTS) | OpenAI 호환 `/audio/speech` 스트리밍 음성 + RMS 립싱크 (기본 꺼짐) |
| 3D 모델 (실험) · 대사 ex | 로컬 FBX/VRM 폴더 지정 · `assets/dsc-lines-ex.json` 커스텀 대사 (기본 꺼짐) |
| 인증 쿠키 3일만 유지 | DSH 인증 쿠키 누적으로 생기는 시작 오류 예방 (기본 켜짐) |

</details>

<details>
<summary><b>🐾 바깥 펫 창 · 🗣️ 한국어 혼잣말 · 🔊 TTS · 🧊 3D(Beta) · 💬 대사 ex · 🍪 쿠키 유지</b></summary>

### 바깥 펫 창
- Desktop 앱(Windows · macOS Apple Silicon)에서 동작해요. 웹 UI에서는 창 안 이동까지만 지원해요.
- 캐릭터 몸을 클릭하면 반응하고, 투명한 바깥 영역은 뒤 앱으로 클릭이 통과해요.
- 가끔 모니터 안에서 산책도 다녀오고, Harness 제자리 근처로 끌고 오면 다시 쏙 들어가요.
- 캐시 위치: Windows `%LOCALAPPDATA%\deepseek-harness-kr\{pet-runtime,native}`, macOS `~/Library/Application Support/deepseek-harness-kr/{pet-runtime,native}` (폴더를 지워도 다음 실행 시 자동 복구돼요).

### 한국어 혼잣말 (로컬 LLM)
- 처음 켜면 Kanana 1.5 2.1B Instruct Q4_K_M 모델(약 1.5GB, Apache-2.0)과 실행 엔진을 자동으로 받아요.
- DSH 밖 별도 저우선순위 CPU 프로세스로 돌아서 DSH를 느리게 하지 않아요 (켜 두는 동안 약 2GB RAM 사용, 유휴 자동 언로드 설정 시 자동 반환).
- 4초 안에 답이 없거나 준비 중이면 자연스럽게 영어 원문으로 표시돼요.

### 말풍선 음성 (TTS, 옵트인)
- 설정에서 켜고 OpenAI 호환 `/v1` 주소(OpenAI, Fish Audio, 로컬 서버 등)와 API 키(Harness 자격 증명 저장소에 안전 보관)를 넣으면 바로 말해요.
- 기본 꺼짐 상태에서는 외부 요청을 전혀 보내지 않아요. 자세한 라우트는 [`plugins/dsh-tts/README.md`](plugins/dsh-tts/README.md)를 참고하세요.

### 3D 모델 (Beta)
- 로컬 폴더에 `.vrm` 또는 `.fbx` 파일과 `avatar.json`을 넣고 설정의 **모델 폴더**에 경로를 지정하면 바깥 펫 창까지 3D로 바뀌어요.
- VRM은 `{ "model": "MyAvatar.vrm" }` 한 줄이면 바로 동작하고, FBX 뼈·모프·고유 행동(`behaviors`)·시선(`gaze`) 설정 예시는 [PR #27](https://github.com/noire113-dev/deepseek-chan-plugin-for-dsh-with-KR/pull/27)에서 볼 수 있어요.

### 대사 ex (실험적)
- 켜면 `assets/dsc-lines-ex.json`에 적은 상황 대사가 기본 대사를 덮어써요. 작성법은 [`docs/ex-lines-guide.md`](docs/ex-lines-guide.md)를 참고하세요 (업데이트 시 `assets/`가 교체되니 따로 백업해 두세요!).

### 인증 쿠키 3일만 유지
- DSH가 켤 때마다 쌓는 `dsh-auth-…` 쿠키 수명을 3일로 줄여 `"Web authentication failed"` 시작 오류를 막아 줘요. 이미 오류가 났다면 DSH 완전 종료 후 `%APPDATA%\@deepseek-ai\dsh-desktop\Network\Cookies`에서 `127.0.0.1`의 `dsh-auth-` 쿠키를 지워 주세요.

</details>

<details>
<summary><b>🛠️ 개발자 가이드 (폴더 구조 · 빌드 · 테스트 · 대사 수정 · 호환성)</b></summary>

- **지원 DSH 버전**: `0.2.1-rc.5` 이상 `0.4` 미만 (`0.2.2` Windows/macOS, `0.3.0-rc.2` Windows 검증 완료).

#### 폴더 구성
| 폴더 | 역할 |
|---|---|
| `plugin/` · `package.json` | Cordis 호스트, React 설정 화면(`plugin/client.ts`), 한국어 번역(`plugin/locales.ko.json`), 네이티브 런타임 관리 |
| `character/` · `shared/` | Live2D/3D 캐릭터 TypeScript 소스(`character/behaviors/`) 및 공통 설정 정의 |
| `assets/` · `lib/` | 빌드된 `dsc.js` · `vendor/rig-three.js` · `lib/client.js`, 대사 JSON, Live2D 모델, 라이트/다크 배경 |
| `pet/` · `native/` | 기존 Electron 펫(`pet/`) 및 Rust 사이드카(`native/dsc-helper`, `native/dsc-pet`) |
| `plugins/dsh-tts/` · `tools/` · `docs/` · `infographic/` | 내장 TTS, 검사/변환/매니페스트 도구, 가이드, 홍보 영상 제작 소스 |

#### 빌드 & 테스트
```powershell
npm ci
npm run locales     # 빠진 한국어 번역 확인
npm run build       # lib/client.js, assets/dsc.js, assets/vendor/rig-three.js, pet/settings.cjs 빌드
npm run typecheck   # TypeScript 검사
npm test            # 단위·통합 테스트
node tools/check-lines.mjs   # assets/dsc-lines.json 대사 규칙 검사 (대사만 고칠 땐 빌드 불필요)
```

- 배포 파일(`package.json`의 `files`)을 바꾸는 PR은 `package.json`의 `version`도 함께 올려야 해요(`.github/workflows/version-bump.yml`).
- 리팩터링 회귀 검증: `npm run trace:diff -- <기준 커밋 체크아웃> [--pet]`
- 예전 ASAR 패치·포터블 스크립트(`harness/`)는 지원 종료되어 삭제되었어요(git 기록에서 확인 가능).

</details>

---

## 📄 라이선스 & 만든 사람

- **라이선스**: 이 저장소의 코드는 MIT([`LICENSE`](LICENSE)), 포함된 서드파티 구성 요소·모델·라이선스 고지는 [`NOTICE.md`](NOTICE.md)를 참고해 주세요.

### 만든 사람
- [@noire113-dev](https://github.com/noire113-dev) — 기획, 테스트, 배경 그림
- [Gemini](https://deepmind.google/models/gemini/) (Google DeepMind, **Gemini 4 Neon · Antigravity**) — 성능·절약 설정 리팩토링, Rust 네이티브 사이드카(`dsc-helper` · `dsc-pet-native`), CI·릴리즈, 다크 모드 배경·홍보 영상 리뉴얼
- [Claude](https://claude.ai) (Anthropic, **Claude Opus 5.5 · Claude Code**) — 한국어화·인앱 캐릭터 코드, 패치·빌드 도구, PR 검증·릴리즈 검수
- [Codex](https://openai.com/codex) (OpenAI) — 이슈·PR 작업 계획, 코드 검수, 문서 정리
- [DeepSeek](https://www.deepseek.com) (DeepSeek V4.1 Flash 1017) — 버그 수정, PR 통합·기능 구현, 자동 테스트
- Gemma 4 26B A4B heretic — 대사 ex 작성
- Live2D 모델 원작: Kamiya_Ryoko (VGen @KAMIYA) — [`NOTICE.md`](NOTICE.md) 참고

### 🤝 기여해 주신 분들

- [@conankun](https://github.com/conankun) — 말풍선 TTS와 오디오 기반 입 모양 플러그인 `plugins/dsh-tts` ([#2](https://github.com/noire113-dev/deepseek-chan-plugin-for-dsh-with-KR/pull/2)), 말풍선 꼬리 가운데 정렬 ([#20](https://github.com/noire113-dev/deepseek-chan-plugin-for-dsh-with-KR/pull/20))
- [@shortstories](https://github.com/shortstories) — Harness 플러그인 메뉴 설치 방식, 개별 설정 ([#3](https://github.com/noire113-dev/deepseek-chan-plugin-for-dsh-with-KR/pull/3))
- [@TraceofLight](https://github.com/TraceofLight) — macOS 적용 스크립트 ([#4](https://github.com/noire113-dev/deepseek-chan-plugin-for-dsh-with-KR/pull/4)), 승인 카드 겹침 수정 ([#6](https://github.com/noire113-dev/deepseek-chan-plugin-for-dsh-with-KR/pull/6)), Live2D 렌더링 최적화 ([#7](https://github.com/noire113-dev/deepseek-chan-plugin-for-dsh-with-KR/pull/7)), 바깥 펫 창·자유 이동·TTS 내장 ([#12](https://github.com/noire113-dev/deepseek-chan-plugin-for-dsh-with-KR/pull/12)), 혼합 배율 모니터 수정 ([#24](https://github.com/noire113-dev/deepseek-chan-plugin-for-dsh-with-KR/pull/24)), TypeScript 모듈 개편·macOS 앱 아이콘 ([#26](https://github.com/noire113-dev/deepseek-chan-plugin-for-dsh-with-KR/pull/26)), 3D 렌더링(beta)·고유 행동 시스템 ([#27](https://github.com/noire113-dev/deepseek-chan-plugin-for-dsh-with-KR/pull/27))
- [@iwannagit](https://github.com/iwannagit) — 파스텔 테마 다크 모드 지원 ([#5](https://github.com/noire113-dev/deepseek-chan-plugin-for-dsh-with-KR/pull/5)), 절전모드·캐릭터 토글 단축키 ([#11](https://github.com/noire113-dev/deepseek-chan-plugin-for-dsh-with-KR/pull/11))
- [@0x2b-or-0xd4](https://github.com/0x2b-or-0xd4) — 단축키 키 녹음 ([#14](https://github.com/noire113-dev/deepseek-chan-plugin-for-dsh-with-KR/pull/14)), 바깥 펫 창 우클릭 메뉴·설정 패널 ([#16](https://github.com/noire113-dev/deepseek-chan-plugin-for-dsh-with-KR/pull/16)), 이동 키·펫 창·캔버스 단축키 ([#21](https://github.com/noire113-dev/deepseek-chan-plugin-for-dsh-with-KR/pull/21))
- [@ByungHyun21](https://github.com/ByungHyun21) — ETag·304 캐시·질문 카드 감지 개선 ([#17](https://github.com/noire113-dev/deepseek-chan-plugin-for-dsh-with-KR/pull/17)), 모바일 입력창 회피 ([#19](https://github.com/noire113-dev/deepseek-chan-plugin-for-dsh-with-KR/pull/19)), 모바일 패널 배경 수정 ([#23](https://github.com/noire113-dev/deepseek-chan-plugin-for-dsh-with-KR/pull/23)), 동물귀 숨기기 제안 ([#22](https://github.com/noire113-dev/deepseek-chan-plugin-for-dsh-with-KR/issues/22))
- [@mayoxz](https://github.com/mayoxz) — 설치본 아이콘 모듈 누락 제보 및 원인 분석 ([#18](https://github.com/noire113-dev/deepseek-chan-plugin-for-dsh-with-KR/issues/18))
- [@novatuna05](https://github.com/novatuna05) — macOS·Windows용 Codex 독립 바탕화면 펫 모드 및 선택형 ChatGPT 웹 Chrome 연동 ([#43](https://github.com/noire113-dev/deepseek-chan-plugin-for-dsh-with-KR/pull/43))

기능과 개선 사항을 보내 주신 모든 분께 감사드려요!
