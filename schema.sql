-- 짝랩 · 짝사랑연구소 — Supabase PostgreSQL 스키마 v3.1 (모더레이션·신고 사유·운영 검토 강화판)
-- Supabase SQL Editor에 그대로 복사해 실행하세요.

-- 1. 익명 게시글 테이블
create table if not exists public.posts (
  id uuid primary key default gen_random_uuid(),
  category text not null check (category in ('#카톡분석', '#고백고민', '#사주후기')),
  author_nickname text not null default '익명의 연구원' check (char_length(author_nickname) between 1 and 20),
  title text not null check (char_length(title) between 2 and 80),
  body text not null check (char_length(body) between 5 and 1000),
  empathy_count integer not null default 0 check (empathy_count >= 0),
  report_count integer not null default 0 check (report_count >= 0),
  is_hidden boolean not null default false,
  review_status text not null default 'active'
    check (review_status in ('active', 'pending_review', 'approved', 'removed')),
  created_at timestamptz not null default now()
);

-- 기존 v3 테이블 마이그레이션 호환
alter table public.posts
  add column if not exists review_status text not null default 'active';

create index if not exists idx_posts_visible_created
  on public.posts (is_hidden, created_at desc);
create index if not exists idx_posts_category_created
  on public.posts (category, created_at desc)
  where is_hidden = false;

-- 2. 댓글 테이블
create table if not exists public.comments (
  id uuid primary key default gen_random_uuid(),
  post_id uuid not null references public.posts(id) on delete cascade,
  author_nickname text not null default '익명' check (char_length(author_nickname) between 1 and 20),
  body text not null check (char_length(body) between 1 and 300),
  report_count integer not null default 0 check (report_count >= 0),
  created_at timestamptz not null default now()
);

alter table public.comments
  add column if not exists report_count integer not null default 0;

create index if not exists idx_comments_post_created
  on public.comments (post_id, created_at asc);

-- 3. 중복 공감 방지 테이블 (서버 IP HMAC 해시 + 게시글 조합 UNIQUE)
create table if not exists public.post_empathies (
  post_id uuid not null references public.posts(id) on delete cascade,
  device_hash text not null check (char_length(device_hash) between 8 and 128),
  created_at timestamptz not null default now(),
  primary key (post_id, device_hash)
);

-- 4. 중복 신고 방지 테이블 (사유 reason 저장)
create table if not exists public.post_reports (
  post_id uuid not null references public.posts(id) on delete cascade,
  reporter_hmac text not null check (char_length(reporter_hmac) between 8 and 128),
  reason text not null default 'other'
    check (reason in ('abuse', 'privacy', 'spam', 'stalking', 'other')),
  created_at timestamptz not null default now(),
  primary key (post_id, reporter_hmac)
);

alter table public.post_reports
  add column if not exists reason text not null default 'other';

-- 5. 댓글 중복 신고 방지 테이블
create table if not exists public.comment_reports (
  comment_id uuid not null references public.comments(id) on delete cascade,
  reporter_hmac text not null check (char_length(reporter_hmac) between 8 and 128),
  reason text not null default 'other'
    check (reason in ('abuse', 'privacy', 'spam', 'stalking', 'other')),
  created_at timestamptz not null default now(),
  primary key (comment_id, reporter_hmac)
);

-- 6. 짝사랑 전문가 1:1 상담 오픈 알림 대기열 (TBD)
create table if not exists public.expert_waitlist (
  id uuid primary key default gen_random_uuid(),
  expert_id text not null check (char_length(expert_id) between 1 and 30),
  email text not null check (char_length(email) between 5 and 160),
  note text not null default '' check (char_length(note) <= 200),
  created_at timestamptz not null default now(),
  unique (expert_id, email)
);

-- 7. 공개 조회 전용 뷰 (report_count/is_hidden/review_status 등 내부 컬럼 보호)
create or replace view public.public_posts_view as
  select id, category, author_nickname, title, body, empathy_count, created_at
  from public.posts
  where is_hidden = false;

-- 8. 운영자 검토 큐 뷰 (Supabase SQL Editor / Service Role 전용)
create or replace view public.moderation_queue_view as
  select
    p.id,
    p.category,
    p.author_nickname,
    p.title,
    p.body,
    p.report_count,
    p.is_hidden,
    p.review_status,
    p.created_at,
    coalesce(
      (select array_agg(distinct pr.reason) from public.post_reports pr where pr.post_id = p.id),
      '{}'::text[]
    ) as report_reasons
  from public.posts p
  where p.is_hidden = true or p.report_count > 0 or p.review_status = 'pending_review'
  order by p.report_count desc, p.created_at desc;

revoke all on public.moderation_queue_view from public, anon, authenticated;

-- 9. 신고 5회 이상 시 자동 숨김 & 검토 대기 상태 전환 트리거
create or replace function public.auto_hide_reported_post()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if new.report_count >= 5 and old.review_status <> 'approved' then
    new.is_hidden := true;
    new.review_status := 'pending_review';
  end if;
  return new;
end;
$$;

drop trigger if exists trg_auto_hide_reported_post on public.posts;
create trigger trg_auto_hide_reported_post
before update of report_count on public.posts
for each row
execute function public.auto_hide_reported_post();

-- 10. 원자적 공감 토글 RPC
create or replace function public.toggle_post_empathy(
  p_post_id uuid,
  p_device_hash text
)
returns table (liked boolean, empathy_count integer)
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_exists boolean;
  v_count integer;
begin
  if not exists (
    select 1 from public.posts p
    where p.id = p_post_id and p.is_hidden = false
    for update
  ) then
    return;
  end if;

  delete from public.post_empathies
  where post_id = p_post_id and device_hash = p_device_hash;
  v_exists := found;

  if v_exists then
    update public.posts
    set empathy_count = greatest(0, public.posts.empathy_count - 1)
    where id = p_post_id
    returning public.posts.empathy_count into v_count;
    return query select false, v_count;
  else
    insert into public.post_empathies (post_id, device_hash)
    values (p_post_id, p_device_hash)
    on conflict (post_id, device_hash) do nothing;

    if found then
      update public.posts
      set empathy_count = public.posts.empathy_count + 1
      where id = p_post_id
      returning public.posts.empathy_count into v_count;
    else
      select public.posts.empathy_count into v_count
      from public.posts where id = p_post_id;
    end if;

    return query select true, v_count;
  end if;
end;
$$;

-- 11. 원자적 게시글 신고 RPC (사유 reason 저장, IP HMAC당 1회)
create or replace function public.report_post(
  p_post_id uuid,
  p_reporter_hmac text,
  p_reason text default 'other'
)
returns table (already_reported boolean, report_count integer, auto_hidden boolean)
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_count integer;
  v_hidden boolean;
  v_reason text;
begin
  v_reason := case
    when p_reason in ('abuse', 'privacy', 'spam', 'stalking', 'other') then p_reason
    else 'other'
  end;

  if not exists (
    select 1 from public.posts p
    where p.id = p_post_id and p.is_hidden = false
    for update
  ) then
    return;
  end if;

  insert into public.post_reports (post_id, reporter_hmac, reason)
  values (p_post_id, p_reporter_hmac, v_reason)
  on conflict (post_id, reporter_hmac) do nothing;

  if found then
    update public.posts
    set report_count = public.posts.report_count + 1
    where id = p_post_id
    returning public.posts.report_count, public.posts.is_hidden into v_count, v_hidden;
    return query select false, v_count, v_hidden;
  else
    select public.posts.report_count, public.posts.is_hidden
    into v_count, v_hidden
    from public.posts where id = p_post_id;
    return query select true, v_count, v_hidden;
  end if;
end;
$$;

-- 12. 원자적 댓글 신고 RPC
create or replace function public.report_comment(
  p_comment_id uuid,
  p_reporter_hmac text,
  p_reason text default 'other'
)
returns table (already_reported boolean, report_count integer)
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_count integer;
  v_reason text;
begin
  v_reason := case
    when p_reason in ('abuse', 'privacy', 'spam', 'stalking', 'other') then p_reason
    else 'other'
  end;

  if not exists (
    select 1 from public.comments c
    where c.id = p_comment_id
    for update
  ) then
    return;
  end if;

  insert into public.comment_reports (comment_id, reporter_hmac, reason)
  values (p_comment_id, p_reporter_hmac, v_reason)
  on conflict (comment_id, reporter_hmac) do nothing;

  if found then
    update public.comments
    set report_count = public.comments.report_count + 1
    where id = p_comment_id
    returning public.comments.report_count into v_count;
    return query select false, v_count;
  else
    select public.comments.report_count
    into v_count
    from public.comments where id = p_comment_id;
    return query select true, v_count;
  end if;
end;
$$;

-- 13. RPC 실행 권한 제한 (Service Role 전용)
revoke all on function public.toggle_post_empathy(uuid, text) from public, anon, authenticated;
revoke all on function public.report_post(uuid, text, text) from public, anon, authenticated;
revoke all on function public.report_comment(uuid, text, text) from public, anon, authenticated;
grant execute on function public.toggle_post_empathy(uuid, text) to service_role;
grant execute on function public.report_post(uuid, text, text) to service_role;
grant execute on function public.report_comment(uuid, text, text) to service_role;

-- 14. Row Level Security (RLS) 활성화
alter table public.posts enable row level security;
alter table public.comments enable row level security;
alter table public.post_empathies enable row level security;
alter table public.post_reports enable row level security;
alter table public.comment_reports enable row level security;
alter table public.expert_waitlist enable row level security;

drop policy if exists "public_read_visible_posts" on public.posts;
create policy "public_read_visible_posts"
  on public.posts for select
  using (is_hidden = false);

drop policy if exists "public_read_comments" on public.comments;
create policy "public_read_comments"
  on public.comments for select
  using (
    exists (
      select 1 from public.posts p
      where p.id = comments.post_id and p.is_hidden = false
    )
  );
