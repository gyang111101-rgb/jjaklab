/**
 * 짝랩 · 짝사랑연구소 — 익명 커뮤니티 & 오픈 알림 API v3.1
 * 엔드포인트: GET / POST / PATCH /api/community
 */

const {
  applyCors,
  checkRateLimit,
  getClientIpHash,
  fetchWithTimeout,
  parseJsonBody,
  isValidUuid,
  moderateCommunityText
} = require('./_utils');

const ALLOWED_CATEGORIES = new Set(['#카톡분석', '#고백고민', '#사주후기']);
const ALLOWED_REPORT_REASONS = new Set(['abuse', 'privacy', 'spam', 'stalking', 'other']);

function getSupabaseConfig() {
  const url = (process.env.SUPABASE_URL || '').replace(/\/+$/, '');
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY || '';
  if (!url || !key) return null;
  return { url, key };
}

async function sbFetch(cfg, path, options = {}) {
  const authHeaders = cfg.key.startsWith('sb_secret_')
    ? { apikey: cfg.key }
    : { apikey: cfg.key, Authorization: `Bearer ${cfg.key}` };

const res = await fetchWithTimeout(`${cfg.url}/rest/v1/${path}`, {
  ...options,
  headers: {
    ...authHeaders,
    'Content-Type': 'application/json',
    ...(options.headers || {})
  }
}, 10000);
if (!res.ok) console.error('SB_ERR', res.status, (await res.clone().text()).slice(0, 200));
return res;

}


function normalizeReason(reason) {
  const r = String(reason || 'other').trim().toLowerCase();
  return ALLOWED_REPORT_REASONS.has(r) ? r : 'other';
}

module.exports = async function handler(req, res) {
  if (!applyCors(req, res, 'GET, POST, PATCH, OPTIONS')) return;
  if (req.method === 'OPTIONS') return res.status(204).end();

  const cfg = getSupabaseConfig();
  if (!cfg) {
    return res.status(503).json({
      mode: 'demo',
      configured: false,
      error: '커뮤니티 DB(Supabase)가 아직 연결되지 않아 로컬 데모 모드로 동작합니다.'
    });
  }

  try {
    // 1. 게시글 목록 조회 (페이지네이션 hasMore 포함)
    if (req.method === 'GET') {
      const category = String(req.query?.category || '').trim();
      const limit = Math.max(1, Math.min(50, Number(req.query?.limit) || 20));
      const offset = Math.max(0, Math.min(500, Number(req.query?.offset) || 0));
      const voterHash = getClientIpHash(req, 'empathy');

      const catFilter = ALLOWED_CATEGORIES.has(category)
        ? `&category=eq.${encodeURIComponent(category)}`
        : '';

      const postsRes = await sbFetch(
        cfg,
        `posts?select=id,category,author_nickname,title,body,empathy_count,created_at,comments(id,author_nickname,body,created_at)&is_hidden=eq.false${catFilter}&order=created_at.desc&limit=${limit + 1}&offset=${offset}`
      );
      if (!postsRes.ok) {
        return res.status(502).json({ error: '게시글을 불러오지 못했습니다.' });
      }
      const rawRows = await postsRes.json();
      const hasMore = Array.isArray(rawRows) && rawRows.length > limit;
      const rows = hasMore ? rawRows.slice(0, limit) : (Array.isArray(rawRows) ? rawRows : []);

      let likedSet = new Set();
      const safeIds = rows.map(r => r.id).filter(isValidUuid);
      if (safeIds.length > 0) {
        const idsParam = safeIds.map(encodeURIComponent).join(',');
        const empRes = await sbFetch(
          cfg,
          `post_empathies?select=post_id&device_hash=eq.${encodeURIComponent(voterHash)}&post_id=in.(${idsParam})`
        );
        if (empRes.ok) {
          const empRows = await empRes.json();
          likedSet = new Set(empRows.map(e => e.post_id));
        }
      }

      const posts = rows.map(r => ({
        id: r.id,
        category: r.category,
        author: r.author_nickname,
        title: r.title,
        body: r.body,
        likes: r.empathy_count,
        liked: likedSet.has(r.id),
        createdAt: r.created_at,
        comments: Array.isArray(r.comments)
          ? r.comments.map(c => ({ id: c.id, body: c.body }))
          : []
      }));

      return res.status(200).json({ ok: true, mode: 'live', posts, hasMore, nextOffset: offset + posts.length });
    }

    // 2. 글 작성 / 댓글 작성 / 전문가 오픈 알림 신청
    if (req.method === 'POST') {
      const allowed = await checkRateLimit(req, 12, 60 * 1000, 'community-write');
      if (!allowed) {
        return res.status(429).json({ error: '잠시 작성 요청이 많았어요. 1분 뒤 다시 시도해주세요.' });
      }

      let body;
      try {
        body = parseJsonBody(req);
      } catch {
        return res.status(400).json({ error: '올바른 JSON 요청 형식이 아닙니다.' });
      }

      const type = body.type || body.action || 'post';

      if (type === 'post') {
        const category = ALLOWED_CATEGORIES.has(body.category) ? body.category : '#카톡분석';
        const mAuthor = moderateCommunityText(body.author || '익명의 연구원', 20);
        const mTitle = moderateCommunityText(body.title, 80);
        const mBody = moderateCommunityText(body.body, 1000);

        if (mAuthor.blocked || mTitle.blocked || mBody.blocked) {
          return res.status(400).json({
            error: '협박·스토킹·성희롱·신상 노출 등 위험한 표현이 포함되어 있어 등록할 수 없습니다.'
          });
        }

        const author = mAuthor.clean || '익명의 연구원';
        const title = mTitle.clean;
        const content = mBody.clean;
        if (title.length < 2 || content.length < 5) {
          return res.status(400).json({ error: '제목(2자 이상)과 내용(5자 이상)을 입력해주세요.' });
        }

        const holdForReview = mAuthor.holdForReview || mTitle.holdForReview || mBody.holdForReview;
        const insPayload = {
          category,
          author_nickname: author,
          title,
          body: content,
          is_hidden: Boolean(holdForReview),
          review_status: holdForReview ? 'pending_review' : 'active'
        };

        const insRes = await sbFetch(cfg, 'posts', {
          method: 'POST',
          headers: { Prefer: 'return=representation' },
          body: JSON.stringify(insPayload)
        });
        if (!insRes.ok) {
          return res.status(502).json({ error: '게시글 저장에 실패했습니다.' });
        }
        const [created] = await insRes.json();
        if (holdForReview) {
          return res.status(202).json({
            ok: true,
            mode: 'live',
            heldForReview: true,
            message: '작성한 글이 운영 검토 대기 상태로 접수되었습니다.'
          });
        }
        return res.status(201).json({
          ok: true,
          mode: 'live',
          post: {
            id: created.id,
            category: created.category,
            author: created.author_nickname,
            title: created.title,
            body: created.body,
            likes: 0,
            liked: false,
            createdAt: created.created_at,
            comments: []
          }
        });
      }

      if (type === 'comment') {
        const postId = String(body.postId || '').trim();
        const mText = moderateCommunityText(body.body, 300);
        if (!isValidUuid(postId)) {
          return res.status(400).json({ error: '올바른 게시글 ID 형식이 아닙니다.' });
        }
        if (mText.blocked) {
          return res.status(400).json({
            error: '협박·스토킹·성희롱·신상 노출 등 위험한 표현이 포함되어 있어 등록할 수 없습니다.'
          });
        }
        const text = mText.clean;
        if (!text) {
          return res.status(400).json({ error: '댓글 내용을 입력해주세요.' });
        }

        const chkRes = await sbFetch(
          cfg,
          `posts?select=id&id=eq.${encodeURIComponent(postId)}&is_hidden=eq.false`
        );
        if (!chkRes.ok) return res.status(502).json({ error: '게시글 확인에 실패했습니다.' });
        const found = await chkRes.json();
        if (!Array.isArray(found) || found.length === 0) {
          return res.status(404).json({ error: '존재하지 않거나 숨김 처리된 게시글입니다.' });
        }

        const insRes = await sbFetch(cfg, 'comments', {
          method: 'POST',
          headers: { Prefer: 'return=representation' },
          body: JSON.stringify({ post_id: postId, author_nickname: '익명', body: text })
        });
        if (!insRes.ok) {
          return res.status(502).json({ error: '댓글 저장에 실패했습니다.' });
        }
        const [created] = await insRes.json();
        return res.status(201).json({
          ok: true,
          mode: 'live',
          comment: { id: created?.id || null, body: text },
          body: text
        });
      }

      if (type === 'waitlist') {
        const expertId = String(body.expertId || '').replace(/[^A-Za-z0-9_-]/g, '').slice(0, 30);
        const email = String(body.email || '').trim().toLowerCase().slice(0, 160);
        const mNote = moderateCommunityText(body.note || '', 200);
        if (mNote.blocked) {
          return res.status(400).json({ error: '입력한 메모에 부적절한 표현이 포함되어 있습니다.' });
        }
        if (!expertId || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
          return res.status(400).json({ error: '올바른 이메일 주소를 입력해주세요.' });
        }
        const insRes = await sbFetch(cfg, 'expert_waitlist?on_conflict=expert_id,email', {
          method: 'POST',
          headers: { Prefer: 'resolution=ignore-duplicates' },
          body: JSON.stringify({ expert_id: expertId, email, note: mNote.clean })
        });
        if (!insRes.ok) {
          return res.status(502).json({ error: '오픈 알림 신청 저장에 실패했습니다.' });
        }
        return res.status(201).json({ ok: true, mode: 'live' });
      }

      return res.status(400).json({ error: '지원하지 않는 요청 타입입니다.' });
    }

    // 3. 공감 토글 / 게시글 신고 / 댓글 신고 (PostgreSQL 원자적 RPC)
    if (req.method === 'PATCH') {
      const allowed = await checkRateLimit(req, 30, 60 * 1000, 'community-patch');
      if (!allowed) {
        return res.status(429).json({ error: '요청이 너무 빠릅니다. 잠시 후 다시 시도해주세요.' });
      }

      let body;
      try {
        body = parseJsonBody(req);
      } catch {
        return res.status(400).json({ error: '올바른 JSON 요청 형식이 아닙니다.' });
      }

      const action = body.action;

      if (action === 'toggle_empathy') {
        const postId = String(body.postId || '').trim();
        if (!isValidUuid(postId)) {
          return res.status(400).json({ error: '올바른 게시글 ID 형식이 아닙니다.' });
        }
        const voterHash = getClientIpHash(req, 'empathy');
        const rpcRes = await sbFetch(cfg, 'rpc/toggle_post_empathy', {
          method: 'POST',
          body: JSON.stringify({ p_post_id: postId, p_device_hash: voterHash })
        });
        if (!rpcRes.ok) {
          return res.status(502).json({ error: '공감 처리에 실패했습니다.' });
        }
        const rpcRows = await rpcRes.json();
        const row = Array.isArray(rpcRows) ? rpcRows[0] : rpcRows;
        if (!row) {
          return res.status(404).json({ error: '존재하지 않거나 숨김 처리된 게시글입니다.' });
        }
        return res.status(200).json({ ok: true, liked: Boolean(row.liked), likes: Number(row.empathy_count) });
      }

      if (action === 'report') {
        const postId = String(body.postId || '').trim();
        if (!isValidUuid(postId)) {
          return res.status(400).json({ error: '올바른 게시글 ID 형식이 아닙니다.' });
        }
        const reason = normalizeReason(body.reason);
        const reporterHmac = getClientIpHash(req, 'report');
        const rpcRes = await sbFetch(cfg, 'rpc/report_post', {
          method: 'POST',
          body: JSON.stringify({ p_post_id: postId, p_reporter_hmac: reporterHmac, p_reason: reason })
        });
        if (!rpcRes.ok) {
          return res.status(502).json({ error: '신고 처리에 실패했습니다.' });
        }
        const rpcRows = await rpcRes.json();
        const row = Array.isArray(rpcRows) ? rpcRows[0] : rpcRows;
        if (!row) {
          return res.status(404).json({ error: '존재하지 않거나 숨김 처리된 게시글입니다.' });
        }
        return res.status(200).json({
          ok: true,
          reported: true,
          duplicate: Boolean(row.already_reported),
          hidden: Boolean(row.auto_hidden),
          autoHidden: Boolean(row.auto_hidden),
          reportCount: Number(row.report_count || 0)
        });
      }

      if (action === 'report_comment') {
        const commentId = String(body.commentId || '').trim();
        if (!isValidUuid(commentId)) {
          return res.status(400).json({ error: '올바른 댓글 ID 형식이 아닙니다.' });
        }
        const reason = normalizeReason(body.reason);
        const reporterHmac = getClientIpHash(req, 'report-comment');
        const rpcRes = await sbFetch(cfg, 'rpc/report_comment', {
          method: 'POST',
          body: JSON.stringify({ p_comment_id: commentId, p_reporter_hmac: reporterHmac, p_reason: reason })
        });
        if (!rpcRes.ok) {
          return res.status(502).json({ error: '댓글 신고 처리에 실패했습니다.' });
        }
        const rpcRows = await rpcRes.json();
        const row = Array.isArray(rpcRows) ? rpcRows[0] : rpcRows;
        if (!row) {
          return res.status(404).json({ error: '존재하지 않는 댓글입니다.' });
        }
        return res.status(200).json({
          ok: true,
          reported: true,
          duplicate: Boolean(row.already_reported),
          reportCount: Number(row.report_count || 0)
        });
      }

      return res.status(400).json({ error: '지원하지 않는 PATCH 동작입니다.' });
    }

    return res.status(405).json({ error: 'GET, POST, PATCH 요청만 지원합니다.' });
  } catch (err) {
    if (err?.name === 'AbortError') {
      return res.status(504).json({ error: '커뮤니티 서버 응답 시간이 초과되었습니다.' });
    }
    return res.status(500).json({ error: '커뮤니티 처리 중 일시적인 오류가 발생했습니다.' });
  }
};
