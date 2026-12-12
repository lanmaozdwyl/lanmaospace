-- 私人云端伴读音乐迁移体检：在 Supabase 后台 SQL Editor 里整段粘贴运行。
-- 只读检查表权限、RLS、列级更新限制、触发器、RPC 与 ambient-tracks 私有存储桶，不修改任何数据。
do $$
declare
  t text;
  p text;
  fn text;
  trg text;
  bucket_ok boolean;
begin
  foreach t in array array['user_ambient_tracks', 'ambient_track_deletions'] loop
    if to_regclass('public.' || t) is null then
      raise exception 'FAIL: 缺少表 public.%（请先运行 supabase/ambient-tracks.sql）', t;
    end if;
    if not (select relrowsecurity from pg_class where oid = ('public.' || t)::regclass) then
      raise exception 'FAIL: public.% 未开启 RLS', t;
    end if;
    foreach p in array array['SELECT', 'INSERT', 'UPDATE', 'DELETE'] loop
      if has_table_privilege('anon', 'public.' || t, p) then
        raise exception 'FAIL: anon 对 public.% 仍有 % 权限', t, p;
      end if;
    end loop;
  end loop;

  if has_column_privilege('authenticated', 'public.user_ambient_tracks', 'size_bytes', 'UPDATE')
     or has_column_privilege('authenticated', 'public.user_ambient_tracks', 'file_path', 'UPDATE')
     or has_column_privilege('authenticated', 'public.user_ambient_tracks', 'user_id', 'UPDATE') then
    raise exception 'FAIL: authenticated 对 user_ambient_tracks.size_bytes/file_path/user_id 仍有 UPDATE 权限';
  end if;

  if not has_column_privilege('authenticated', 'public.user_ambient_tracks', 'title', 'UPDATE') then
    raise exception 'FAIL: authenticated 缺少 user_ambient_tracks.title 的 UPDATE 权限';
  end if;

  foreach trg in array array[
    'trg_enforce_ambient_track_quota:user_ambient_tracks',
    'trg_guard_ambient_track_update:user_ambient_tracks',
    'trg_enqueue_ambient_track_deletion:user_ambient_tracks',
    'trg_guard_ambient_deletion_clear:ambient_track_deletions'
  ] loop
    if not exists (
      select 1
      from pg_trigger tg
      join pg_class cl on cl.oid = tg.tgrelid
      join pg_namespace ns on ns.oid = cl.relnamespace
      where ns.nspname = 'public'
        and cl.relname = split_part(trg, ':', 2)
        and tg.tgname = split_part(trg, ':', 1)
        and not tg.tgisinternal
    ) then
      raise exception 'FAIL: 缺少触发器 %', trg;
    end if;
  end loop;

  foreach fn in array array[
    'public.ambient_track_quota()',
    'public.ambient_delete_track_atomic(uuid)'
  ] loop
    if to_regprocedure(fn) is null then
      raise exception 'FAIL: 缺少函数 %（请先运行 supabase/ambient-tracks.sql）', fn;
    end if;
    if has_function_privilege('anon', fn, 'EXECUTE') then
      raise exception 'FAIL: anonymous visitor can call %', fn;
    end if;
    if not has_function_privilege('authenticated', fn, 'EXECUTE') then
      raise exception 'FAIL: authenticated role cannot call %', fn;
    end if;
  end loop;

  if exists (
    select 1 from pg_proc proc
    join pg_namespace ns on ns.oid = proc.pronamespace
    where ns.nspname = 'public'
      and proc.proname in (
        'ambient_track_quota',
        'enforce_ambient_track_quota',
        'guard_ambient_track_update',
        'enqueue_ambient_track_deletion',
        'guard_ambient_deletion_clear',
        'ambient_delete_track_atomic'
      )
      and not exists (select 1 from unnest(proc.proconfig) c where c like 'search_path=%')
  ) then
    raise exception 'FAIL: 云端音乐相关函数未固定 search_path';
  end if;

  if exists (
    select 1 from pg_proc proc
    join pg_namespace ns on ns.oid = proc.pronamespace
    where ns.nspname = 'public'
      and proc.proname = 'enforce_ambient_track_quota'
      and position('ambient_track_deletions' in proc.prosrc) = 0
  ) then
    raise exception 'FAIL: enforce_ambient_track_quota 缺少待清理队列路径冲突拦截';
  end if;

  if exists (
    select 1 from pg_proc proc
    join pg_namespace ns on ns.oid = proc.pronamespace
    where ns.nspname = 'public'
      and proc.proname = 'guard_ambient_deletion_clear'
      and position('user_ambient_tracks' in proc.prosrc) = 0
  ) then
    raise exception 'FAIL: guard_ambient_deletion_clear 缺少有效曲目引用保护';
  end if;

  select exists (
    select 1 from storage.buckets b
    where b.id = 'ambient-tracks'
      and b.public = false
      and b.file_size_limit = 52428800
  ) into bucket_ok;
  if not bucket_ok then
    raise exception 'FAIL: storage.buckets 中 ambient-tracks 私有桶或 50 MB 上限配置异常';
  end if;

  raise notice 'PASS: 云端伴读音乐表权限、待清理队列、服务端容量核验触发器、RPC 与私有存储桶全部正常';
end $$;

-- 只读对账。给上传与登记留出 24 小时，排除已进清理队列的文件。
-- 第一行统计存储中有文件但曲库无记录的情况，第二行统计已登记却找不到文件的情况。
-- 字节数只合计已知大小，缺少创建时间的对象不计入。非零结果需复核后再处理。
select '未登记音频' as issue, count(*) as item_count,
       coalesce(sum(case when (o.metadata->>'size') ~ '^[0-9]+$'
                         then (o.metadata->>'size')::bigint end), 0) as known_bytes
  from storage.objects o
 where o.bucket_id = 'ambient-tracks'
   and (to_jsonb(o)->>'created_at')::timestamptz < now() - interval '24 hours'
   and not exists (select 1 from public.user_ambient_tracks t where t.file_path = o.name)
   and not exists (select 1 from public.ambient_track_deletions d where d.file_path = o.name)
union all
select '缺少音频的曲目', count(*), coalesce(sum(t.size_bytes), 0)
  from public.user_ambient_tracks t
 where t.created_at < now() - interval '24 hours'
   and not exists (
     select 1 from storage.objects o
      where o.bucket_id = 'ambient-tracks' and o.name = t.file_path
   )
union all
select '待清理与有效曲目冲突', count(*), coalesce(sum(t.size_bytes), 0)
  from public.ambient_track_deletions d
  join public.user_ambient_tracks t
    on t.file_path = d.file_path;
