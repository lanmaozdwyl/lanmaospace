-- Lanmao Space 私人云端伴读音乐：建 user_ambient_tracks 元数据表 + ambient-tracks 私有存储桶。
-- 在 Supabase 后台的 SQL Editor 里粘贴并运行一次即可；支持重复运行，不删已有数据。
--
-- 配额与特例机制（在数据库触发器与 RPC 内强制核验）：
-- 1. 普通账号：单首上限 20 MB，最多 10 首，总容量上限 100 MB。
-- 2. 店主特例（UID: 664f60db-71ad-49b8-9229-744f16b1d19a）：单首上限 50 MB，最多 50 首，总容量上限 500 MB。
-- 3. 存储桶保持绝对私有（public = false），仅允许本人读写自己目录（<user_id>/...）下的音频文件。

create table if not exists public.user_ambient_tracks (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  title text not null check (char_length(btrim(title)) between 1 and 80),
  file_path text not null unique,
  mime_type text not null default 'audio/mpeg',
  size_bytes bigint not null check (size_bytes > 0),
  created_at timestamptz not null default now()
);

create index if not exists user_ambient_tracks_user_created_idx
  on public.user_ambient_tracks (user_id, created_at desc);

alter table public.user_ambient_tracks enable row level security;
revoke all privileges on public.user_ambient_tracks from anon, public;
grant select, insert, update, delete on public.user_ambient_tracks to authenticated;

drop policy if exists "user_ambient_tracks_owner" on public.user_ambient_tracks;
create policy "user_ambient_tracks_owner" on public.user_ambient_tracks
  for all to authenticated
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

-- 查询当前登录账号的云端伴读配额（前端仅用于展示和预校验，真正强制拦截在下方触发器）。
create or replace function public.ambient_track_quota()
returns table (
  is_owner boolean,
  max_tracks integer,
  max_file_bytes bigint,
  max_total_bytes bigint
)
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_owner boolean;
begin
  if v_uid is null then
    raise exception '请先登录后再查看云端伴读配额' using errcode = '42501';
  end if;
  v_owner := (v_uid = '664f60db-71ad-49b8-9229-744f16b1d19a'::uuid);
  if v_owner then
    return query select true, 50, 52428800::bigint, 524288000::bigint;
  else
    return query select false, 10, 20971520::bigint, 104857600::bigint;
  end if;
end;
$$;

revoke all on function public.ambient_track_quota() from public, anon;
grant execute on function public.ambient_track_quota() to authenticated;

-- 插入前强制校验路径归属与账号配额（含并发事务锁）。
create or replace function public.enforce_ambient_track_quota()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_owner boolean := (NEW.user_id = '664f60db-71ad-49b8-9229-744f16b1d19a'::uuid);
  v_max_tracks integer := case when v_owner then 50 else 10 end;
  v_max_file bigint := case when v_owner then 52428800 else 20971520 end;
  v_max_total bigint := case when v_owner then 524288000 else 104857600 end;
  v_count integer;
  v_total bigint;
begin
  if NEW.file_path is null or NEW.file_path not like (NEW.user_id::text || '/%') then
    raise exception '音频存储路径必须归属本人目录' using errcode = '22023';
  end if;

  perform pg_advisory_xact_lock(hashtext('ambient_quota:' || NEW.user_id::text));

  if NEW.size_bytes > v_max_file then
    raise exception '单个音频超过当前账号上限（%）',
      case when v_owner then '50 MB' else '20 MB' end
      using errcode = '22023';
  end if;

  select count(*)::integer, coalesce(sum(size_bytes), 0)::bigint
    into v_count, v_total
    from public.user_ambient_tracks
   where user_id = NEW.user_id;

  if v_count + 1 > v_max_tracks then
    raise exception '云端曲目数量已达当前账号上限（% 首）', v_max_tracks
      using errcode = '22023';
  end if;

  if v_total + NEW.size_bytes > v_max_total then
    raise exception '云端曲库总容量已达当前账号上限（%）',
      case when v_owner then '500 MB' else '100 MB' end
      using errcode = '22023';
  end if;

  return NEW;
end;
$$;

drop trigger if exists trg_enforce_ambient_track_quota on public.user_ambient_tracks;
create trigger trg_enforce_ambient_track_quota
  before insert on public.user_ambient_tracks
  for each row
  execute function public.enforce_ambient_track_quota();

-- 私有存储桶：id 与 name 均为 ambient-tracks，桶级放行至 50 MB 供店主特例使用，
-- 普通账号的 20 MB 单文件限制由表触发器严格把关（超限插入会被拒并回滚上传）。
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'ambient-tracks',
  'ambient-tracks',
  false,
  52428800,
  array[
    'audio/mpeg', 'audio/mp3', 'audio/wav', 'audio/x-wav',
    'audio/mp4', 'audio/x-m4a', 'audio/aac', 'audio/ogg',
    'audio/flac', 'audio/x-flac', 'audio/webm', 'application/octet-stream'
  ]
)
on conflict (id) do update
  set public = false,
      file_size_limit = 52428800,
      allowed_mime_types = excluded.allowed_mime_types;

drop policy if exists "ambient_tracks_storage_owner" on storage.objects;
create policy "ambient_tracks_storage_owner" on storage.objects
  for all to authenticated
  using (bucket_id = 'ambient-tracks' and auth.uid()::text = (storage.foldername(name))[1])
  with check (bucket_id = 'ambient-tracks' and auth.uid()::text = (storage.foldername(name))[1]);
