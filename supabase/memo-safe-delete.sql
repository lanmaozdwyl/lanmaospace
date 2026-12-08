-- Lanmao Space 备忘录安全永久删除：单次数据库事务核对密文版本、登记待清理存储路径并级联删除记录。
-- 在 Supabase 后台的 SQL Editor 里整份粘贴并运行一次即可；可重复执行，不影响已有备忘录。
-- 运行顺序：需先运行 supabase/memos.sql、supabase/memo-files.sql 与 supabase/memo-owner-security.sql。

begin;
do $$ begin
  if not exists (select 1 from auth.users where id = '664f60db-71ad-49b8-9229-744f16b1d19a'::uuid) then
    raise exception '店主 UID 不存在；事务已停止，请核对 UID';
  end if;
end $$;

create table if not exists public.memo_file_deletions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  file_path text not null unique,
  created_at timestamptz not null default now()
);

create index if not exists memo_file_deletions_user_idx
  on public.memo_file_deletions (user_id, created_at asc);

alter table public.memo_file_deletions enable row level security;
revoke all privileges on table public.memo_file_deletions from public, anon, authenticated;
grant select, insert, delete on table public.memo_file_deletions to authenticated;

drop policy if exists "memo_file_deletions_owner" on public.memo_file_deletions;
create policy "memo_file_deletions_owner" on public.memo_file_deletions
  for all to authenticated
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

drop policy if exists memo_owner_boundary on public.memo_file_deletions;
create policy memo_owner_boundary on public.memo_file_deletions
  as restrictive for all to public
  using (auth.uid() = '664f60db-71ad-49b8-9229-744f16b1d19a'::uuid and user_id = auth.uid())
  with check (auth.uid() = '664f60db-71ad-49b8-9229-744f16b1d19a'::uuid and user_id = auth.uid());

-- 在同一事务内锁定正文行并校验 ciphertext / iv；
-- 版本一致时先登记所有附件路径到 memo_file_deletions 再删除 memos（级联删除 memo_files）；
-- 版本不一致直接返回 deleted = false，不删任何记录也不触碰 Storage。
create or replace function public.memo_delete_note_atomic(
  p_note_id uuid,
  p_expected_ciphertext text,
  p_expected_iv text
)
returns table (deleted boolean, file_paths text[])
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_matched uuid;
  v_paths text[] := array[]::text[];
begin
  if v_uid is null or v_uid <> '664f60db-71ad-49b8-9229-744f16b1d19a'::uuid then
    raise exception '仅店主账号可删除备忘录' using errcode = '42501';
  end if;

  select m.id into v_matched
  from public.memos m
  where m.id = p_note_id
    and m.user_id = v_uid
    and m.ciphertext = p_expected_ciphertext
    and m.iv = p_expected_iv
  for update;

  if v_matched is null then
    return query select false, array[]::text[];
    return;
  end if;

  select coalesce(array_agg(f.file_path order by f.created_at, f.id), array[]::text[])
  into v_paths
  from public.memo_files f
  where f.note_id = p_note_id
    and f.user_id = v_uid;

  if coalesce(array_length(v_paths, 1), 0) > 0 then
    insert into public.memo_file_deletions (user_id, file_path)
    select v_uid, p
    from unnest(v_paths) as p
    on conflict (file_path) do nothing;
  end if;

  delete from public.memos m
  where m.id = p_note_id
    and m.user_id = v_uid
    and m.ciphertext = p_expected_ciphertext
    and m.iv = p_expected_iv;

  return query select true, v_paths;
end $$;

create or replace function public.memo_delete_file_atomic(p_file_id uuid)
returns table (deleted boolean, removed_path text)
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_path text;
begin
  if v_uid is null or v_uid <> '664f60db-71ad-49b8-9229-744f16b1d19a'::uuid then
    raise exception '仅店主账号可删除附件' using errcode = '42501';
  end if;

  delete from public.memo_files mf
  where mf.id = p_file_id
    and mf.user_id = v_uid
  returning mf.file_path into v_path;

  if v_path is null then
    return query select false, null::text;
    return;
  end if;

  insert into public.memo_file_deletions (user_id, file_path)
  values (v_uid, v_path)
  on conflict (file_path) do nothing;

  return query select true, v_path;
end $$;

revoke all on function public.memo_delete_note_atomic(uuid, text, text) from public, anon, authenticated;
grant execute on function public.memo_delete_note_atomic(uuid, text, text) to authenticated;

revoke all on function public.memo_delete_file_atomic(uuid) from public, anon, authenticated;
grant execute on function public.memo_delete_file_atomic(uuid) to authenticated;

commit;
