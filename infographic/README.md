# DeepSeek쟝 Plugin for DSH with KR — v1.0.0 인포그래픽 제작 소스

실제 화면을 녹화하지 않고 Live2D 모델과 실제 DSH·플러그인 UI를 가상 시계(`window.__frame(t)`)로 프레임 단위 오프라인 렌더링합니다.

## 파일 구성
- `index.html` : 46초 5막 풀 소개 영상 (`DeepSeekHarness_인포그래픽.mp4`, 1920×1080, 30fps)
- `preview-gif.html` : 16초 4장면 README 하이라이트 GIF (`preview.gif`, 800×450, 15fps)
- `poster.html` : 1920×1080 대표 포스터 (`poster.jpg`)
- `stage-pro.js` : 전신·상반신·꼬마 체형 바닥 정렬(`chibiDrop`)·소품(`key11`) 실시간 전환을 지원하는 결정론적 Live2D 무대
- `render.mjs` : Headless Chrome/Edge CDP + `ffmpeg` + `gifsicle` 통합 오프라인 렌더러

## 렌더링 방법
`assets/` 폴더는 저장소 루트의 `../assets/`를 자동으로 폴백 참조합니다(또는 이 폴더에 복사).

```powershell
# 빠른 키프레임 + 포스터 검수 (~12초)
node render.mjs --keyframes-only

# 전체 산출물 생성 (poster.jpg + DeepSeekHarness_인포그래픽.mp4 + preview.gif)
node render.mjs --all
```

필요 도구: Node.js 22+, Chrome 또는 Edge, `ffmpeg`, Python `Pillow`(포스터 JPEG), 선택적으로 `gifsicle`(GIF `<= 6 MB` 최적화).
