# ChatGPT 웹에서도 딥시크짱과 함께하기

Google Chrome에서 [ChatGPT](https://chatgpt.com/)로 대화하면 바탕화면의 딥시크짱이 답변을 기다리거나 완료를 반겨요. 먼저 [Codex용 딥시크짱](../README.md)을 실행하세요. Codex만 쓰는 분은 웹 연동을 건너뛰셔도 돼요.

## 1. 현재 사용자에게 연결 프로그램 등록하기

| 운영체제 | 준비 | 등록 | 해제 |
| --- | --- | --- | --- |
| Windows 10·11 | `py -3` 또는 `python`으로 실행 가능한 [Python 3.9 이상](https://www.python.org/downloads/windows/) | [install.cmd](./install.cmd) | [remove.cmd](./remove.cmd) |
| macOS | `/usr/bin/python3`로 실행 가능한 Python 3.9 이상 | [웹_연동_등록.command](./웹_연동_등록.command) | [웹_연동_해제.command](./웹_연동_해제.command) |

압축을 푼 뒤 사용 중인 운영체제의 **등록** 파일을 두 번 클릭하세요. 관리자 권한과 별도 Python 패키지는 필요 없어요. Windows에서는 현재 사용자 레지스트리의 `HKCU\Software\Google\Chrome\NativeMessagingHosts\kr.deepseekchan.codex`에 연결 경로를 등록해요.

## 2. Chrome에 확장 프로그램 추가하기

1. Chrome 주소창에 `chrome://extensions`를 입력하고 **개발자 모드**를 켜세요.
2. **압축해제된 확장 프로그램을 로드합니다**를 누르고 이 문서 옆의 [extension 폴더](./extension/)를 선택하세요. Chrome이 이 폴더를 계속 사용하므로 옮기거나 삭제하지 마세요.
3. 열려 있던 ChatGPT 탭을 새로고침하세요. Chrome의 퍼즐 조각 아이콘을 누르고 **딥시크짱 · ChatGPT 웹 연동**을 클릭하세요. 답변을 생성 중인 탭이 없으면 질문을 보내지 않아도 딥시크짱이 인사해요.

## 반응이 없을 때

- **확장 아이콘에 !가 보여요.** 아이콘에 마우스를 올려 진단 문구를 확인하세요. Python이 실행되는지 확인하고 등록 파일을 다시 실행한 뒤 아이콘을 클릭하세요.
- **상태 파일 기록에 성공했지만 펫이 보이지 않아요.** 같은 사용자 계정에서 딥시크짱을 실행했는지 확인하고 펫 메뉴에서 **다시 부르기**를 선택하세요.
- **인사는 하는데 답변에 반응하지 않아요.** Chrome에서 확장 프로그램의 `chatgpt.com` 접근을 허용하고 ChatGPT 탭을 새로고침하세요. 답변 버튼이나 상태 표시가 바뀌면 일부 반응이 누락될 수 있어요.
- **기존 파일과 충돌해요.** 등록 위치에 다른 연결이나 파일이 있으면 덮어쓰지 않고 멈춰요. Windows에서 네트워크 경로 또는 정션으로 연결된 사용자 데이터 경로도 지원하지 않아요.

## 개인정보와 삭제

Chrome은 답변 시작·진행·완료·오류·중단을 화면의 버튼과 상태 표시로 감지해요. 여러 탭 중 하나가 계속 답변을 생성하고 있다면 그 탭의 진행 상태를 우선해요.

확장 프로그램은 Chrome Native Messaging으로 상태 한 단어만 전달해요. 질문과 답변 내용, 주소, 탭 ID를 파일에 남기지 않으며 별도 서버를 사용하지 않아요. 아래 파일에는 최근 상태와 갱신 시각만 기록하고 답변이 진행되는 동안 약 4초마다 갱신해요.

- Windows · `%APPDATA%\DeepSeekChan Codex\web-state.json`
- macOS · `~/Library/Application Support/DeepSeekChan Codex/web-state.json`

업데이트할 때는 등록 파일을 다시 실행하고 Chrome에서 확장 프로그램을 새로고침하세요. 폴더를 옮겼다면 새 경로에서 다시 불러오세요.

삭제하려면 `chrome://extensions`에서 확장 프로그램을 삭제한 뒤 위 표의 **해제** 파일을 두 번 클릭하세요. Codex용 캐릭터와 의상 설정은 유지돼요.

## 개발용 확인

이 폴더에서 아래 테스트를 실행할 수 있어요. Windows 연결은 macOS에서 모의 레지스트리로 확인했어요. 실제 Windows에서의 Chrome 연결은 아직 확인하지 못했어요.

| 명령 | 확인 범위 |
| --- | --- |
| `python tests/windows.py` | 모의 사용자 레지스트리, 한글 폴더, 등록 충돌, 안전하지 않은 경로, 제거 |
| `/usr/bin/python3 tests/native.py` | macOS 임시 홈에서 등록·해제, 메시지 형식, 파일 권한 |
| `node tests/relay.cjs` | 여러 탭, 상태 갱신, 확장 아이콘을 통한 연결 확인 |
| `node tests/ui.cjs` | Playwright와 Google Chrome을 이용한 모의 ChatGPT 화면 |
