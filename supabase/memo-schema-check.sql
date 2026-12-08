-- 备忘录迁移体检：在 Supabase 后台 SQL Editor 里整段粘贴运行。
-- 只读检查表权限、RLS、店主限制性边界策略、memo-files 桶与安全删除 RPC，不读取密文、不修改数据。
-- 运行前需已完成 memos.sql、memo-files.sql、memo-owner-security.sql 与 memo-safe-delete.sql。
do $$
declare
  t text;
  p text;
  fn text;
  bucket_ok boolean;
begin
  foreach t in array array['memo_vault', 'memos', 'memo_files', 'memo_file_deletions'] loop
    if to_regclass('public.' || t) is null then
      raise exception 'FAIL: 缺少表 public.%（请确认已运行建表与 memo-safe-delete.sql）', t;
    end if;
    if not (select relrowsecurity from pg_class where oid = ('public.' || t)::regclass) then
      raise exception 'FAIL: public.% 未开启 RLS', t;
    end if;
    foreach p in array array['SELECT', 'INSERT', 'UPDATE', 'DELETE'] loop
      if has_table_privilege('anon', 'public.' || t, p) then
        raise exception 'FAIL: anon 对 public.% 仍有 % 权限', t, p;
      end if;
    end loop;
    if not exists (
      select 1 from pg_policy pol
      where pol.polrelid = ('public.' || t)::regclass
        and pol.polname = 'memo_owner_boundary'
        and pol.polpermissive = false
    ) then
      raise exception 'FAIL: public.% 缺少限制性策略 memo_owner_boundary', t;
    end if;
  end loop;

  if not exists (
    select 1 from pg_policy pol
    where pol.polrelid = 'storage.objects'::regclass
      and pol.polname = 'memo_storage_owner_boundary'
      and pol.polpermissive = false
  ) then
    raise exception 'FAIL: storage.objects 缺少限制性策略 memo_storage_owner_boundary';
  end if;

  select exists (
    select 1 from storage.buckets b
    where b.id = 'memo-files'
      and b.public = false
      and b.file_size_limit = 20971536
  ) into bucket_ok;
  if not bucket_ok then
    raise exception 'FAIL: storage.buckets 中 memo-files 私有桶或 20 MB + 16 B 上限配置异常';
  end if;

  foreach fn in array array[
    'public.memo_delete_note_atomic(uuid, text, text)',
    'public.memo_delete_file_atomic(uuid)'
  ] loop
    if to_regprocedure(fn) is null then
      raise exception 'FAIL: 缺少安全删除函数 %（请先运行 memo-safe-delete.sql）', fn;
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
      and proc.proname in ('memo_delete_note_atomic', 'memo_delete_file_atomic')
      and not exists (select 1 from unnest(proc.proconfig) c where c like 'search_path=%')
  ) then
    raise exception 'FAIL: 安全删除函数未固定 search_path';
  end if;

  raise notice 'PASS: 备忘录四张表 RLS、店主限制性边界策略、memo-files 私有桶与安全删除函数权限全部正常';
end $$;
