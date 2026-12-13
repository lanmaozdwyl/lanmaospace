-- 声景混音收藏云同步（幂等迁移，可重复执行）
-- 在 Supabase Dashboard -> SQL Editor 中执行此文件，随后再执行 supabase/schema-version.sql。

create table if not exists public.user_ambient_favorites (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  name text not null,
  config jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now(),
  deleted_at timestamptz null,
  unique (user_id, name)
);

create index if not exists idx_user_ambient_favorites_user_updated
  on public.user_ambient_favorites (user_id, updated_at desc);

alter table public.user_ambient_favorites enable row level security;

revoke all on public.user_ambient_favorites from anon, public;
grant select, insert, update, delete on public.user_ambient_favorites to authenticated;

drop policy if exists ambient_favorites_owner on public.user_ambient_favorites;
create policy ambient_favorites_owner
  on public.user_ambient_favorites
  for all
  to authenticated
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

create or replace function public.enforce_ambient_favorites_limit()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_active_count integer;
  v_total_count integer;
begin
  if tg_op = 'UPDATE' and new.user_id is distinct from old.user_id then
    raise exception '不能变更收藏所属账号。';
  end if;

  if new.name is null then
    raise exception '收藏名称不能为空。';
  end if;
  new.name := btrim(new.name);
  if char_length(new.name) < 1 or char_length(new.name) > 32 then
    raise exception '收藏名称长度需在 1 到 32 个字符之间。';
  end if;

  if new.config is null or jsonb_typeof(new.config) <> 'object' then
    raise exception '收藏配置格式无效。';
  end if;
  if pg_column_size(new.config) > 4096 then
    raise exception '收藏配置体积超出限制（4 KB）。';
  end if;
  if new.deleted_at is null and (
    jsonb_typeof(new.config -> 'main') <> 'string'
    or char_length(btrim(new.config ->> 'main')) = 0
    or jsonb_typeof(new.config -> 'tracks') <> 'array'
    or jsonb_array_length(new.config -> 'tracks') <> 2
  ) then
    raise exception '有效收藏必须包含主声景与双轨配置。';
  end if;

  if new.updated_at is null or new.updated_at > now() + interval '5 minutes' then
    new.updated_at := now();
  end if;
  if new.deleted_at is not null and new.deleted_at > now() + interval '5 minutes' then
    new.deleted_at := now();
  end if;

  if tg_op = 'INSERT' then
    delete from public.user_ambient_favorites
    where user_id = new.user_id
      and deleted_at is not null
      and deleted_at < now() - interval '90 days'
      and name <> new.name;
  end if;

  if new.deleted_at is null then
    select count(*)
      into v_active_count
    from public.user_ambient_favorites
    where user_id = new.user_id
      and deleted_at is null
      and (
        (tg_op = 'INSERT' and name <> new.name)
        or (tg_op = 'UPDATE' and id <> old.id)
      );

    if v_active_count >= 50 then
      raise exception '每位成员最多可同步 50 个声景收藏。';
    end if;
  end if;

  select count(*)
    into v_total_count
  from public.user_ambient_favorites
  where user_id = new.user_id
    and (
      (tg_op = 'INSERT' and name <> new.name)
      or (tg_op = 'UPDATE' and id <> old.id)
    );

  if v_total_count >= 120 then
    raise exception '云端收藏记录（含墓碑）已达上限（120 条）。';
  end if;

  return new;
end;
$$;

revoke all on function public.enforce_ambient_favorites_limit() from public, anon, authenticated;

drop trigger if exists trg_enforce_ambient_favorites_limit on public.user_ambient_favorites;
create trigger trg_enforce_ambient_favorites_limit
  before insert or update on public.user_ambient_favorites
  for each row execute function public.enforce_ambient_favorites_limit();
