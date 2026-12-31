-- PromptForge AI Studio - Supabase schema, triggers, and row-level security.
-- Run this in the Supabase SQL Editor, or apply it as a migration.
-- Auth users live in auth.users (Supabase Auth). App data lives in public.profiles and public.projects.

-- ---------------------------------------------------------------------------
-- Tables
-- ---------------------------------------------------------------------------

create table if not exists public.profiles (
  id uuid primary key references auth.users (id) on delete cascade,
  email text not null,
  name text not null default '',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.projects (
  id text primary key,
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  title text not null check (char_length(title) between 1 and 120),
  settings jsonb not null default '{}'::jsonb,
  blueprint jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists projects_user_id_updated_at_idx
  on public.projects (user_id, updated_at desc);

-- Saved project snapshots for version history, restore, and undo.
-- A snapshot holds the title, settings, and blueprint, so restoring it never leaves
-- old prompts beside new settings.
create table if not exists public.project_versions (
  id text primary key,
  project_id text not null references public.projects (id) on delete cascade,
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  title text not null default '' check (char_length(title) <= 120),
  settings jsonb not null default '{}'::jsonb,
  blueprint jsonb not null,
  kind text not null default 'manual' check (kind in ('initial', 'manual', 'before_rewrite', 'before_restore', 'before_undo')),
  label text not null default '' check (char_length(label) <= 160),
  created_at timestamptz not null default now()
);

create index if not exists project_versions_project_id_created_at_idx
  on public.project_versions (project_id, created_at desc);

-- One generated key image per scene. The image bytes live in the private Supabase
-- Storage bucket "storyboard-frames" under <user id>/<project id>/<frame id>.<ext>.
create table if not exists public.project_frames (
  id text primary key,
  project_id text not null references public.projects (id) on delete cascade,
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  scene_id text not null,
  storage_path text not null,
  prompt text not null,
  aspect_ratio text not null default '16:9',
  model text not null default '',
  mime_type text not null default 'image/jpeg',
  credit text not null default '',
  created_at timestamptz not null default now(),
  unique (project_id, scene_id)
);

-- Older installs may not have the Pexels credit column yet.
alter table public.project_frames add column if not exists credit text not null default '';

create index if not exists project_frames_project_id_created_at_idx
  on public.project_frames (project_id, created_at desc);

-- One generated video clip per scene, made from that scene's key frame. The video
-- bytes live in the private Supabase Storage bucket "storyboard-clips" under
-- <user id>/<project id>/<clip id>.<ext>.
create table if not exists public.project_clips (
  id text primary key,
  project_id text not null references public.projects (id) on delete cascade,
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  scene_id text not null,
  frame_id text not null default '',
  storage_path text not null,
  prompt text not null,
  aspect_ratio text not null default '16:9',
  duration_sec integer not null default 5 check (duration_sec between 1 and 60),
  resolution text not null default '720p',
  model text not null default '',
  mime_type text not null default 'video/mp4',
  credit text not null default '',
  created_at timestamptz not null default now(),
  unique (project_id, scene_id)
);

-- Older installs may not have the Pexels credit column yet.
alter table public.project_clips add column if not exists credit text not null default '';

create index if not exists project_clips_project_id_created_at_idx
  on public.project_clips (project_id, created_at desc);

-- Background clip generation jobs. A job row lets the page poll progress after
-- a refresh, and lets a failed or stale job refund the reserved clip usage once.
create table if not exists public.clip_jobs (
  id text primary key,
  project_id text not null references public.projects (id) on delete cascade,
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  scene_id text not null,
  status text not null default 'queued' check (status in ('queued', 'running', 'succeeded', 'failed')),
  error text not null default '',
  clip_id text not null default '',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  finished_at timestamptz
);

create index if not exists clip_jobs_project_id_created_at_idx
  on public.clip_jobs (project_id, created_at desc);

-- One active clip job per project at a time (the Storyboard UI makes one clip at a time).
create unique index if not exists clip_jobs_active_project_idx
  on public.clip_jobs (project_id) where status in ('queued', 'running');

-- Short-lived request counters for shared rate limits. Expired rows are removed
-- by public.consume_rate_limit() on each call.
create table if not exists public.rate_limits (
  key text primary key,
  count integer not null default 0 check (count >= 0),
  reset_at timestamptz not null
);

create index if not exists rate_limits_reset_at_idx
  on public.rate_limits (reset_at);

-- ---------------------------------------------------------------------------
-- Triggers
-- ---------------------------------------------------------------------------

-- Keep updated_at current on every update.
create or replace function public.set_updated_at()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

drop trigger if exists profiles_set_updated_at on public.profiles;
create trigger profiles_set_updated_at
  before update on public.profiles
  for each row execute function public.set_updated_at();

drop trigger if exists projects_set_updated_at on public.projects;
create trigger projects_set_updated_at
  before update on public.projects
  for each row execute function public.set_updated_at();

drop trigger if exists clip_jobs_set_updated_at on public.clip_jobs;
create trigger clip_jobs_set_updated_at
  before update on public.clip_jobs
  for each row execute function public.set_updated_at();

-- Create a profile row for each new Auth user. The display name comes from the
-- "name" field passed to supabase.auth.signUp, with the email prefix as a fallback.
create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  insert into public.profiles (id, email, name)
  values (
    new.id,
    coalesce(new.email, ''),
    coalesce(
      nullif(trim(new.raw_user_meta_data ->> 'name'), ''),
      split_part(coalesce(new.email, ''), '@', 1)
    )
  )
  on conflict (id) do nothing;
  return new;
end;
$$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();

-- Trigger functions are not API endpoints. Only the triggers call them.
revoke all on function public.handle_new_user() from public, anon, authenticated;
revoke all on function public.set_updated_at() from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- Shared rate limiting
-- ---------------------------------------------------------------------------

-- Atomically increments one request counter and returns whether the request is
-- allowed. It removes expired rows so the table stays small. Only the server's
-- service role may call this function; clients cannot read or write the table.
create or replace function public.consume_rate_limit(
  p_key text,
  p_limit integer,
  p_window_ms integer
)
returns table (allowed boolean, remaining integer, window_reset_at timestamptz)
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_now timestamptz := now();
  v_reset_at timestamptz := v_now + (greatest(p_window_ms, 1) * interval '1 millisecond');
  v_count integer;
  v_reset timestamptz;
begin
  if p_key is null or p_key = '' or p_limit < 1 then
    return query select false, 0, v_now;
    return;
  end if;

  delete from public.rate_limits where reset_at <= v_now;

  insert into public.rate_limits as rl (key, count, reset_at)
  values (p_key, 1, v_reset_at)
  on conflict (key) do update
    set count = case when rl.reset_at <= v_now then 1 else rl.count + 1 end,
        reset_at = case when rl.reset_at <= v_now then excluded.reset_at else rl.reset_at end
  returning rl.count, rl.reset_at into v_count, v_reset;

  return query select v_count <= p_limit, greatest(p_limit - v_count, 0), v_reset;
end;
$$;

revoke all on function public.consume_rate_limit(text, integer, integer) from public, anon, authenticated;
grant execute on function public.consume_rate_limit(text, integer, integer) to service_role;

-- ---------------------------------------------------------------------------
-- Table privileges
-- ---------------------------------------------------------------------------

-- Signed-out visitors get nothing. Signed-in users get table access, limited
-- to their own rows by the policies below.
revoke all on table public.profiles from anon, authenticated;
revoke all on table public.projects from anon, authenticated;
revoke all on table public.project_versions from anon, authenticated;
revoke all on table public.project_frames from anon, authenticated;
revoke all on table public.project_clips from anon, authenticated;
revoke all on table public.clip_jobs from anon, authenticated;
revoke all on table public.rate_limits from anon, authenticated;
grant select, insert, update on table public.profiles to authenticated;
grant select, insert, update, delete on table public.projects to authenticated;
grant select, insert, delete on table public.project_versions to authenticated;
grant select, insert, update, delete on table public.project_frames to authenticated;
grant select, insert, update, delete on table public.project_clips to authenticated;
grant select, insert, update, delete on table public.clip_jobs to authenticated;

-- ---------------------------------------------------------------------------
-- Row-level security
-- ---------------------------------------------------------------------------

alter table public.profiles enable row level security;
alter table public.projects enable row level security;
alter table public.project_versions enable row level security;
alter table public.project_frames enable row level security;
alter table public.project_clips enable row level security;
alter table public.clip_jobs enable row level security;
alter table public.rate_limits enable row level security;

-- Profiles: a user can read, create, and update only their own profile row.
drop policy if exists "Users can read their own profile" on public.profiles;
create policy "Users can read their own profile"
  on public.profiles for select
  to authenticated
  using ((select auth.uid()) = id);

drop policy if exists "Users can insert their own profile" on public.profiles;
create policy "Users can insert their own profile"
  on public.profiles for insert
  to authenticated
  with check ((select auth.uid()) = id);

drop policy if exists "Users can update their own profile" on public.profiles;
create policy "Users can update their own profile"
  on public.profiles for update
  to authenticated
  using ((select auth.uid()) = id)
  with check ((select auth.uid()) = id);

-- Projects: a user can read, create, update, and delete only their own projects.
drop policy if exists "Users can read their own projects" on public.projects;
create policy "Users can read their own projects"
  on public.projects for select
  to authenticated
  using ((select auth.uid()) = user_id);

drop policy if exists "Users can create their own projects" on public.projects;
create policy "Users can create their own projects"
  on public.projects for insert
  to authenticated
  with check ((select auth.uid()) = user_id);

drop policy if exists "Users can update their own projects" on public.projects;
create policy "Users can update their own projects"
  on public.projects for update
  to authenticated
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);

drop policy if exists "Users can delete their own projects" on public.projects;
create policy "Users can delete their own projects"
  on public.projects for delete
  to authenticated
  using ((select auth.uid()) = user_id);

-- Versions: a user can read, create, and delete versions only for their own projects.
drop policy if exists "Users can read versions of their own projects" on public.project_versions;
create policy "Users can read versions of their own projects"
  on public.project_versions for select
  to authenticated
  using (
    (select auth.uid()) = user_id
    and exists (
      select 1 from public.projects p
      where p.id = project_id and p.user_id = (select auth.uid())
    )
  );

drop policy if exists "Users can create versions for their own projects" on public.project_versions;
create policy "Users can create versions for their own projects"
  on public.project_versions for insert
  to authenticated
  with check (
    (select auth.uid()) = user_id
    and exists (
      select 1 from public.projects p
      where p.id = project_id and p.user_id = (select auth.uid())
    )
  );

drop policy if exists "Users can delete versions of their own projects" on public.project_versions;
create policy "Users can delete versions of their own projects"
  on public.project_versions for delete
  to authenticated
  using (
    (select auth.uid()) = user_id
    and exists (
      select 1 from public.projects p
      where p.id = project_id and p.user_id = (select auth.uid())
    )
  );

-- Frames: a user can read, create, update, and delete frames only for their own projects.
drop policy if exists "Users can read frames of their own projects" on public.project_frames;
create policy "Users can read frames of their own projects"
  on public.project_frames for select
  to authenticated
  using (
    (select auth.uid()) = user_id
    and exists (
      select 1 from public.projects p
      where p.id = project_id and p.user_id = (select auth.uid())
    )
  );

drop policy if exists "Users can create frames for their own projects" on public.project_frames;
create policy "Users can create frames for their own projects"
  on public.project_frames for insert
  to authenticated
  with check (
    (select auth.uid()) = user_id
    and exists (
      select 1 from public.projects p
      where p.id = project_id and p.user_id = (select auth.uid())
    )
  );

drop policy if exists "Users can update frames of their own projects" on public.project_frames;
create policy "Users can update frames of their own projects"
  on public.project_frames for update
  to authenticated
  using (
    (select auth.uid()) = user_id
    and exists (
      select 1 from public.projects p
      where p.id = project_id and p.user_id = (select auth.uid())
    )
  )
  with check (
    (select auth.uid()) = user_id
    and exists (
      select 1 from public.projects p
      where p.id = project_id and p.user_id = (select auth.uid())
    )
  );

drop policy if exists "Users can delete frames of their own projects" on public.project_frames;
create policy "Users can delete frames of their own projects"
  on public.project_frames for delete
  to authenticated
  using (
    (select auth.uid()) = user_id
    and exists (
      select 1 from public.projects p
      where p.id = project_id and p.user_id = (select auth.uid())
    )
  );

-- Clips: a user can read, create, update, and delete clips only for their own projects.
drop policy if exists "Users can read clips of their own projects" on public.project_clips;
create policy "Users can read clips of their own projects"
  on public.project_clips for select
  to authenticated
  using (
    (select auth.uid()) = user_id
    and exists (
      select 1 from public.projects p
      where p.id = project_id and p.user_id = (select auth.uid())
    )
  );

drop policy if exists "Users can create clips for their own projects" on public.project_clips;
create policy "Users can create clips for their own projects"
  on public.project_clips for insert
  to authenticated
  with check (
    (select auth.uid()) = user_id
    and exists (
      select 1 from public.projects p
      where p.id = project_id and p.user_id = (select auth.uid())
    )
  );

drop policy if exists "Users can update clips of their own projects" on public.project_clips;
create policy "Users can update clips of their own projects"
  on public.project_clips for update
  to authenticated
  using (
    (select auth.uid()) = user_id
    and exists (
      select 1 from public.projects p
      where p.id = project_id and p.user_id = (select auth.uid())
    )
  )
  with check (
    (select auth.uid()) = user_id
    and exists (
      select 1 from public.projects p
      where p.id = project_id and p.user_id = (select auth.uid())
    )
  );

drop policy if exists "Users can delete clips of their own projects" on public.project_clips;
create policy "Users can delete clips of their own projects"
  on public.project_clips for delete
  to authenticated
  using (
    (select auth.uid()) = user_id
    and exists (
      select 1 from public.projects p
      where p.id = project_id and p.user_id = (select auth.uid())
    )
  );

-- Clip jobs: a user can read, create, update, and delete jobs only for their own projects.
drop policy if exists "Users can read clip jobs of their own projects" on public.clip_jobs;
create policy "Users can read clip jobs of their own projects"
  on public.clip_jobs for select
  to authenticated
  using (
    (select auth.uid()) = user_id
    and exists (
      select 1 from public.projects p
      where p.id = project_id and p.user_id = (select auth.uid())
    )
  );

drop policy if exists "Users can create clip jobs for their own projects" on public.clip_jobs;
create policy "Users can create clip jobs for their own projects"
  on public.clip_jobs for insert
  to authenticated
  with check (
    (select auth.uid()) = user_id
    and exists (
      select 1 from public.projects p
      where p.id = project_id and p.user_id = (select auth.uid())
    )
  );

drop policy if exists "Users can update clip jobs of their own projects" on public.clip_jobs;
create policy "Users can update clip jobs of their own projects"
  on public.clip_jobs for update
  to authenticated
  using (
    (select auth.uid()) = user_id
    and exists (
      select 1 from public.projects p
      where p.id = project_id and p.user_id = (select auth.uid())
    )
  )
  with check (
    (select auth.uid()) = user_id
    and exists (
      select 1 from public.projects p
      where p.id = project_id and p.user_id = (select auth.uid())
    )
  );

drop policy if exists "Users can delete clip jobs of their own projects" on public.clip_jobs;
create policy "Users can delete clip jobs of their own projects"
  on public.clip_jobs for delete
  to authenticated
  using (
    (select auth.uid()) = user_id
    and exists (
      select 1 from public.projects p
      where p.id = project_id and p.user_id = (select auth.uid())
    )
  );

-- ---------------------------------------------------------------------------
-- Storage: private buckets for storyboard frame images and video clips
-- ---------------------------------------------------------------------------

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('storyboard-frames', 'storyboard-frames', false, 10485760, array['image/jpeg', 'image/png', 'image/webp'])
on conflict (id) do nothing;

-- A user can read, upload, replace, and delete only objects in their own folder.
drop policy if exists "Users can read their own storyboard frames" on storage.objects;
create policy "Users can read their own storyboard frames"
  on storage.objects for select
  to authenticated
  using (
    bucket_id = 'storyboard-frames'
    and (storage.foldername(name))[1] = (select auth.uid())::text
  );

drop policy if exists "Users can upload their own storyboard frames" on storage.objects;
create policy "Users can upload their own storyboard frames"
  on storage.objects for insert
  to authenticated
  with check (
    bucket_id = 'storyboard-frames'
    and (storage.foldername(name))[1] = (select auth.uid())::text
  );

drop policy if exists "Users can update their own storyboard frames" on storage.objects;
create policy "Users can update their own storyboard frames"
  on storage.objects for update
  to authenticated
  using (
    bucket_id = 'storyboard-frames'
    and (storage.foldername(name))[1] = (select auth.uid())::text
  )
  with check (
    bucket_id = 'storyboard-frames'
    and (storage.foldername(name))[1] = (select auth.uid())::text
  );

drop policy if exists "Users can delete their own storyboard frames" on storage.objects;
create policy "Users can delete their own storyboard frames"
  on storage.objects for delete
  to authenticated
  using (
    bucket_id = 'storyboard-frames'
    and (storage.foldername(name))[1] = (select auth.uid())::text
  );

-- Private bucket for generated video clips.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('storyboard-clips', 'storyboard-clips', false, 52428800, array['video/mp4', 'video/webm'])
on conflict (id) do nothing;

drop policy if exists "Users can read their own storyboard clips" on storage.objects;
create policy "Users can read their own storyboard clips"
  on storage.objects for select
  to authenticated
  using (
    bucket_id = 'storyboard-clips'
    and (storage.foldername(name))[1] = (select auth.uid())::text
  );

drop policy if exists "Users can upload their own storyboard clips" on storage.objects;
create policy "Users can upload their own storyboard clips"
  on storage.objects for insert
  to authenticated
  with check (
    bucket_id = 'storyboard-clips'
    and (storage.foldername(name))[1] = (select auth.uid())::text
  );

drop policy if exists "Users can update their own storyboard clips" on storage.objects;
create policy "Users can update their own storyboard clips"
  on storage.objects for update
  to authenticated
  using (
    bucket_id = 'storyboard-clips'
    and (storage.foldername(name))[1] = (select auth.uid())::text
  )
  with check (
    bucket_id = 'storyboard-clips'
    and (storage.foldername(name))[1] = (select auth.uid())::text
  );

drop policy if exists "Users can delete their own storyboard clips" on storage.objects;
create policy "Users can delete their own storyboard clips"
  on storage.objects for delete
  to authenticated
  using (
    bucket_id = 'storyboard-clips'
    and (storage.foldername(name))[1] = (select auth.uid())::text
  );

-- ---------------------------------------------------------------------------
-- Plans, billing, and monthly usage limits
-- ---------------------------------------------------------------------------

-- Monthly generation limits for each plan. Limits shown in src/lib/plans.ts must match.
create table if not exists public.plan_limits (
  plan text not null check (plan in ('free', 'pro', 'studio')),
  feature text not null check (feature in ('blueprint', 'frame', 'clip')),
  monthly_limit integer not null check (monthly_limit >= 0),
  primary key (plan, feature)
);

-- Older installs may still have the two-feature check constraint. Replace it so clips fit.
alter table public.plan_limits drop constraint if exists plan_limits_feature_check;
alter table public.plan_limits
  add constraint plan_limits_feature_check check (feature in ('blueprint', 'frame', 'clip'));

insert into public.plan_limits (plan, feature, monthly_limit) values
  ('free', 'blueprint', 5),
  ('free', 'frame', 5),
  ('free', 'clip', 2),
  ('pro', 'blueprint', 50),
  ('pro', 'frame', 200),
  ('pro', 'clip', 50),
  ('studio', 'blueprint', 200),
  ('studio', 'frame', 1000),
  ('studio', 'clip', 200)
on conflict (plan, feature) do nothing;

-- One row per user with a paid plan or a Stripe customer id. Updated only by the
-- Stripe webhook (server-side, service role). Missing row means the Free plan.
create table if not exists public.user_plans (
  user_id uuid primary key references auth.users (id) on delete cascade,
  plan text not null default 'free' check (plan in ('free', 'pro', 'studio')),
  stripe_customer_id text unique,
  stripe_subscription_id text,
  subscription_status text not null default '',
  current_period_end timestamptz,
  last_stripe_event_created bigint not null default 0,
  last_stripe_event_id text not null default '',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- Older installs may not have the Stripe event ordering columns yet.
alter table public.user_plans add column if not exists last_stripe_event_created bigint not null default 0;
alter table public.user_plans add column if not exists last_stripe_event_id text not null default '';

create index if not exists user_plans_stripe_subscription_id_idx
  on public.user_plans (stripe_subscription_id)
  where stripe_subscription_id is not null;

-- Every handled Stripe webhook event is saved once by id, so Stripe retries do not
-- apply the same event twice.
create table if not exists public.stripe_events (
  id text primary key,
  type text not null default '',
  created bigint not null default 0,
  processed_at timestamptz not null default now()
);

-- One counter row per user, feature, and UTC month.
create table if not exists public.usage_counters (
  user_id uuid not null references auth.users (id) on delete cascade,
  feature text not null check (feature in ('blueprint', 'frame', 'clip')),
  period_start date not null,
  count integer not null default 0 check (count >= 0),
  updated_at timestamptz not null default now(),
  primary key (user_id, feature, period_start)
);

-- Older installs may still have the two-feature check constraint. Replace it so clips fit.
alter table public.usage_counters drop constraint if exists usage_counters_feature_check;
alter table public.usage_counters
  add constraint usage_counters_feature_check check (feature in ('blueprint', 'frame', 'clip'));

drop trigger if exists user_plans_set_updated_at on public.user_plans;
create trigger user_plans_set_updated_at
  before update on public.user_plans
  for each row execute function public.set_updated_at();

drop trigger if exists usage_counters_set_updated_at on public.usage_counters;
create trigger usage_counters_set_updated_at
  before update on public.usage_counters
  for each row execute function public.set_updated_at();

-- Atomically reserves one generation for the signed-in user. The plan and limit
-- come from the tables above, so a client cannot raise its own limit.
create or replace function public.consume_usage(p_feature text)
returns table (allowed boolean, used integer, limit_value integer, period_day date)
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user uuid := auth.uid();
  v_plan text := 'free';
  v_limit integer := 0;
  v_period date := (date_trunc('month', now() at time zone 'utc'))::date;
  v_count integer;
  v_attempt integer;
begin
  if v_user is null or p_feature not in ('blueprint', 'frame', 'clip') then
    return query select false, 0, 0, v_period;
    return;
  end if;

  select coalesce(up.plan, 'free') into v_plan
    from public.user_plans up where up.user_id = v_user;
  if v_plan is null then
    v_plan := 'free';
  end if;

  select coalesce(pl.monthly_limit, 0) into v_limit
    from public.plan_limits pl where pl.plan = v_plan and pl.feature = p_feature;
  if v_limit is null then
    v_limit := 0;
  end if;

  -- Make sure the row exists, then lock it. A concurrent first request can
  -- insert the same row, so try twice before giving up with a safe "no".
  for v_attempt in 1..2 loop
    insert into public.usage_counters (user_id, feature, period_start, count)
      values (v_user, p_feature, v_period, 0)
      on conflict (user_id, feature, period_start) do nothing;

    select uc.count into v_count
      from public.usage_counters uc
      where uc.user_id = v_user and uc.feature = p_feature and uc.period_start = v_period
      for update;

    exit when v_count is not null;
  end loop;

  if v_count is null then
    return query select false, 0, v_limit, v_period;
    return;
  end if;

  if v_count >= v_limit then
    return query select false, v_count, v_limit, v_period;
    return;
  end if;

  update public.usage_counters uc
    set count = uc.count + 1
    where uc.user_id = v_user and uc.feature = p_feature and uc.period_start = v_period
    returning uc.count into v_count;

  return query select true, v_count, v_limit, v_period;
end;
$$;

-- Gives one reserved generation back when the provider fails and nothing was made.
create or replace function public.refund_usage(p_feature text)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user uuid := auth.uid();
  v_period date := (date_trunc('month', now() at time zone 'utc'))::date;
  v_count integer := 0;
begin
  if v_user is null or p_feature not in ('blueprint', 'frame', 'clip') then
    return 0;
  end if;
  update public.usage_counters uc
    set count = greatest(uc.count - 1, 0)
    where uc.user_id = v_user and uc.feature = p_feature and uc.period_start = v_period
    returning uc.count into v_count;
  return coalesce(v_count, 0);
end;
$$;

revoke all on function public.consume_usage(text) from public, anon, authenticated;
grant execute on function public.consume_usage(text) to authenticated;
revoke all on function public.refund_usage(text) from public, anon, authenticated;
grant execute on function public.refund_usage(text) to authenticated;

-- One counter row per user, project, feature, and UTC month, so a project page can
-- show the units that project spent this month. Older installs can run this block
-- alone. Generation still works without these rows; only the per-project count is off.
create table if not exists public.project_usage_counters (
  user_id uuid not null references auth.users (id) on delete cascade,
  project_id text not null,
  feature text not null check (feature in ('blueprint', 'frame', 'clip')),
  period_start date not null,
  count integer not null default 0 check (count >= 0),
  updated_at timestamptz not null default now(),
  primary key (user_id, project_id, feature, period_start)
);

drop trigger if exists project_usage_counters_set_updated_at on public.project_usage_counters;
create trigger project_usage_counters_set_updated_at
  before update on public.project_usage_counters
  for each row execute function public.set_updated_at();

-- Adds one spent unit to a project. Called by the server after consume_usage allows it.
create or replace function public.consume_project_usage(p_project_id text, p_feature text)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user uuid := auth.uid();
  v_period date := (date_trunc('month', now() at time zone 'utc'))::date;
  v_count integer;
begin
  if v_user is null or coalesce(p_project_id, '') = '' or p_feature not in ('blueprint', 'frame', 'clip') then
    return 0;
  end if;
  insert into public.project_usage_counters (user_id, project_id, feature, period_start, count)
    values (v_user, p_project_id, p_feature, v_period, 1)
    on conflict (user_id, project_id, feature, period_start) do update
      set count = public.project_usage_counters.count + 1
    returning count into v_count;
  return coalesce(v_count, 0);
end;
$$;

-- Gives one unit back to a project when a generation fails and nothing was made.
-- A row that reaches zero is removed, so a failed first spend leaves no row behind
-- (for example, a blueprint that failed before its project row was created).
create or replace function public.refund_project_usage(p_project_id text, p_feature text)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user uuid := auth.uid();
  v_period date := (date_trunc('month', now() at time zone 'utc'))::date;
  v_count integer;
begin
  if v_user is null or coalesce(p_project_id, '') = '' or p_feature not in ('blueprint', 'frame', 'clip') then
    return 0;
  end if;
  update public.project_usage_counters
    set count = count - 1
    where user_id = v_user and project_id = p_project_id and feature = p_feature
      and period_start = v_period and count > 0
    returning count into v_count;
  if coalesce(v_count, 0) = 0 then
    delete from public.project_usage_counters
      where user_id = v_user and project_id = p_project_id and feature = p_feature
        and period_start = v_period and count = 0;
  end if;
  return coalesce(v_count, 0);
end;
$$;

revoke all on function public.consume_project_usage(text, text) from public, anon, authenticated;
grant execute on function public.consume_project_usage(text, text) to authenticated;
revoke all on function public.refund_project_usage(text, text) from public, anon, authenticated;
grant execute on function public.refund_project_usage(text, text) to authenticated;

revoke all on table public.project_usage_counters from anon, authenticated;
grant select on table public.project_usage_counters to authenticated;
grant all on table public.project_usage_counters to service_role;

alter table public.project_usage_counters enable row level security;

drop policy if exists "Users can read their own project usage" on public.project_usage_counters;
create policy "Users can read their own project usage"
  on public.project_usage_counters for select
  to authenticated
  using ((select auth.uid()) = user_id);

-- Removes a project's monthly counters when the project is deleted. A foreign key
-- is not used because a new project's blueprint unit is counted before its row exists.
create or replace function public.delete_project_usage_counters()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  delete from public.project_usage_counters
    where user_id = old.user_id and project_id = old.id;
  return old;
end;
$$;

drop trigger if exists projects_delete_usage_counters on public.projects;
create trigger projects_delete_usage_counters
  after delete on public.projects
  for each row execute function public.delete_project_usage_counters();

-- Applies one Stripe webhook event to user_plans in one transaction.
-- - A repeated event id returns duplicate = true and changes nothing.
-- - An event older than the newest applied event returns reason = 'stale'.
-- - An event from another subscription cannot change an active paid plan.
create or replace function public.apply_stripe_event(
  p_event_id text,
  p_event_type text,
  p_event_created bigint,
  p_user_id uuid,
  p_plan text,
  p_status text,
  p_subscription_id text,
  p_customer_id text,
  p_period_end timestamptz
)
returns table (applied boolean, duplicate boolean, reason text)
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_inserted text;
  v_row public.user_plans%rowtype;
  v_created bigint := coalesce(p_event_created, 0);
  v_event_id text := coalesce(p_event_id, '');
  v_subscription text := coalesce(p_subscription_id, '');
begin
  if v_event_id = '' then
    return query select false, false, 'no_event';
    return;
  end if;

  insert into public.stripe_events (id, type, created)
    values (v_event_id, coalesce(p_event_type, ''), v_created)
    on conflict (id) do nothing
    returning id into v_inserted;
  if v_inserted is null then
    return query select false, true, 'duplicate';
    return;
  end if;

  if p_user_id is null then
    return query select false, false, 'ignored';
    return;
  end if;

  insert into public.user_plans (user_id) values (p_user_id)
    on conflict (user_id) do nothing;
  select * into v_row from public.user_plans where user_id = p_user_id for update;

  if v_row.last_stripe_event_created > v_created
     or (v_row.last_stripe_event_created = v_created and v_row.last_stripe_event_id >= v_event_id) then
    return query select false, false, 'stale';
    return;
  end if;

  if v_row.plan in ('pro', 'studio')
     and coalesce(v_row.stripe_subscription_id, '') <> ''
     and v_subscription <> ''
     and v_row.stripe_subscription_id <> v_subscription then
    return query select false, false, 'other_subscription';
    return;
  end if;

  update public.user_plans
    set plan = coalesce(p_plan, v_row.plan),
        subscription_status = coalesce(p_status, v_row.subscription_status),
        stripe_subscription_id = case when v_subscription <> '' then v_subscription else v_row.stripe_subscription_id end,
        stripe_customer_id = coalesce(nullif(p_customer_id, ''), v_row.stripe_customer_id),
        current_period_end = coalesce(p_period_end, v_row.current_period_end),
        last_stripe_event_created = v_created,
        last_stripe_event_id = v_event_id
    where user_id = p_user_id;

  return query select true, false, 'applied';
end;
$$;

revoke all on function public.apply_stripe_event(text, text, bigint, uuid, text, text, text, text, timestamptz) from public, anon, authenticated;
grant execute on function public.apply_stripe_event(text, text, bigint, uuid, text, text, text, text, timestamptz) to service_role;

revoke all on table public.plan_limits from anon, authenticated;
revoke all on table public.user_plans from anon, authenticated;
revoke all on table public.usage_counters from anon, authenticated;
revoke all on table public.stripe_events from anon, authenticated;
grant select on table public.plan_limits to authenticated;
grant select on table public.user_plans to authenticated;
grant select on table public.usage_counters to authenticated;
grant all on table public.plan_limits to service_role;
grant all on table public.user_plans to service_role;
grant all on table public.usage_counters to service_role;
grant all on table public.stripe_events to service_role;

alter table public.plan_limits enable row level security;
alter table public.user_plans enable row level security;
alter table public.usage_counters enable row level security;
alter table public.stripe_events enable row level security;

drop policy if exists "Signed-in users can read plan limits" on public.plan_limits;
create policy "Signed-in users can read plan limits"
  on public.plan_limits for select
  to authenticated
  using (true);

drop policy if exists "Users can read their own plan" on public.user_plans;
create policy "Users can read their own plan"
  on public.user_plans for select
  to authenticated
  using ((select auth.uid()) = user_id);

drop policy if exists "Users can read their own usage" on public.usage_counters;
create policy "Users can read their own usage"
  on public.usage_counters for select
  to authenticated
  using ((select auth.uid()) = user_id);
