/**
 * 짝랩 · 짝사랑연구소 — 서버리스 공통 유틸 v3.1 (모더레이션·신뢰·보안 강화판)
 * 별도 npm 의존성 없음. (Node 내장 crypto + 표준 fetch)
 */

const crypto = require('crypto');

const rateBucket = new Map();
const UUID_V4_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function getRawClientIp(req) {
  const realIp = req.headers?.['x-real-ip'];
  if (typeof realIp === 'string' && realIp.trim()) {
    return realIp.trim().slice(0, 64);
  }
  const forwarded = req.headers?.['x-forwarded-for'];
  if (typeof forwarded === 'string' && forwarded.trim()) {
    return forwarded.split(',')[0].trim().slice(0, 64);
  }
  const socketIp = req.socket?.remoteAddress;
  return typeof socketIp === 'string' && socketIp.trim() ? socketIp.trim().slice(0, 64) : 'unknown';
}

function hashIdentifier(value, purpose = 'rl') {
  const salt = process.env.RATE_LIMIT_SALT || process.env.GEMINI_API_KEY || 'jjaklab-v3-default-salt';
  return crypto.createHmac('sha256', salt).update(`${purpose}:${value}`).digest('hex').slice(0, 32);
}

function getClientIpHash(req, purpose = 'rl') {
  return hashIdentifier(getRawClientIp(req), purpose);
}

function isProductionEnv() {
  return process.env.VERCEL_ENV === 'production' || process.env.NODE_ENV === 'production';
}

function applyCors(req, res, methods = 'GET, POST, PATCH, OPTIONS') {
  const rawAllowed = (process.env.ALLOWED_ORIGIN || '').trim();
  const reqOrigin = typeof req.headers?.origin === 'string' ? req.headers.origin.trim() : '';

  res.setHeader('Vary', 'Origin');
  res.setHeader('Access-Control-Allow-Methods', methods);
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, X-Device-Hash');
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');

  if (!reqOrigin) {
    return true;
  }

  if (rawAllowed && rawAllowed !== '*') {
    const origins = rawAllowed.split(',').map(v => v.trim().replace(/\/+$/, '')).filter(Boolean);
    const normalizedReqOrigin = reqOrigin.replace(/\/+$/, '');
    if (origins.includes(normalizedReqOrigin)) {
      res.setHeader('Access-Control-Allow-Origin', reqOrigin);
      return true;
    }
    res.status(403).json({ error: '허용되지 않은 요청 출처(Origin)입니다.' });
    return false;
  }

  if (isProductionEnv()) {
    const host = typeof req.headers?.host === 'string' ? req.headers.host.trim() : '';
    try {
      const originHost = new URL(reqOrigin).host;
      if (host && originHost === host) {
        res.setHeader('Access-Control-Allow-Origin', reqOrigin);
        return true;
      }
    } catch {
      // invalid Origin header
    }
    res.status(403).json({ error: '허용되지 않은 요청 출처(Origin)입니다.' });
    return false;
  }

  res.setHeader('Access-Control-Allow-Origin', reqOrigin || '*');
  return true;
}

function checkInMemoryRateLimit(key, limit, windowMs) {
  const now = Date.now();
  const prev = rateBucket.get(key) || [];
  const active = prev.filter(ts => now - ts < windowMs);
  if (active.length >= limit) {
    rateBucket.set(key, active);
    return false;
  }
  active.push(now);
  rateBucket.set(key, active);
  if (rateBucket.size > 2000) {
    for (const [k, arr] of rateBucket.entries()) {
      if (!arr.some(ts => now - ts < windowMs)) rateBucket.delete(k);
    }
  }
  return true;
}

async function checkRateLimit(req, limit = 20, windowMs = 60 * 1000, scope = 'global') {
  const ipHash = getClientIpHash(req, `rl:${scope}`);
  const key = `${scope}:${ipHash}`;

  const upstashUrl = (process.env.UPSTASH_REDIS_REST_URL || '').replace(/\/+$/, '');
  const upstashToken = process.env.UPSTASH_REDIS_REST_TOKEN || '';

  if (upstashUrl && upstashToken) {
    const windowSec = Math.max(1, Math.ceil(windowMs / 1000));
    const bucket = Math.floor(Date.now() / windowMs);
    const redisKey = `jjaklab:rl:${scope}:${ipHash}:${bucket}`;
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 3000);
      const pipeRes = await fetch(`${upstashUrl}/pipeline`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${upstashToken}`,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify([
          ['INCR', redisKey],
          ['EXPIRE', redisKey, windowSec, 'NX']
        ]),
        signal: controller.signal
      });
      clearTimeout(timer);
      if (pipeRes.ok) {
        const pipeData = await pipeRes.json();
        const count = Number(pipeData?.[0]?.result);
        if (Number.isFinite(count)) {
          return count <= limit;
        }
      }
    } catch {
      // Redis 장애 시 인메모리 폴백으로 가용성 유지
    }
  }

  return checkInMemoryRateLimit(key, limit, windowMs);
}

async function fetchWithTimeout(url, options = {}, timeoutMs = 20000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...options, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

function parseJsonBody(req) {
  let body = req.body;
  if (typeof body === 'string') {
    body = JSON.parse(body);
  }
  return body && typeof body === 'object' && !Array.isArray(body) ? body : {};
}

function isValidUuid(id) {
  return typeof id === 'string' && UUID_V4_RE.test(id.trim());
}

function clampInt(value, min = 0, max = 100, fallback = 50) {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, Math.round(n)));
}

function stripControlChars(str) {
  return String(str || '').replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '').trim();
}

function stripZeroWidth(str) {
  return String(str || '').replace(/[\u200B-\u200F\u202A-\u202E\u2060-\u206F\uFEFF]/g, '');
}

function escapePlainText(str) {
  return stripControlChars(stripZeroWidth(str))
    .replace(/</g, '＜')
    .replace(/>/g, '＞');
}

/**
 * 한국어 커뮤니티 모더레이션 v3.1
 * - 제로폭 문자·공백·특수문자·반복 문자·기본 숫자 치환 정규화 후 검사
 * - KAKAO_ID_RE 오탐 개선 ("카톡 아이디 알려줘" 등 일반 질문은 마스킹하지 않음)
 * - 2단계 처리: 경미한 욕설(soft-mask) / 협박·스토킹·성희롱(hard-block)
 */
const PHONE_RE = /01[016789][-\s._]?\d{3,4}[-\s._]?\d{4}/g;
const EMAIL_RE = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;
// 명시적 구분자(: / =) 또는 영문/숫자/특수기호가 섞인 실제 ID 형태일 때만 마스킹
const KAKAO_ID_RE = /(카톡|카카오톡|kakao|인스타|insta)\s*(?:id|아이디)?\s*(?:[:=：]\s*[A-Za-z0-9._-]{4,24}|\s+@?[A-Za-z0-9._-]*[A-Za-z0-9][A-Za-z0-9._-]{3,23})/gi;

const MILD_PROFANITY_PATTERNS = [
  /씨[\s._*1!|-]*발/gi,
  /시[\s._*1!|-]*발/gi,
  /병[\s._*1!|-]*신/gi,
  /개[\s._*1!|-]*새[\s._*1!|-]*끼/gi,
  /존[\s._*1!|-]*나/gi,
  /미[\s._*1!|-]*친[\s._*1!|-]*(?:놈|년)/gi,
  /ㅅ[\s._*|-]*ㅂ/g,
  /ㅂ[\s._*|-]*ㅅ/g,
  /ㅈ[\s._*|-]*ㄴ/g,
  /좆/g
];

// 정규화 문자열(공백·특수문자 제거·반복 축약·숫자 치환)에서 탐지할 고위험 패턴
const SEVERE_NORMALIZED_RE = /(죽여버릴|죽여버려|죽어라|칼로찔러|집찾아가|찾아가서|따라가서|몰래찍|불법촬영|성폭행|강간|성관계하자|자해할|죽고싶다|신상털어|주소뿌려|전화번호뿌려|스토킹)/;
const MILD_NORMALIZED_RE = /(씨발|시발|병신|개새끼|존나|ㅅㅂ|ㅂㅅ|ㅆㅂ|ㅈ같|좆같|느금마)/;

function normalizeForCheck(raw) {
  return stripZeroWidth(raw)
    .toLowerCase()
    .replace(/0/g, 'o')
    .replace(/1/g, 'i')
    .replace(/[\s\p{P}\p{S}_]+/gu, '')
    .replace(/(.)\1{2,}/g, '$1$1');
}

function moderateCommunityText(str, maxLen = 600) {
  const flags = [];
  let clean = escapePlainText(str).slice(0, maxLen);
  const normalized = normalizeForCheck(clean);

  // 1. 고위험(협박·스토킹·성폭력·불법촬영·신상털기·자해) 하드 블락 체크
  if (SEVERE_NORMALIZED_RE.test(normalized)) {
    flags.push('severe_safety');
    return {
      clean,
      blocked: true,
      holdForReview: false,
      flags
    };
  }

  // 2. 개인정보 보조 마스킹
  const beforePii = clean;
  clean = clean
    .replace(PHONE_RE, '[연락처 가림]')
    .replace(EMAIL_RE, '[이메일 가림]')
    .replace(KAKAO_ID_RE, match => {
      // 순수 한글 질문(예: "카톡 아이디 알려줘") 오탐 방지
      const tokenPart = match.replace(/^(카톡|카카오톡|kakao|인스타|insta)\s*(?:id|아이디)?\s*[:=：]?\s*/i, '');
      if (!/[A-Za-z0-9]/.test(tokenPart) || tokenPart.length < 4) return match;
      return '[아이디 가림]';
    });
  if (clean !== beforePii) flags.push('pii_masked');

  // 3. 경미한 욕설 소프트 마스킹
  let maskedProfanity = false;
  for (const re of MILD_PROFANITY_PATTERNS) {
    re.lastIndex = 0;
    if (re.test(clean)) {
      maskedProfanity = true;
      re.lastIndex = 0;
      clean = clean.replace(re, '***');
    }
  }
  if (maskedProfanity) flags.push('profanity_masked');

  // 우회 표기로 정규화 단계에서만 걸린 경우 검토 보류 플래그 표시
  const holdForReview = !maskedProfanity && MILD_NORMALIZED_RE.test(normalized);
  if (holdForReview) flags.push('obfuscated_profanity_review');

  return {
    clean,
    blocked: false,
    holdForReview,
    flags
  };
}

function sanitizeCommunityText(str, maxLen = 600) {
  return moderateCommunityText(str, maxLen).clean;
}

module.exports = {
  applyCors,
  checkRateLimit,
  getClientIpHash,
  fetchWithTimeout,
  parseJsonBody,
  isValidUuid,
  clampInt,
  stripControlChars,
  moderateCommunityText,
  sanitizeCommunityText
};
