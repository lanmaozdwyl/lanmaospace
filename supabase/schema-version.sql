-- Lanmao Space 数据库结构版本与完整性自检函数（幂等、只读系统目录、零用户数据读取）。
-- 在 Supabase 后台 SQL Editor 中整份执行即可；建议每次运行完模块迁移脚本后都执行或复核。
-- 前端发布验收 scripts/verify-live.mjs 与独立核验 scripts/verify-db.mjs 会调用此函数，
-- 若数据库落后于代码版本，立即给出明确的缺失清单，避免前端已更新但数据库未同步。

create or replace function public.lanmao_schema_status()
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_version constant text := '2026-12-13.1';
  v_tables constant text[] := array[
    'memo_vault',
    'memos',
    'memo_files',
    'memo_file_deletions',
    'guestbook_messages',
    'guestbook_likes',
    'profiles',
    'user_spaces',
    'space_posts',
    'space_reports',
    'space_blocks',
    'user_ambient_tracks',
    'ambient_track_deletions',
    'user_ambient_favorites'
  ];
  v_private_tables constant text[] := array[
    'memo_vault',
    'memos',
    'memo_files',
    'memo_file_deletions',
    'guestbook_likes',
    'profiles',
    'user_spaces',
    'space_posts',
    'space_reports',
    'space_blocks',
    'user_ambient_tracks',
    'ambient_track_deletions',
    'user_ambient_favorites'
  ];
  v_auth_rpcs constant text[] := array[
    'public.memo_delete_note_atomic(uuid, text, text)',
    'public.memo_delete_file_atomic(uuid)',
    'public.member_spaces(uuid, integer)',
    'public.search_member_spaces(text, integer)',
    'public.report_space_post(uuid, text)',
    'public.owner_space_reports(text, integer)',
    'public.owner_moderate_space_post(uuid, boolean)',
    'public.set_space_block(uuid, boolean)',
    'public.my_space_blocks(integer)',
    'public.owner_guestbook_list(boolean, integer)',
    'public.owner_guestbook_review(uuid, boolean, boolean)',
    'public.guestbook_submit(text, text, text, uuid)',
    'public.guestbook_set_like(uuid, boolean)',
    'public.ambient_track_quota()',
    'public.ambient_delete_track_atomic(uuid)'
  ];
  v_public_rpcs constant text[] := array[
    'public.guestbook_public_list()',
    'public.guestbook_like_state()'
  ];
  v_helper_procs constant text[] := array[
    'public.valid_space_links(jsonb)',
    'public.space_updated_at()',
    'public.space_post_limits()',
    'public.enforce_ambient_track_quota()',
    'public.guard_ambient_track_update()',
    'public.enqueue_ambient_track_deletion()',
    'public.guard_ambient_deletion_clear()',
    'public.enforce_ambient_favorites_limit()',
    'public.lanmao_schema_status()'
  ];
  v_triggers constant text[] := array[
    'trg_enforce_ambient_track_quota:user_ambient_tracks',
    'trg_guard_ambient_track_update:user_ambient_tracks',
    'trg_enqueue_ambient_track_deletion:user_ambient_tracks',
    'trg_guard_ambient_deletion_clear:ambient_track_deletions',
    'trg_enforce_ambient_favorites_limit:user_ambient_favorites',
    'space_post_limits:space_posts',
    'user_spaces_updated_at:user_spaces'
  ];
  v_missing text[] := '{}';
  v_tables_present integer := 0;
  v_rpcs_present integer := 0;
  v_memo_ok boolean := true;
  v_space_ok boolean := true;
  v_guestbook_ok boolean := true;
  v_ambient_ok boolean := true;
  v_storage_ok boolean := true;
  t text;
  fn text;
  trg text;
  tbl_oid regclass;
  fn_oid oid;
  arg_names text[];
  fn_src text;
  has_sp boolean;
  is_secdef boolean;
begin
  -- 1) 14 张核心表：存在性、RLS 与匿名访问隔离
  foreach t in array v_tables loop
    tbl_oid := pg_catalog.to_regclass('public.' || t);
    if tbl_oid is null then
      v_missing := pg_catalog.array_append(v_missing, 'table:public.' || t);
      if t like 'memo%' then v_memo_ok := false;
      elsif t like 'guestbook%' then v_guestbook_ok := false;
      elsif t like '%space%' then v_space_ok := false;
      elsif t like '%ambient%' then v_ambient_ok := false;
      end if;
    else
      v_tables_present := v_tables_present + 1;
      if not (select c.relrowsecurity from pg_catalog.pg_class c where c.oid = tbl_oid) then
        v_missing := pg_catalog.array_append(v_missing, 'rls:public.' || t);
        if t like 'memo%' then v_memo_ok := false;
        elsif t like 'guestbook%' then v_guestbook_ok := false;
        elsif t like '%space%' then v_space_ok := false;
        elsif t like '%ambient%' then v_ambient_ok := false;
        end if;
      end if;
      if pg_catalog.has_table_privilege('anon', 'public.' || t, 'INSERT')
         or pg_catalog.has_table_privilege('anon', 'public.' || t, 'UPDATE')
         or pg_catalog.has_table_privilege('anon', 'public.' || t, 'DELETE') then
        v_missing := pg_catalog.array_append(v_missing, 'anon_write_priv:public.' || t);
      end if;
    end if;
  end loop;

  foreach t in array v_private_tables loop
    if pg_catalog.to_regclass('public.' || t) is not null
       and pg_catalog.has_table_privilege('anon', 'public.' || t, 'SELECT') then
      v_missing := pg_catalog.array_append(v_missing, 'anon_select_priv:public.' || t);
    end if;
  end loop;

  -- 2) 15 个登录后接口 + 2 个公开接口
  foreach fn in array v_auth_rpcs loop
    fn_oid := pg_catalog.to_regprocedure(fn);
    if fn_oid is null then
      v_missing := pg_catalog.array_append(v_missing, 'rpc:' || fn);
      if fn like 'public.memo_%' then v_memo_ok := false;
      elsif fn like 'public.guestbook_%' or fn like 'public.owner_guestbook_%' then v_guestbook_ok := false;
      elsif fn like 'public.ambient_%' then v_ambient_ok := false;
      else v_space_ok := false;
      end if;
    else
      v_rpcs_present := v_rpcs_present + 1;
      if pg_catalog.has_function_privilege('anon', fn_oid, 'EXECUTE') then
        v_missing := pg_catalog.array_append(v_missing, 'anon_exec:' || fn);
      end if;
      if not pg_catalog.has_function_privilege('authenticated', fn_oid, 'EXECUTE') then
        v_missing := pg_catalog.array_append(v_missing, 'auth_exec:' || fn);
      end if;
      select p.prosecdef,
             exists (select 1 from pg_catalog.unnest(coalesce(p.proconfig, '{}'::text[])) c where c like 'search_path=%')
        into is_secdef, has_sp
        from pg_catalog.pg_proc p
       where p.oid = fn_oid;
      if is_secdef and not has_sp then
        v_missing := pg_catalog.array_append(v_missing, 'search_path:' || fn);
      end if;
    end if;
  end loop;

  foreach fn in array v_public_rpcs loop
    fn_oid := pg_catalog.to_regprocedure(fn);
    if fn_oid is null then
      v_missing := pg_catalog.array_append(v_missing, 'rpc:' || fn);
      v_guestbook_ok := false;
    else
      v_rpcs_present := v_rpcs_present + 1;
      if not pg_catalog.has_function_privilege('anon', fn_oid, 'EXECUTE')
         or not pg_catalog.has_function_privilege('authenticated', fn_oid, 'EXECUTE') then
        v_missing := pg_catalog.array_append(v_missing, 'public_exec:' || fn);
        v_guestbook_ok := false;
      end if;
      select p.prosecdef,
             exists (select 1 from pg_catalog.unnest(coalesce(p.proconfig, '{}'::text[])) c where c like 'search_path=%')
        into is_secdef, has_sp
        from pg_catalog.pg_proc p
       where p.oid = fn_oid;
      if is_secdef and not has_sp then
        v_missing := pg_catalog.array_append(v_missing, 'search_path:' || fn);
        v_guestbook_ok := false;
      end if;
    end if;
  end loop;

  -- 3) 辅助/触发器函数与触发器挂载
  foreach fn in array v_helper_procs loop
    fn_oid := pg_catalog.to_regprocedure(fn);
    if fn_oid is null then
      v_missing := pg_catalog.array_append(v_missing, 'fn:' || fn);
      if fn like 'public.%space%' then v_space_ok := false;
      elsif fn like 'public.%ambient%' then v_ambient_ok := false;
      end if;
    else
      select p.prosecdef,
             exists (select 1 from pg_catalog.unnest(coalesce(p.proconfig, '{}'::text[])) c where c like 'search_path=%')
        into is_secdef, has_sp
        from pg_catalog.pg_proc p
       where p.oid = fn_oid;
      if is_secdef and not has_sp then
        v_missing := pg_catalog.array_append(v_missing, 'search_path:' || fn);
      end if;
    end if;
  end loop;

  foreach trg in array v_triggers loop
    if not exists (
      select 1
        from pg_catalog.pg_trigger tg
        join pg_catalog.pg_class cl on cl.oid = tg.tgrelid
        join pg_catalog.pg_namespace ns on ns.oid = cl.relnamespace
       where ns.nspname = 'public'
         and cl.relname = pg_catalog.split_part(trg, ':', 2)
         and tg.tgname = pg_catalog.split_part(trg, ':', 1)
         and not tg.tgisinternal
    ) then
      v_missing := pg_catalog.array_append(v_missing, 'trigger:' || trg);
      if trg like '%ambient%' then v_ambient_ok := false;
      else v_space_ok := false;
      end if;
    end if;
  end loop;

  -- 4) 云曲库新版签名与防冲突规则校验（识别旧版 6 列 ambient_track_quota）
  fn_oid := pg_catalog.to_regprocedure('public.ambient_track_quota()');
  if fn_oid is not null then
    select p.proargnames into arg_names from pg_catalog.pg_proc p where p.oid = fn_oid;
    if not ('pending_deletions' = any(coalesce(arg_names, '{}'::text[]))
            and 'pending_bytes' = any(coalesce(arg_names, '{}'::text[]))) then
      v_missing := pg_catalog.array_append(v_missing, 'legacy_signature:public.ambient_track_quota()');
      v_ambient_ok := false;
    end if;
  end if;

  fn_oid := pg_catalog.to_regprocedure('public.enforce_ambient_track_quota()');
  if fn_oid is not null then
    select p.prosrc into fn_src from pg_catalog.pg_proc p where p.oid = fn_oid;
    if position('ambient_track_deletions' in coalesce(fn_src, '')) = 0 then
      v_missing := pg_catalog.array_append(v_missing, 'rule:enforce_ambient_track_quota_deletion_conflict');
      v_ambient_ok := false;
    end if;
  end if;

  fn_oid := pg_catalog.to_regprocedure('public.guard_ambient_deletion_clear()');
  if fn_oid is not null then
    select p.prosrc into fn_src from pg_catalog.pg_proc p where p.oid = fn_oid;
    if position('user_ambient_tracks' in coalesce(fn_src, '')) = 0 then
      v_missing := pg_catalog.array_append(v_missing, 'rule:guard_ambient_deletion_clear_track_guard');
      v_ambient_ok := false;
    end if;
  end if;

  if pg_catalog.to_regclass('public.user_ambient_tracks') is not null then
    if pg_catalog.has_column_privilege('authenticated', 'public.user_ambient_tracks', 'size_bytes', 'UPDATE')
       or pg_catalog.has_column_privilege('authenticated', 'public.user_ambient_tracks', 'file_path', 'UPDATE')
       or pg_catalog.has_column_privilege('authenticated', 'public.user_ambient_tracks', 'user_id', 'UPDATE')
       or not pg_catalog.has_column_privilege('authenticated', 'public.user_ambient_tracks', 'title', 'UPDATE') then
      v_missing := pg_catalog.array_append(v_missing, 'column_priv:public.user_ambient_tracks');
      v_ambient_ok := false;
    end if;
  end if;

  -- 5) 留言点赞表隐私隔离检查
  if pg_catalog.to_regclass('public.guestbook_likes') is not null then
    if exists (
      select 1
        from pg_catalog.pg_policy pol
       where pol.polrelid = 'public.guestbook_likes'::regclass
    ) or pg_catalog.has_table_privilege('authenticated', 'public.guestbook_likes', 'SELECT')
      or pg_catalog.has_table_privilege('authenticated', 'public.guestbook_likes', 'INSERT')
      or pg_catalog.has_table_privilege('authenticated', 'public.guestbook_likes', 'DELETE') then
      v_missing := pg_catalog.array_append(v_missing, 'priv:public.guestbook_likes');
      v_guestbook_ok := false;
    end if;
  end if;

  -- 6) 私有/公开存储桶配置检查
  if not exists (
    select 1 from storage.buckets b
     where b.id = 'memo-files' and b.public = false and b.file_size_limit = 20971536
  ) then
    v_missing := pg_catalog.array_append(v_missing, 'bucket:memo-files');
    v_storage_ok := false;
    v_memo_ok := false;
  end if;

  if not exists (
    select 1 from storage.buckets b
     where b.id = 'avatars' and b.public = true and b.file_size_limit = 2097152
  ) then
    v_missing := pg_catalog.array_append(v_missing, 'bucket:avatars');
    v_storage_ok := false;
  end if;

  if not exists (
    select 1 from storage.buckets b
     where b.id = 'ambient-tracks' and b.public = false and b.file_size_limit = 52428800
  ) then
    v_missing := pg_catalog.array_append(v_missing, 'bucket:ambient-tracks');
    v_storage_ok := false;
    v_ambient_ok := false;
  end if;

  return pg_catalog.jsonb_build_object(
    'schema_version', v_version,
    'ok', pg_catalog.cardinality(v_missing) = 0,
    'tables_expected', pg_catalog.cardinality(v_tables),
    'tables_present', v_tables_present,
    'rpcs_expected', pg_catalog.cardinality(v_auth_rpcs) + pg_catalog.cardinality(v_public_rpcs),
    'rpcs_present', v_rpcs_present,
    'modules', pg_catalog.jsonb_build_object(
      'memo', v_memo_ok,
      'space', v_space_ok,
      'guestbook', v_guestbook_ok,
      'ambient', v_ambient_ok,
      'storage', v_storage_ok
    ),
    'missing', pg_catalog.to_jsonb(v_missing)
  );
end;
$$;

revoke all on function public.lanmao_schema_status() from public;
grant execute on function public.lanmao_schema_status() to anon, authenticated;
