-- Lanmao Space 私人云端伴读音乐：建 user_ambient_tracks / ambient_track_deletions 表 + ambient-tracks 私有存储桶。
-- 在 Supabase 后台的 SQL Editor 里粘贴并运行一次即可；支持重复运行，不删已有数据。
--
-- 配额与特例机制（在数据库触发器与 RPC 内强制核验）：
-- 1. 普通账号：单首上限 20 MB，最多 10 首，总容量上限 100 MB。
-- 2. 店主特例（UID: 664f60db-71ad-49b8-9229-744f16b1d19a）：单首上限 50 MB，最多 50 首，总容量上限 500 MB。
-- 3. 存储桶保持绝对私有（public = false），仅允许本人读写自己目录（<user_id>/...）下的音频文件。
-- 4. 服务端强制从 storage.objects 核验实际文件大小并锁定上传后不可修改大小/路径，同时将待清理文件计入配额。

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
revoke all privileges on public.user_ambient_tracks from authenticated;
grant select, insert, delete on public.user_ambient_tracks to authenticated;
grant update (title) on public.user_ambient_tracks to authenticated;

drop policy if exists "user_ambient_tracks_owner" on public.user_ambient_tracks;
create policy "user_ambient_tracks_owner" on public.user_ambient_tracks
  for all to authenticated
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

-- 待清理音频队列：曲目记录删除后先登记待删文件，直到 storage.objects 真正移除后才允许清除。
create table if not exists public.ambient_track_deletions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  file_path text not null unique,
  size_bytes bigint not null default 0 check (size_bytes >= 0),
  created_at timestamptz not null default now()
);

alter table public.ambient_track_deletions
  add column if not exists size_bytes bigint not null default 0;

create index if not exists ambient_track_deletions_user_idx
  on public.ambient_track_deletions (user_id, created_at asc);

alter table public.ambient_track_deletions enable row level security;
revoke all privileges on public.ambient_track_deletions from public, anon, authenticated;
grant select, delete on public.ambient_track_deletions to authenticated;

drop policy if exists "ambient_track_deletions_owner" on public.ambient_track_deletions;
create policy "ambient_track_deletions_owner" on public.ambient_track_deletions
  for all to authenticated
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

-- 兼容旧版 RETURNS TABLE 签名升级：先显式删除再重建。
drop function if exists public.ambient_track_quota();

-- 查询当前登录账号的云端伴读配额与真实用量（含待清理音频占用）。
create or replace function public.ambient_track_quota()
returns table (
  is_owner boolean,
  max_tracks integer,
  max_file_bytes bigint,
  max_total_bytes bigint,
  used_tracks integer,
  used_bytes bigint,
  pending_deletions integer,
  pending_bytes bigint
)
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_owner boolean;
  v_tracks_count integer := 0;
  v_tracks_bytes bigint := 0;
  v_pending_count integer := 0;
  v_pending_bytes bigint := 0;
  v_storage_bytes bigint := 0;
begin
  if v_uid is null then
    raise exception '请先登录后再查看云端伴读配额' using errcode = '42501';
  end if;
  v_owner := (v_uid = '664f60db-71ad-49b8-9229-744f16b1d19a'::uuid);

  select count(*)::integer, coalesce(sum(t.size_bytes), 0)::bigint
    into v_tracks_count, v_tracks_bytes
    from public.user_ambient_tracks t
   where t.user_id = v_uid;

  select count(*)::integer,
         coalesce(sum(greatest(
           coalesce(
             case
               when (o.metadata->>'size') ~ '^[0-9]+$' then (o.metadata->>'size')::bigint
               else null
             end,
             d.size_bytes
           ),
           0
         )), 0)::bigint
    into v_pending_count, v_pending_bytes
    from public.ambient_track_deletions d
    left join storage.objects o
      on o.bucket_id = 'ambient-tracks'
     and o.name = d.file_path
   where d.user_id = v_uid
     and not exists (
       select 1 from public.user_ambient_tracks t
       where t.file_path = d.file_path
     );

  select coalesce(sum(
           case
             when (o.metadata->>'size') ~ '^[0-9]+$' then (o.metadata->>'size')::bigint
             else 0
           end
         ), 0)::bigint
    into v_storage_bytes
    from storage.objects o
   where o.bucket_id = 'ambient-tracks'
     and o.name like (v_uid::text || '/%');

  if v_owner then
    return query select
      true,
      50,
      52428800::bigint,
      524288000::bigint,
      v_tracks_count,
      greatest(v_tracks_bytes + v_pending_bytes, v_storage_bytes),
      v_pending_count,
      v_pending_bytes;
  else
    return query select
      false,
      10,
      20971520::bigint,
      104857600::bigint,
      v_tracks_count,
      greatest(v_tracks_bytes + v_pending_bytes, v_storage_bytes),
      v_pending_count,
      v_pending_bytes;
  end if;
end;
$$;

revoke all on function public.ambient_track_quota() from public, anon;
grant execute on function public.ambient_track_quota() to authenticated;

-- 插入前强制校验路径归属、服务端实际文件大小、待清理占用及账号配额（含并发事务锁）。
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
  v_actual_size bigint;
  v_obj_found boolean := false;
  v_count integer := 0;
  v_tracks_bytes bigint := 0;
  v_pending_count integer := 0;
  v_pending_bytes bigint := 0;
  v_storage_bytes bigint := 0;
  v_effective_bytes bigint := 0;
begin
  if NEW.file_path is null
     or NEW.file_path not like (NEW.user_id::text || '/%')
     or position('..' in NEW.file_path) > 0
     or position('\' in NEW.file_path) > 0 then
    raise exception '音频存储路径必须归属本人目录' using errcode = '22023';
  end if;

  perform pg_advisory_xact_lock(hashtext('ambient_quota:' || NEW.user_id::text));

  if exists (
    select 1 from public.ambient_track_deletions d
    where d.file_path = NEW.file_path
  ) then
    raise exception '该音频路径正处于待清理队列，请重新上传' using errcode = '22023';
  end if;

  select true,
         case
           when (o.metadata->>'size') ~ '^[0-9]+$' then (o.metadata->>'size')::bigint
           else null
         end
    into v_obj_found, v_actual_size
    from storage.objects o
   where o.bucket_id = 'ambient-tracks'
     and o.name = NEW.file_path;

  if not coalesce(v_obj_found, false) then
    raise exception '请先将音频上传到云端存储，再登记曲目' using errcode = '22023';
  end if;

  if v_actual_size is null or v_actual_size <= 0 then
    raise exception '无法核验云端音频实际大小，请重新上传' using errcode = '22023';
  end if;

  -- 由服务端覆盖客户端提交的 size_bytes，防止伪造大小绕过配额。
  NEW.size_bytes := v_actual_size;

  if NEW.size_bytes > v_max_file then
    raise exception '单个音频超过当前账号上限（%）',
      case when v_owner then '50 MB' else '20 MB' end
      using errcode = '22023';
  end if;

  select count(*)::integer, coalesce(sum(t.size_bytes), 0)::bigint
    into v_count, v_tracks_bytes
    from public.user_ambient_tracks t
   where t.user_id = NEW.user_id;

  select count(*)::integer,
         coalesce(sum(greatest(
           coalesce(
             case
               when (o.metadata->>'size') ~ '^[0-9]+$' then (o.metadata->>'size')::bigint
               else null
             end,
             d.size_bytes
           ),
           0
         )), 0)::bigint
    into v_pending_count, v_pending_bytes
    from public.ambient_track_deletions d
    left join storage.objects o
      on o.bucket_id = 'ambient-tracks'
     and o.name = d.file_path
   where d.user_id = NEW.user_id
     and not exists (
       select 1 from public.user_ambient_tracks t
       where t.file_path = d.file_path
     );

  select coalesce(sum(
           case
             when (o.metadata->>'size') ~ '^[0-9]+$' then (o.metadata->>'size')::bigint
             else 0
           end
         ), 0)::bigint
    into v_storage_bytes
    from storage.objects o
   where o.bucket_id = 'ambient-tracks'
     and o.name like (NEW.user_id::text || '/%')
     and o.name <> NEW.file_path;

  if v_count + v_pending_count + 1 > v_max_tracks then
    raise exception '云端曲目数量已达当前账号上限（% 首，含待清理文件）', v_max_tracks
      using errcode = '22023';
  end if;

  v_effective_bytes := greatest(v_tracks_bytes + v_pending_bytes, v_storage_bytes);
  if v_effective_bytes + NEW.size_bytes > v_max_total then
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

-- 禁止更新上传后不可变字段（仅允许修改 title）。
create or replace function public.guard_ambient_track_update()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if NEW.id is distinct from OLD.id
     or NEW.user_id is distinct from OLD.user_id
     or NEW.file_path is distinct from OLD.file_path
     or NEW.mime_type is distinct from OLD.mime_type
     or NEW.size_bytes is distinct from OLD.size_bytes
     or NEW.created_at is distinct from OLD.created_at then
    raise exception '曲目核心元数据上传后不可修改，仅允许修改曲目标题' using errcode = '42501';
  end if;
  return NEW;
end;
$$;

drop trigger if exists trg_guard_ambient_track_update on public.user_ambient_tracks;
create trigger trg_guard_ambient_track_update
  before update on public.user_ambient_tracks
  for each row
  execute function public.guard_ambient_track_update();

-- 删除曲目行后自动登记待清理音频，避免孤儿文件长期占用存储且脱离配额统计。
create or replace function public.enqueue_ambient_track_deletion()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actual_size bigint;
begin
  if not exists (select 1 from auth.users where id = OLD.user_id) then
    return OLD;
  end if;

  select case
           when (o.metadata->>'size') ~ '^[0-9]+$' then (o.metadata->>'size')::bigint
           else null
         end
    into v_actual_size
    from storage.objects o
   where o.bucket_id = 'ambient-tracks'
     and o.name = OLD.file_path;

  insert into public.ambient_track_deletions (user_id, file_path, size_bytes)
  values (OLD.user_id, OLD.file_path, greatest(coalesce(v_actual_size, OLD.size_bytes, 0), 0))
  on conflict (file_path) do update
    set user_id = excluded.user_id,
        size_bytes = greatest(excluded.size_bytes, public.ambient_track_deletions.size_bytes);

  return OLD;
end;
$$;

drop trigger if exists trg_enqueue_ambient_track_deletion on public.user_ambient_tracks;
create trigger trg_enqueue_ambient_track_deletion
  after delete on public.user_ambient_tracks
  for each row
  execute function public.enqueue_ambient_track_deletion();

-- 仅当 storage.objects 中的文件确已移除，或该路径已被有效曲目引用（历史冲突解套）时，才允许清除待清理队列记录。
create or replace function public.guard_ambient_deletion_clear()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if auth.uid() is not null and exists (
    select 1 from storage.objects o
    where o.bucket_id = 'ambient-tracks'
      and o.name = OLD.file_path
  ) and not exists (
    select 1 from public.user_ambient_tracks t
    where t.file_path = OLD.file_path
  ) then
    raise exception '云端音频文件尚未移除，无法清除待清理队列' using errcode = '22023';
  end if;
  return OLD;
end;
$$;

drop trigger if exists trg_guard_ambient_deletion_clear on public.ambient_track_deletions;
create trigger trg_guard_ambient_deletion_clear
  before delete on public.ambient_track_deletions
  for each row
  execute function public.guard_ambient_deletion_clear();

-- 原子删除本人曲目记录并由触发器入队待清理路径。
create or replace function public.ambient_delete_track_atomic(p_track_id uuid)
returns table (
  deleted boolean,
  file_path text,
  size_bytes bigint
)
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_path text;
  v_size bigint;
  v_queued_size bigint;
begin
  if v_uid is null then
    raise exception '请先登录后再删除云端曲目' using errcode = '42501';
  end if;

  perform pg_advisory_xact_lock(hashtext('ambient_quota:' || v_uid::text));

  delete from public.user_ambient_tracks t
   where t.id = p_track_id
     and t.user_id = v_uid
  returning t.file_path, t.size_bytes into v_path, v_size;

  if v_path is null then
    return query select false, null::text, 0::bigint;
    return;
  end if;

  select d.size_bytes
    into v_queued_size
    from public.ambient_track_deletions d
   where d.file_path = v_path
     and d.user_id = v_uid;

  return query select true, v_path, coalesce(v_queued_size, v_size, 0)::bigint;
end;
$$;

revoke all on function public.ambient_delete_track_atomic(uuid) from public, anon, authenticated;
grant execute on function public.ambient_delete_track_atomic(uuid) to authenticated;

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
