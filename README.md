# 짝랩 · 짝사랑연구소 (v3.1 커뮤니티 신뢰·안전 강화판)

## v3.1 주요 업데이트
1. **한국어 모더레이션 고도화 (`api/_utils.js`, `api/community.js`)**
   - 제로폭 문자·공백·특수문자·반복 문자·숫자 치환 정규화 후 욕설/우회 표기 탐지
   - `KAKAO_ID_RE` 오탐 수정 (`"카톡 아이디 알려줘"` 등 일반 질문 통과)
   - 2단계 처리: 경미한 욕설 소프트 마스킹(`***`) / 협박·스토킹·성희롱·신상털기 하드 차단(`400`)
   - 게시글(`author`/`title`/`body`), 댓글, 오픈 알림 메모 일괄 적용
2. **신고 사유 · 댓글 신고 · 운영 검토 큐 (`supabase/schema.sql`, `api/community.js`, `public/index.html`)**
   - `post_reports.reason` (`abuse`, `privacy`, `spam`, `stalking`, `other`), `posts.review_status` 추가
   - `comment_reports` 테이블 + `report_comment` 원자적 RPC + `moderation_queue_view` 운영 검토 뷰
   - 프론트 게시글·댓글 신고 버튼 + 사유 선택 모달 + 중복 신고 구분 안내
3. **안정성 & 모바일 UX (`public/index.html`)**
   - 글 작성/댓글/공감/신고 요청 중 `inFlight` 잠금 및 버튼 `disabled`
   - 라이브 공감 API 실패 시 가짜 로컬 토글 대신 에러 토스트로 서버 상태 유지
   - `openCommentPostIds` Set으로 댓글창 열림 상태 유지
   - `maxlength` 일치(제목 80자, 댓글 300자), `overflow-wrap: anywhere`, **"더 보기"** 페이지네이션, 수정·삭제 불가 안내 추가

## 배포 체크리스트
1. `jjaklab-v3.1-backend.zip` 압축 해제 후 `api/*`, `supabase/schema.sql`, `vercel.json`, `.env.example`, `.gitignore`, `README.md`를 `gyang111101-rgb/jjaklab` 저장소에 커밋
2. `jjaklab-index-v3.1.html`을 `index.html`로 이름 변경 후 `public/index.html` 교체
3. Supabase SQL Editor에서 `supabase/schema.sql` 재실행 (`review_status`, `reason`, `comment_reports`, RPC 함수, `moderation_queue_view` 반영)
4. Vercel **Redeploy** 실행
