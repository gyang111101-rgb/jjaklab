/**
 * 짝랩 · 짝사랑연구소 — 프론트엔드 연동 헬퍼
 * 기존 jjaklab_prototype.html의 카톡 분석기 UI(gauges-me, gauges-other, res-green, res-caution, res-replies)와 바로 연결됩니다.
 */

const JJAKLAB_ANALYZE_CONFIG = {
  // 배포 도메인에 맞춰 변경 (같은 Vercel 프로젝트에 올릴 경우 상대 경로 유지)
  API_URL: '/api/analyze-chat',
  // API 키 없이 로컬 UI만 테스트할 때 true로 전환
  USE_DEMO_MODE: false,
  MAX_WIDTH: 1280,
  JPEG_QUALITY: 0.85
};

/**
 * 업로드된 이미지 파일을 숨겨진 <canvas>에서 리사이즈/압축해 순수 base64로 변환합니다.
 * 모바일 업로드 속도와 API 비용을 줄여줍니다.
 */
function compressImageToBase64(file, maxWidth = JJAKLAB_ANALYZE_CONFIG.MAX_WIDTH, quality = JJAKLAB_ANALYZE_CONFIG.JPEG_QUALITY) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('이미지 파일을 읽지 못했습니다.'));
    reader.onload = ev => {
      const img = new Image();
      img.onerror = () => reject(new Error('지원하지 않거나 손상된 이미지입니다.'));
      img.onload = () => {
        const scale = img.width > maxWidth ? maxWidth / img.width : 1;
        const targetW = Math.round(img.width * scale);
        const targetH = Math.round(img.height * scale);

        const canvas = document.createElement('canvas');
        canvas.width = targetW;
        canvas.height = targetH;
        const ctx = canvas.getContext('2d');
        ctx.fillStyle = '#FFFFFF'; // 투명 PNG -> JPEG 변환 시 검정 배경 방지
        ctx.fillRect(0, 0, targetW, targetH);
        ctx.drawImage(img, 0, 0, targetW, targetH);

        const dataUrl = canvas.toDataURL('image/jpeg', quality);
        const base64 = dataUrl.replace(/^data:image\/jpeg;base64,/, '');
        resolve({ imageBase64: base64, mimeType: 'image/jpeg', previewDataUrl: dataUrl });
      };
      img.src = ev.target.result;
    };
    reader.readAsDataURL(file);
  });
}

/**
 * 데모 모드 응답 (API 키 없이 화면 확인용)
 */
function getDemoAnalysisResponse() {
  return {
    isValidChat: true,
    invalidReason: '',
    chatType: '1:1',
    summary: '데모 모드 응답입니다. 실제 GEMINI_API_KEY가 연결되면 업로드한 캡처의 말풍선과 타임스탬프를 직접 읽어 분석합니다.',
    confidenceNote: '데모 응답은 예시 수치입니다.',
    me: { flutter: 78, caution: 56, interest: 84 },
    crush: { flutter: 58, caution: 48, interest: 67 },
    greenLights: ['상대방이 질문으로 대화를 이어가려는 여지가 보입니다.'],
    watchOuts: ['너무 빠른 연속 답장이나 재촉 뉘앙스는 피하는 편이 좋습니다.'],
    replies: [
      { label: '다정하게', text: '오늘 하루도 고생 많았어! 편할 때 천천히 답장해줘ㅎㅎ', why: '부담을 낮추고 편안한 인상을 주는 톤입니다.' },
      { label: '재치있게', text: '오 방금 그 얘기 완전 궁금한데, 다음에 만나면 더 풀기!', why: '자연스럽게 다음 만남 명분을 남깁니다.' },
      { label: '솔직담백하게', text: '너랑 얘기하면 괜히 재밌다. 이번 주에 커피 한 잔 할래?', why: '호감을 담백하게 표현해 결정을 돕습니다.' }
    ]
  };
}

/**
 * 카톡 캡처 분석 호출 함수
 * @param {File} file - <input type="file">에서 선택된 이미지 파일
 * @param {string} [contextNote] - 선택적 상황 메모 (예: "썸 2주차, 어제 읽씹 후 답장")
 * @returns {Promise<object>} 서버 검증을 통과한 분석 결과 JSON
 */
async function analyzeScreenshot(file, contextNote = '') {
  if (JJAKLAB_ANALYZE_CONFIG.USE_DEMO_MODE) {
    await new Promise(r => setTimeout(r, 700));
    return getDemoAnalysisResponse();
  }

  if (!file || !file.type.startsWith('image/')) {
    throw new Error('PNG, JPEG, WEBP 이미지 파일을 선택해주세요.');
  }

  const { imageBase64, mimeType } = await compressImageToBase64(file);

  const response = await fetch(JJAKLAB_ANALYZE_CONFIG.API_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ imageBase64, mimeType, contextNote })
  });

  let payload = null;
  try {
    payload = await response.json();
  } catch {
    throw new Error('서버 응답을 해석하지 못했습니다. 잠시 후 다시 시도해주세요.');
  }

  if (!response.ok || !payload?.ok) {
    throw new Error(payload?.error || '분석 요청에 실패했습니다. 잠시 후 다시 시도해주세요.');
  }

  return payload.result;
}

/**
 * 서버 JSON 결과를 기존 짝랩 프로토타입 renderAnalysisResult() 포맷으로 매핑합니다.
 */
function mapResultToJjakLabUI(result) {
  const tagMap = {
    '다정하게': 'tag-blush',
    '재치있게': 'tag-sky',
    '솔직담백하게': 'tag-lavender'
  };

  const oneLiner = result.confidenceNote
    ? `${result.summary} (${result.confidenceNote})`
    : result.summary;

  return {
    title: result.chatType === 'group' ? '단톡방 캡처 분석 리포트' : '1:1 카톡 분석 리포트',
    oneLiner,
    me: result.me,
    other: result.crush,
    green: (result.greenLights || []).join(' / ') || '뚜렷한 긍정 신호가 아직 적습니다.',
    caution: (result.watchOuts || []).join(' / ') || '특별히 눈에 띄는 주의 신호는 없습니다.',
    replies: (result.replies || []).map(r => ({
      tone: r.label,
      tag: tagMap[r.label] || 'tag-blush',
      text: r.text,
      why: r.why
    }))
  };
}

// 브라우저 전역 노출 (단일 HTML 프로토타입에서도 바로 호출 가능)
if (typeof window !== 'undefined') {
  window.JJAKLAB_ANALYZE_CONFIG = JJAKLAB_ANALYZE_CONFIG;
  window.analyzeScreenshot = analyzeScreenshot;
  window.mapResultToJjakLabUI = mapResultToJjakLabUI;
}
