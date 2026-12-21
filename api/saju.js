/**
 * 짝랩 · 짝사랑연구소 — 사주(四柱) / 오행 궁합 계산 API v3 (Vercel Serverless Function)
 * 엔드포인트: POST /api/saju
 */

const { applyCors, checkRateLimit, parseJsonBody } = require('./_utils');

const CHEONGAN = ['갑', '을', '병', '정', '무', '기', '경', '신', '임', '계'];
const CHEONGAN_HANJA = ['甲', '乙', '丙', '丁', '戊', '己', '庚', '辛', '壬', '癸'];
const JIJI = ['자', '축', '인', '묘', '진', '사', '오', '미', '신', '유', '술', '해'];
const JIJI_HANJA = ['子', '丑', '寅', '卯', '辰', '巳', '午', '未', '申', '酉', '戌', '亥'];

const GAN_OHANG = ['목', '목', '화', '화', '토', '토', '금', '금', '수', '수'];
const JI_OHANG  = ['수', '토', '목', '목', '토', '화', '화', '토', '금', '금', '토', '수'];

const OHANG_KEYS = ['목', '화', '토', '금', '수'];
const OHANG_LABELS = { 목: '목(木)', 화: '화(火)', 토: '토(土)', 금: '금(金)', 수: '수(水)' };

const GENERATES = { 목: '화', 화: '토', 토: '금', 금: '수', 수: '목' };
const CONTROLS = { 목: '토', 토: '수', 수: '화', 화: '금', 금: '목' };

const SIJU_MAP = {
  '자시': 0, '축시': 1, '인시': 2, '묘시': 3, '진시': 4, '사시': 5,
  '오시': 6, '미시': 7, '신시': 8, '유시': 9, '술시': 10, '해시': 11
};

const SOLAR_TERM_DAYS = [6, 4, 6, 5, 6, 6, 7, 8, 8, 8, 7, 7];

function toJulianDayNumber(year, month, day) {
  const a = Math.floor((14 - month) / 12);
  const y = year + 4800 - a;
  const m = month + 12 * a - 3;
  return day + Math.floor((153 * m + 2) / 5) + 365 * y + Math.floor(y / 4) - Math.floor(y / 100) + Math.floor(y / 400) - 32045;
}

function getSolarMonthIndex(month, day) {
  const mIdx = month - 1;
  const boundary = SOLAR_TERM_DAYS[mIdx];
  const adjustedMonth = day >= boundary ? month : (month === 1 ? 12 : month - 1);
  return (adjustedMonth + 10) % 12;
}

function calculateSaju(dateStr, timeKey) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(dateStr || '').trim());
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (year < 1920 || year > 2035 || month < 1 || month > 12 || day < 1 || day > 31) return null;

  const sajuYear = (month < 2 || (month === 2 && day < 4)) ? year - 1 : year;
  const yearGan = ((sajuYear - 4) % 10 + 10) % 10;
  const yearJi = ((sajuYear - 4) % 12 + 12) % 12;

  const solarMonthIdx = getSolarMonthIndex(month, day);
  const monthJi = (solarMonthIdx + 2) % 12;
  const monthStartGan = ((yearGan % 5) * 2 + 2) % 10;
  const monthGan = (monthStartGan + solarMonthIdx) % 10;

  const jdn = toJulianDayNumber(year, month, day);
  const diff = jdn - 2451545;
  const dayGan = ((4 + diff) % 10 + 10) % 10;
  const dayJi = ((6 + diff) % 12 + 12) % 12;

  const timeUnknown = !timeKey || timeKey === 'unknown' || !Object.prototype.hasOwnProperty.call(SIJU_MAP, timeKey);
  const counts = { 목: 0, 화: 0, 토: 0, 금: 0, 수: 0 };

  const pillars = [
    { name: '년주', gan: yearGan, ji: yearJi },
    { name: '월주', gan: monthGan, ji: monthJi },
    { name: '일주', gan: dayGan, ji: dayJi }
  ];

  if (!timeUnknown) {
    const hourJi = SIJU_MAP[timeKey];
    const hourStartGan = ((dayGan % 5) * 2) % 10;
    const hourGan = (hourStartGan + hourJi) % 10;
    pillars.push({ name: '시주', gan: hourGan, ji: hourJi });
  }

  for (const p of pillars) {
    counts[GAN_OHANG[p.gan]] += 1;
    counts[JI_OHANG[p.ji]] += 1;
  }

  const totalChars = pillars.length * 2;
  const percents = {};
  for (const k of OHANG_KEYS) {
    percents[k] = Math.round((counts[k] / totalChars) * 100);
  }

  const dominant = OHANG_KEYS.slice().sort((a, b) => counts[b] - counts[a])[0];
  const dayMaster = GAN_OHANG[dayGan];

  return {
    date: dateStr,
    timeUnknown,
    dayMaster,
    dominant,
    pillars: pillars.map(p => ({
      name: p.name,
      korean: CHEONGAN[p.gan] + JIJI[p.ji],
      hanja: CHEONGAN_HANJA[p.gan] + JIJI_HANJA[p.ji],
      ganOhang: GAN_OHANG[p.gan],
      jiOhang: JI_OHANG[p.ji]
    })),
    counts,
    percents
  };
}

function evaluateCompatibility(a, b) {
  let score = 62;
  const tags = [];
  let relationType = '조화형';

  if (a.dayMaster === b.dayMaster) {
    score += 12;
    relationType = '비화(닮은 기운)';
    tags.push('비슷한 감정 템포', '공감대 형성 빠름');
  } else if (GENERATES[a.dayMaster] === b.dayMaster || GENERATES[b.dayMaster] === a.dayMaster) {
    score += 22;
    relationType = '상생(채워주는 기운)';
    tags.push('상생 케미', '대화가 편한 조합');
  } else if (CONTROLS[a.dayMaster] === b.dayMaster || CONTROLS[b.dayMaster] === a.dayMaster) {
    score += 4;
    relationType = '상극(자극·반전 기운)';
    tags.push('다른 매력 끌림', '속도 조절 필요');
  }

  let complementBonus = 0;
  for (const k of OHANG_KEYS) {
    if (a.counts[k] === 0 && b.counts[k] >= 2) complementBonus += 4;
    if (b.counts[k] === 0 && a.counts[k] >= 2) complementBonus += 4;
  }
  score = Math.max(45, Math.min(96, score + Math.min(14, complementBonus)));
  if (complementBonus >= 4) tags.push('오행 상호보완');

  const timingMap = {
    목: { chat: '수·목요일 저녁 7~9시', confess: '가벼운 산책이나 새 카페 방문 직후' },
    화: { chat: '금요일 저녁·주말 오후', confess: '분위기 밝은 모임 뒤 단둘이 남았을 때' },
    토: { chat: '일요일 오후 느긋한 시간대', confess: '3~4번째 만남으로 신뢰가 쌓인 직후' },
    금: { chat: '수요일 점심·퇴근 직후', confess: '군더더기 없이 짧고 명확한 고백' },
    수: { chat: '밤 9~11시 조용한 시간대', confess: '솔직한 속마음 대화가 길어진 날' }
  };

  const timing = timingMap[b.dominant] || timingMap['수'];

  const summaryByRelation = {
    '상생(채워주는 기운)': `두 사람의 일간(${OHANG_LABELS[a.dayMaster]} · ${OHANG_LABELS[b.dayMaster]})이 상생 흐름으로 만나 자연스럽게 에너지를 북돋우는 조합이에요. 조급하게 답을 재촉하기보다 짧은 만남과 편안한 리액션을 늘리면 관계가 빠르게 따뜻해집니다.`,
    '비화(닮은 기운)': `두 사람 모두 ${OHANG_LABELS[a.dayMaster]} 일간을 지녀 고민하는 지점과 표현 속도가 꽤 닮아 있어요. 비슷한 만큼 둘 다 먼저 다가가길 망설일 수 있으니 작은 확신 한 줄이 스위치가 됩니다.`,
    '상극(자극·반전 기운)': `${OHANG_LABELS[a.dayMaster]}과 ${OHANG_LABELS[b.dayMaster]}의 결이 달라 초반엔 타이밍이 엇갈릴 수 있지만, 그만큼 서로에게 없는 매력에 끌리기 쉬워요. 내 기준으로 해석하기보다 질문 하나를 더 건네보세요.`
  };

  const timeNote = (a.timeUnknown || b.timeUnknown)
    ? ' (생시 미입력으로 년·월·일주 기준 산출)'
    : '';

  return {
    score,
    relationType,
    headline: `${relationType} · ${OHANG_LABELS[a.dayMaster]} × ${OHANG_LABELS[b.dayMaster]}`,
    tags,
    timingChat: timing.chat,
    timingConfess: timing.confess,
    summary: summaryByRelation[relationType] + timeNote
  };
}

module.exports = async function handler(req, res) {
  if (!applyCors(req, res, 'POST, OPTIONS')) return;
  if (req.method === 'OPTIONS') return res.status(204).end();
  if (req.method !== 'POST') return res.status(405).json({ error: 'POST 요청만 지원합니다.' });

  const allowed = await checkRateLimit(req, 40, 60 * 1000, 'saju');
  if (!allowed) {
    return res.status(429).json({ error: '요청이 많습니다. 잠시 후 다시 시도해주세요.' });
  }

  let body;
  try {
    body = parseJsonBody(req);
  } catch {
    return res.status(400).json({ error: '올바른 JSON 요청 형식이 아닙니다.' });
  }

  const personA = calculateSaju(body?.dateA, body?.timeA);
  const personB = calculateSaju(body?.dateB, body?.timeB);

  if (!personA || !personB) {
    return res.status(400).json({ error: '두 사람의 양력 생년월일(YYYY-MM-DD)을 정확히 입력해주세요.' });
  }

  const compatibility = evaluateCompatibility(personA, personB);
  return res.status(200).json({
    ok: true,
    result: { personA, personB, compatibility }
  });
};
