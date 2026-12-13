# 딥시크짱과 Codex 같이 쓰기 🐳

딥시크짱이 바탕화면 위에서 Codex 작업에 맞춰 표정과 말풍선을 바꿔요. DeepSeek Harness를 실행할 필요가 없고, 추가 API 키나 구독도 필요 없어요.

## 시작하기

이 저장소 상단의 **Code → Download ZIP**을 누르고 압축을 모두 풀어 주세요. 터미널을 쓴다면 저장소를 복제해도 됩니다.

| 환경 | 압축을 푼 폴더에서 두 번 클릭 | 다시 실행하기 |
| --- | --- | --- |
| Windows 10·11 x64 / ARM64 | [Codex_Windows.cmd](../Codex_Windows.cmd) | 같은 파일을 열어요. 압축을 푼 폴더를 보관하세요. |
| macOS Apple Silicon / Intel | [Codex_실행.command](../Codex_실행.command) | 사용자 응용 프로그램 폴더의 **딥시크짱**을 열어요. |

처음 한 번 [공식 Electron 45.7.0](https://github.com/electron/electron/releases/tag/v45.7.0)을 내려받고 SHA-256을 확인합니다. Windows에서는 기본 Windows PowerShell 5.1이나 PowerShell 7을 사용해요. Node.js나 npm은 따로 설치하지 않아도 됩니다. 관리자 권한과 로그인 시 자동 실행을 요구하지 않아요.

화면 오른쪽 아래에 캐릭터가 뜨면 평소처럼 Codex에서 작업을 시작해 보세요. 작업이 끝나면 완료 또는 오류 반응을 보여 줘요. 작업을 중단하면 대기로 돌아가요. [ChatGPT 웹에서도 반응하게 하려면 Chrome 연결을 추가하세요.](chrome/README.md)

> macOS Apple Silicon에서 실제 펫 창을 확인했어요. Windows용 실행기와 Chrome 연결은 실험 단계입니다. Windows 및 Intel Mac 실기, 여러 모니터의 배율 전환은 아직 검증하지 못했어요. 이 저장소의 실행기는 별도 코드 서명이나 공증을 받지 않았어요.

## 조작하기

메뉴는 Windows 알림 영역의 딥시크짱 아이콘을 우클릭하거나 macOS 메뉴 막대의 🐳를 눌러 열 수 있어요.

| 하고 싶은 일 | 조작 |
| --- | --- |
| 이동 | 어깨를 1초 누른 뒤 움직이거나 마우스 좌우 버튼을 함께 눌러 드래그 |
| 크기와 옷 바꾸기 | 캐릭터 우클릭 → **설정** |
| 조용히 작업 | 메뉴에서 **작업 말풍선** 끄기. 직접 만졌을 때의 반응은 유지돼요. |
| 위치 초기화 | 메뉴 → **화면 오른쪽 아래로 옮기기** |
| 숨기기와 다시 부르기 | 메뉴 → **잠시 숨기기** 또는 **다시 부르기**. Windows에서는 알림 영역 아이콘을 한 번 클릭해도 돼요. |
| 종료 | 메뉴 → **딥시크짱 종료** |

## 작동 방식과 개인정보

- 로컬 Codex의 `thread_history_1.sqlite`를 읽기 전용으로 열어요. 기본 위치는 사용자 홈의 `.codex` 폴더예요. `CODEX_HOME`이 설정돼 있으면 그 폴더를 사용해요.
- 약 1초 간격으로 최상위 작업의 상태, 시각, 최근 항목 종류를 확인해요. 항목을 연결할 때 내부 ID를 비교해요. 프롬프트, 답변, 추론, 명령 인수, 인증 정보는 조회하지 않아요. 펫을 숨기면 조회를 멈춥니다.
- 여러 대화에 걸쳐 최근 활동을 표시해요. 도구 기록이 늦게 남으면 표시가 늦을 수 있어요. 20분간 새 기록이 없는 작업은 새 활동이 생길 때까지 제외해요. Chrome 연결을 켰을 때는 웹의 답변 생성 상태를 우선해요.
- 말풍선에는 저장소에 들어 있는 한국어 대사를 사용해요. 펫 창의 HTTP·WebSocket 요청을 차단하고 Codex 설정과 프록시는 변경하지 않아요.
- 이 모드에는 DSH 전용 승인 대기, 추론 번역, 음성 합성, 앱 내부 테마가 포함되지 않아요.

## 반응이 없을 때

- **Codex 기록 대기 중**이 계속 보이면 같은 사용자 계정의 로컬 Codex에서 새 작업을 시작해 보세요. 기록 데이터베이스가 없거나 형식이 바뀌면 Codex 반응이 나오지 않을 수 있어요. 원본 데이터베이스를 수정할 필요는 없어요.
- **Windows에서 아이콘이 안 보여요.** 작업 표시줄의 숨겨진 아이콘을 펼치거나 실행기를 한 번 더 열어 보세요.
- **다운로드가 중단됐어요.** GitHub 연결과 디스크 여유 공간을 확인하세요. 캐시가 불완전하다는 메시지가 뜨면 펫을 종료한 뒤 안내된 버전 폴더만 다른 곳으로 옮기고 다시 실행하세요.
- **맥에서 실행 권한 오류가 나요.** 압축을 푼 폴더에서 터미널을 열고 `/bin/zsh ./Codex_실행.command`를 실행하세요. 조직 보안 정책으로 차단되면 관리자에게 문의하세요.

## 업데이트와 삭제

업데이트할 때는 펫을 종료하고 새 폴더에서 실행기를 다시 열어 주세요. Chrome 연결을 쓰면 등록 파일도 다시 실행하고 Chrome 확장을 새로고침하세요.

삭제하려면 펫을 종료한 뒤 [선택한 Chrome 연결을 해제](chrome/README.md)하고 아래에서 해당하는 항목만 지우세요. 크기와 옷 설정도 함께 삭제돼요.

| 환경 | 설정과 캐시 |
| --- | --- |
| Windows | `%APPDATA%\DeepSeekChan Codex` 및 `%LOCALAPPDATA%\DeepSeekChan Codex\Electron` |
| macOS | `~/Applications/딥시크짱.app`, `~/Library/Application Support/DeepSeekChan Codex`, `~/Library/Caches/DeepSeekChan Codex` |

## 테스트와 출처

- Node.js 24에서 `node --test codex/test/*.test.cjs`로 상태 선택, 트레이 분기, 실행기를 검사할 수 있어요.
- Windows에서 `.\Codex_Windows.cmd --test`, macOS에서 `./Codex_실행.command --test`를 실행하면 임시 프로필과 모의 작업 기록으로 실제 펫 창을 점검하고 종료합니다. [Chrome 테스트](chrome/README.md)도 별도로 있어요.

[noire113-dev의 원본 플러그인](https://github.com/noire113-dev/deepseek-chan-plugin-for-dsh-with-KR)과 Kamiya_Ryoko의 Live2D 모델을 그대로 사용해요. 코드에는 [MIT 라이선스](../LICENSE)가 적용되고 모델과 SDK에는 [원본 고지와 각 구성 요소의 약관](../NOTICE.md)이 적용됩니다. OpenAI와 DeepSeek의 공식 제품이 아닙니다.
