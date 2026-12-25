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
  created_at timestamptz not null default now(),
  unique (project_id, scene_id)
);

create index if not exists project_frames_project_id_created_at_idx
  on public.project_frames (project_id, created_at desc);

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
revoke all on table public.rate_limits from anon, authenticated;
grant select, insert, update on table public.profiles to authenticated;
grant select, insert, update, delete on table public.projects to authenticated;
grant select, insert, delete on table public.project_versions to authenticated;
grant select, insert, update, delete on table public.project_frames to authenticated;

-- ---------------------------------------------------------------------------
-- Row-level security
-- ---------------------------------------------------------------------------

alter table public.profiles enable row level security;
alter table public.projects enable row level security;
alter table public.project_versions enable row level security;
alter table public.project_frames enable row level security;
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

-- ---------------------------------------------------------------------------
-- Storage: private bucket for storyboard frame images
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
