-- Lanmao Space 留言板幂等提交：防弱网回包丢失后重试造成重复入库。
-- 在 Supabase 后台的 SQL Editor 里整份粘贴并运行；可重复执行，不会影响已有留言和表权限。
-- 运行顺序：先运行 supabase/guestbook.sql，再运行本脚本。

begin;

alter table public.guestbook_messages
  add column if not exists client_submission_id uuid;

revoke all privileges (client_submission_id)
  on table public.guestbook_messages from public, anon, authenticated;

create unique index if not exists guestbook_user_submission_uidx
  on public.guestbook_messages (user_id, client_submission_id)
  where client_submission_id is not null;

create or replace function public.guestbook_submit(
  p_name text,
  p_email text,
  p_message text,
  p_client_submission_id uuid
)
returns table (id uuid, created_at timestamptz, deduplicated boolean)
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_name text := btrim(coalesce(p_name, ''));
  v_email text := nullif(btrim(coalesce(p_email, '')), '');
  v_message text := btrim(coalesce(p_message, ''));
  v_id uuid;
  v_created_at timestamptz;
begin
  if v_uid is null then
    raise exception '登录后才能提交留言' using errcode = '42501';
  end if;
  if p_client_submission_id is null then
    raise exception '缺少提交编号，请重试';
  end if;
  if char_length(v_name) < 1 or char_length(v_name) > 40 then
    raise exception '昵称长度须在 1 到 40 个字之间';
  end if;
  if char_length(v_message) < 1 or char_length(v_message) > 2000 then
    raise exception '留言内容须在 1 到 2000 个字之间';
  end if;

  insert into public.guestbook_messages (user_id, name, email, message, approved, client_submission_id)
  values (v_uid, v_name, v_email, v_message, false, p_client_submission_id)
  on conflict (user_id, client_submission_id) where client_submission_id is not null do nothing
  returning guestbook_messages.id, guestbook_messages.created_at
  into v_id, v_created_at;

  if v_id is not null then
    return query select v_id, v_created_at, false;
    return;
  end if;

  select m.id, m.created_at
  into v_id, v_created_at
  from public.guestbook_messages m
  where m.user_id = v_uid
    and m.client_submission_id = p_client_submission_id
  limit 1;

  return query select v_id, v_created_at, true;
end $$;

revoke all on function public.guestbook_submit(text, text, text, uuid) from public, anon, authenticated;
grant execute on function public.guestbook_submit(text, text, text, uuid) to authenticated;

commit;
