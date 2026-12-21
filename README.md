# 짝랩 · 짝사랑연구소 — 카톡 캡처 분석기 (Vercel + Gemini API)

별도 npm 패키지 설치 없이 표준 `fetch`만 사용해 **Vercel Serverless Function + Gemini API**로 배포할 수 있는 최소 프로덕션 패키지입니다.

## 폴더 구조

```text
jjaklab-chat-analyzer/
├── api/
│   └── analyze-chat.js      # POST /api/analyze-chat (Gemini 2.5 Flash REST)
├── public/
│   └── analyze-client.js    # <canvas> 압축 + fetch + 짝랩 UI 매핑 헬퍼
├── .env.example             # 환경변수 예시
├── vercel.json              # 함수 타임아웃(30s) / 메모리(512MB) 설정
└── README.md
```

## 3단계 빠른 실행 및 배포 가이드

1. **환경변수 준비**
   - `.env.example`을 복사해 `.env.local`을 만들고 `GEMINI_API_KEY`를 채웁니다.
   - 필요하면 `GEMINI_MODEL`(기본값 `gemini-2.5-flash`)과 `ALLOWED_ORIGIN`을 지정합니다.

2. **로컬 실행 및 테스트**
   ```bash
   npx vercel dev
   ```
   - `public/analyze-client.js`를 기존 `jjaklab_prototype.html`의 `<script>` 앞에 불러오거나 코드를 합쳐 `analyzeScreenshot(file, contextNote)`를 호출합니다.
   - API 키 없이 화면 흐름만 확인할 때는 `JJAKLAB_ANALYZE_CONFIG.USE_DEMO_MODE = true`로 바꾸세요.

3. **Vercel 배포**
   - GitHub 저장소에 이 폴더 내용을 그대로 푸시한 뒤 Vercel에서 Import합니다.
   - Vercel Project Settings → Environment Variables에 `GEMINI_API_KEY`(필수), `GEMINI_MODEL`, `ALLOWED_ORIGIN`을 추가하고 Deploy합니다.

## 기존 `jjaklab_prototype.html` 연동 예시

```js
// run-analyze-btn 클릭 핸들러 내부에서 업로드 파일이 있을 때:
const rawFile = document.getElementById('chat-image-input').files[0];
if (rawFile) {
  const result = await analyzeScreenshot(rawFile, '');
  const mapped = mapResultToJjakLabUI(result);
  renderAnalysisResult(mapped, true);
}
```
