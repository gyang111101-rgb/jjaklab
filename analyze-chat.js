/**
 * 짝랩 · 짝사랑연구소 — 카톡 캡처 분석 API (Vercel Serverless Function)
 * 엔드포인트: POST /api/analyze-chat
 *
 * 보안·개인정보 원칙:
 * - 업로드 이미지는 메모리에서만 처리하고 디스크/DB에 저장하지 않습니다.
 * - 원본 base64 및 대화 내용은 로그에 남기지 않습니다.
 * - 표준 fetch 사용으로 별도 npm 의존성이 없습니다.
 */

const ALLOWED_MIME_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp']);
const MAX_IMAGE_BYTES = 5 * 1024 * 1024; // 5MB (디코딩된 원본 기준)
const DEFAULT_MODEL = process.env.GEMINI_MODEL || 'gemini-2.5-flash';

const SYSTEM_PROMPT = `
너는 '짝랩(짝사랑연구소)'의 한국어 카카오톡 대화 분석가야.
사용자가 올린 카카오톡 대화 캡처 이미지를 읽고, 두 사람의 감정·관심도 시그널과 다음 답장을 현실적이고 따뜻하게 정리해줘.

[한국어 카카오톡 UI 해석 규칙]
1. 오른쪽 노란 말풍선(또는 사용자 테마의 오른쪽 말풍선)은 '나(사용자)', 왼쪽 흰색/밝은 말풍선은 '상대방(짝사랑 상대)'이야.
2. 말풍선 옆 숫자 '1'은 아직 읽지 않았음(안읽음) 표시이고, 사라졌으면 읽음(읽씹 여부 판단 시 시간 간격과 함께 볼 것).
3. 타임스탬프(오전/오후 HH:MM), 날짜 구분선, 답장 텀, 이모티콘·사진 전송 여부, 질문 비율, 말투 온도(ㅋㅋ/ㅎㅎ/존댓말/반말), 1:1 대화인지 단톡방인지 맥락을 함께 고려해.
4. 대화 캡처가 아니거나(풍경, 문서, 인물 사진 등) 글자를 전혀 읽을 수 없으면 isValidChat을 false로 반환하고 invalidReason에 한국어 안내 문구를 적어.

[분석 및 작성 원칙]
1. 과장된 연애 코칭 말투나 오글거리는 표현, '밀당/가스라이팅/조종' 같은 조작적 조언은 절대 쓰지 마.
2. 캡처가 너무 짧거나 화질이 흐리면 confidenceNote와 summary에 "표본이 적어 단정하기 어렵다"는 한계를 솔직하게 적어.
3. 점수(0~100 정수):
   - me.flutter(설렘), me.caution(조심스러움), me.interest(관심도)
   - crush.flutter(설렘), crush.caution(조심스러움), crush.interest(관심도)
4. greenLights(긍정 신호 1~3개), watchOuts(주의/조심 포인트 1~3개)는 캡처에 실제로 보이는 근거 중심으로 간결하게 적어.
5. replies는 반드시 정확히 3개, 아래 톤 순서로 작성해:
   - label: "다정하게" (따뜻하고 편안한 배려 중심)
   - label: "재치있게" (부담 없는 가벼운 유머·티키타카)
   - label: "솔직담백하게" (담백하게 의사/감정을 전하는 현실적인 문장)
   각 항목에 바로 복사해 보낼 수 있는 text와 1줄 이유(why)를 포함해.
`.trim();

const RESPONSE_SCHEMA = {
  type: 'OBJECT',
  required: [
    'isValidChat',
    'invalidReason',
    'chatType',
    'summary',
    'confidenceNote',
    'me',
    'crush',
    'greenLights',
    'watchOuts',
    'replies'
  ],
  properties: {
    isValidChat: { type: 'BOOLEAN', description: '유효한 카카오톡 대화 캡처 여부' },
    invalidReason: { type: 'STRING', description: '유효하지 않을 때 사용자에게 보여줄 한국어 사유(유효하면 빈 문자열)' },
    chatType: { type: 'STRING', enum: ['1:1', 'group', 'unknown'] },
    summary: { type: 'STRING', description: '따뜻하고 현실적인 한국어 2~3문장 총평' },
    confidenceNote: { type: 'STRING', description: '캡처 길이·화질에 따른 해석 한계 안내(충분하면 빈 문자열)' },
    me: {
      type: 'OBJECT',
      required: ['flutter', 'caution', 'interest'],
      properties: {
        flutter: { type: 'INTEGER' },
        caution: { type: 'INTEGER' },
        interest: { type: 'INTEGER' }
      }
    },
    crush: {
      type: 'OBJECT',
      required: ['flutter', 'caution', 'interest'],
      properties: {
        flutter: { type: 'INTEGER' },
        caution: { type: 'INTEGER' },
        interest: { type: 'INTEGER' }
      }
    },
    greenLights: {
      type: 'ARRAY',
      items: { type: 'STRING' }
    },
    watchOuts: {
      type: 'ARRAY',
      items: { type: 'STRING' }
    },
    replies: {
      type: 'ARRAY',
      items: {
        type: 'OBJECT',
        required: ['label', 'text', 'why'],
        properties: {
          label: { type: 'STRING', enum: ['다정하게', '재치있게', '솔직담백하게'] },
          text: { type: 'STRING' },
          why: { type: 'STRING' }
        }
      }
    }
  }
};

function setCorsHeaders(req, res) {
  const allowedOrigin = process.env.ALLOWED_ORIGIN || '*';
  const reqOrigin = req.headers.origin;

  if (allowedOrigin === '*') {
    res.setHeader('Access-Control-Allow-Origin', '*');
  } else {
    const origins = allowedOrigin.split(',').map(v => v.trim()).filter(Boolean);
    if (reqOrigin && origins.includes(reqOrigin)) {
      res.setHeader('Access-Control-Allow-Origin', reqOrigin);
      res.setHeader('Vary', 'Origin');
    } else if (origins.length > 0) {
      res.setHeader('Access-Control-Allow-Origin', origins[0]);
    }
  }

  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  res.setHeader('Cache-Control', 'no-store');
}

function clampScore(value) {
  const num = Number(value);
  if (!Number.isFinite(num)) return 50;
  return Math.max(0, Math.min(100, Math.round(num)));
}

function estimateBase64Bytes(base64) {
  const padding = base64.endsWith('==') ? 2 : base64.endsWith('=') ? 1 : 0;
  return Math.max(0, Math.floor((base64.length * 3) / 4) - padding);
}

function sanitizeResult(raw) {
  const replies = Array.isArray(raw?.replies) ? raw.replies.slice(0, 3) : [];
  return {
    isValidChat: Boolean(raw?.isValidChat),
    invalidReason: String(raw?.invalidReason || '').trim(),
    chatType: ['1:1', 'group', 'unknown'].includes(raw?.chatType) ? raw.chatType : 'unknown',
    summary: String(raw?.summary || '').trim(),
    confidenceNote: String(raw?.confidenceNote || '').trim(),
    me: {
      flutter: clampScore(raw?.me?.flutter),
      caution: clampScore(raw?.me?.caution),
      interest: clampScore(raw?.me?.interest)
    },
    crush: {
      flutter: clampScore(raw?.crush?.flutter),
      caution: clampScore(raw?.crush?.caution),
      interest: clampScore(raw?.crush?.interest)
    },
    greenLights: Array.isArray(raw?.greenLights) ? raw.greenLights.map(String).filter(Boolean).slice(0, 4) : [],
    watchOuts: Array.isArray(raw?.watchOuts) ? raw.watchOuts.map(String).filter(Boolean).slice(0, 4) : [],
    replies: replies.map(r => ({
      label: ['다정하게', '재치있게', '솔직담백하게'].includes(r?.label) ? r.label : '다정하게',
      text: String(r?.text || '').trim(),
      why: String(r?.why || '').trim()
    })).filter(r => r.text)
  };
}

module.exports = async function handler(req, res) {
  setCorsHeaders(req, res);

  if (req.method === 'OPTIONS') {
    return res.status(204).end();
  }

  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'POST 요청만 지원합니다.' });
  }

  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    return res.status(500).json({ error: '서버에 GEMINI_API_KEY 환경변수가 설정되지 않았습니다.' });
  }

  // 본문 파싱 (Vercel이 자동으로 JSON 파싱하지 않는 경우 대비)
  let body = req.body;
  if (typeof body === 'string') {
    try {
      body = JSON.parse(body);
    } catch {
      return res.status(400).json({ error: '올바른 JSON 요청 형식이 아닙니다.' });
    }
  }

  const { imageBase64, mimeType, contextNote } = body || {};

  if (!imageBase64 || typeof imageBase64 !== 'string') {
    return res.status(400).json({ error: '분석할 이미지 데이터(imageBase64)가 필요합니다.' });
  }

  if (!ALLOWED_MIME_TYPES.has(mimeType)) {
    return res.status(400).json({ error: 'PNG, JPEG, WEBP 형식의 이미지만 분석할 수 있습니다.' });
  }

  // data URL 접두어가 함께 들어온 경우 순수 base64만 분리
  const cleanBase64 = imageBase64.replace(/^data:image\/[a-zA-Z+]+;base64,/, '').replace(/\s+/g, '');

  if (!cleanBase64 || !/^[A-Za-z0-9+/=]+$/.test(cleanBase64)) {
    return res.status(400).json({ error: '이미지 인코딩 형식이 올바르지 않습니다.' });
  }

  if (estimateBase64Bytes(cleanBase64) > MAX_IMAGE_BYTES) {
    return res.status(413).json({ error: '이미지 용량이 너무 큽니다. 5MB 이하로 줄여서 다시 올려주세요.' });
  }

  const safeNote = typeof contextNote === 'string' ? contextNote.trim().slice(0, 300) : '';
  const userPrompt = safeNote
    ? `첨부한 카카오톡 대화 캡처를 분석해줘.\n사용자 참고 메모: ${safeNote}`
    : '첨부한 카카오톡 대화 캡처를 분석해줘.';

  const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(DEFAULT_MODEL)}:generateContent`;

  try {
    const geminiRes = await fetch(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-goog-api-key': apiKey
      },
      body: JSON.stringify({
        system_instruction: {
          parts: [{ text: SYSTEM_PROMPT }]
        },
        contents: [
          {
            role: 'user',
            parts: [
              { text: userPrompt },
              {
                inline_data: {
                  mime_type: mimeType,
                  data: cleanBase64
                }
              }
            ]
          }
        ],
        generationConfig: {
          temperature: 0.4,
          responseMimeType: 'application/json',
          responseSchema: RESPONSE_SCHEMA
        }
      })
    });

    if (geminiRes.status === 429) {
      return res.status(429).json({ error: '잠시 요청이 몰렸어요. 몇 초 뒤에 다시 시도해주세요.' });
    }

    if (!geminiRes.ok) {
      // 민감한 원본/키 정보는 응답이나 로그에 노출하지 않음
      return res.status(502).json({ error: 'AI 분석 서버 응답에 문제가 발생했습니다. 잠시 후 다시 시도해주세요.' });
    }

    const data = await geminiRes.json();
    const rawText = data?.candidates?.[0]?.content?.parts?.[0]?.text;

    if (!rawText) {
      return res.status(502).json({ error: '분석 결과를 받지 못했습니다. 다른 캡처로 다시 시도해주세요.' });
    }

    let parsed;
    try {
      parsed = JSON.parse(rawText);
    } catch {
      return res.status(502).json({ error: '분석 결과 형식을 처리하는 중 오류가 발생했습니다.' });
    }

    const result = sanitizeResult(parsed);

    if (!result.isValidChat) {
      return res.status(400).json({
        error: result.invalidReason || '카카오톡 대화 캡처가 아닌 것 같아요. 대화 화면이 잘 보이는 이미지로 다시 올려주세요.',
        result
      });
    }

    return res.status(200).json({ ok: true, model: DEFAULT_MODEL, result });
  } catch {
    return res.status(500).json({ error: '분석 중 일시적인 오류가 발생했습니다. 네트워크를 확인하고 다시 시도해주세요.' });
  }
};
