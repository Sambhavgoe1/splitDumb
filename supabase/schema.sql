create extension if not exists pgcrypto;

create table if not exists public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  display_name text not null default '',
  upi_id text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.groups (
  id uuid primary key default gen_random_uuid(),
  name text not null check (length(trim(name)) between 1 and 60),
  category text not null default 'Trip',
  icon text not null default '◎',
  invite_code text not null unique,
  created_by uuid not null references auth.users(id),
  created_at timestamptz not null default now()
);

create table if not exists public.group_members (
  id uuid primary key default gen_random_uuid(),
  group_id uuid not null references public.groups(id) on delete cascade,
  user_id uuid references auth.users(id) on delete set null,
  display_name text not null check (length(trim(display_name)) between 1 and 70),
  role text not null default 'member' check (role in ('admin', 'member')),
  created_at timestamptz not null default now()
);
create unique index if not exists group_members_unique_user_idx on public.group_members(group_id, user_id) where user_id is not null;
create unique index if not exists group_members_unique_placeholder_name_idx on public.group_members(group_id, lower(display_name)) where user_id is null;

create table if not exists public.expenses (
  id uuid primary key default gen_random_uuid(),
  group_id uuid not null references public.groups(id) on delete cascade,
  title text not null check (length(trim(title)) between 1 and 100),
  total_amount numeric(12,2) not null check (total_amount > 0),
  tax_amount numeric(12,2) not null default 0 check (tax_amount >= 0),
  tip_amount numeric(12,2) not null default 0 check (tip_amount >= 0),
  expense_date date not null default current_date,
  category text not null check (category in ('Food', 'Travel', 'Stay', 'Tickets', 'Groceries', 'Other')),
  notes text,
  split_mode text not null check (split_mode in ('equal', 'exact', 'percentages', 'shares', 'itemized')),
  created_by uuid not null references auth.users(id),
  updated_by uuid not null references auth.users(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.expense_payers (
  id uuid primary key default gen_random_uuid(),
  expense_id uuid not null references public.expenses(id) on delete cascade,
  group_id uuid not null references public.groups(id) on delete cascade,
  member_id uuid not null references public.group_members(id) on delete restrict,
  amount numeric(12,2) not null check (amount > 0),
  created_at timestamptz not null default now(),
  unique (expense_id, member_id)
);

create table if not exists public.expense_splits (
  id uuid primary key default gen_random_uuid(),
  expense_id uuid not null references public.expenses(id) on delete cascade,
  group_id uuid not null references public.groups(id) on delete cascade,
  member_id uuid not null references public.group_members(id) on delete restrict,
  amount numeric(12,2) not null check (amount >= 0),
  shares numeric(10,3),
  created_at timestamptz not null default now(),
  unique (expense_id, member_id)
);

create table if not exists public.expense_items (
  id uuid primary key default gen_random_uuid(),
  expense_id uuid not null references public.expenses(id) on delete cascade,
  group_id uuid not null references public.groups(id) on delete cascade,
  title text not null check (length(trim(title)) between 1 and 100),
  amount numeric(12,2) not null check (amount > 0),
  member_ids uuid[] not null check (cardinality(member_ids) > 0),
  position integer not null default 0
);

create table if not exists public.settlements (
  id uuid primary key default gen_random_uuid(),
  group_id uuid not null references public.groups(id) on delete cascade,
  from_member_id uuid not null references public.group_members(id) on delete restrict,
  to_member_id uuid not null references public.group_members(id) on delete restrict,
  amount numeric(12,2) not null check (amount > 0),
  created_by uuid not null references auth.users(id),
  paid_at timestamptz not null default now(),
  check (from_member_id <> to_member_id)
);

create table if not exists public.activity_events (
  id uuid primary key default gen_random_uuid(),
  group_id uuid not null references public.groups(id) on delete cascade,
  actor_id uuid not null references auth.users(id),
  actor_name text not null,
  event_type text not null check (event_type in ('expense_created', 'expense_updated', 'expense_deleted', 'settlement_created')),
  summary text not null,
  expense_id uuid,
  created_at timestamptz not null default now()
);

create index if not exists group_members_group_idx on public.group_members(group_id);
create index if not exists group_members_user_idx on public.group_members(user_id) where user_id is not null;
create index if not exists expenses_group_date_idx on public.expenses(group_id, expense_date desc);
create index if not exists expense_payers_expense_idx on public.expense_payers(expense_id);
create index if not exists expense_payers_group_idx on public.expense_payers(group_id);
create index if not exists expense_splits_expense_idx on public.expense_splits(expense_id);
create index if not exists expense_splits_group_idx on public.expense_splits(group_id);
create index if not exists expense_items_expense_idx on public.expense_items(expense_id, position);
create index if not exists expense_items_group_idx on public.expense_items(group_id);
create index if not exists settlements_group_date_idx on public.settlements(group_id, paid_at desc);
create index if not exists activity_events_group_date_idx on public.activity_events(group_id, created_at desc);

create or replace function public.is_group_member(target_group uuid)
returns boolean language sql stable security definer set search_path = public
as $$ select exists (select 1 from public.group_members where group_id = target_group and user_id = auth.uid()); $$;

create or replace function public.is_group_admin(target_group uuid)
returns boolean language sql stable security definer set search_path = public
as $$ select exists (select 1 from public.group_members where group_id = target_group and user_id = auth.uid() and role = 'admin'); $$;

create or replace function public.is_group_creator(target_group uuid)
returns boolean language sql stable security definer set search_path = public
as $$ select exists (select 1 from public.groups where id = target_group and created_by = auth.uid()); $$;

create or replace function public.create_group_with_owner(
  p_name text,
  p_category text,
  p_icon text,
  p_invite_code text
)
returns uuid
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  created_group_id uuid;
  owner_name text;
begin
  if auth.uid() is null then raise exception 'Sign in before creating a group'; end if;
  select display_name into owner_name from public.profiles where id = auth.uid();
  if owner_name is null or length(trim(owner_name)) = 0 then
    raise exception 'Set your display name before creating a group';
  end if;

  insert into public.groups (name, category, icon, invite_code, created_by)
  values (trim(p_name), trim(p_category), trim(p_icon), trim(p_invite_code), auth.uid())
  returning id into created_group_id;

  insert into public.group_members (group_id, user_id, display_name, role)
  values (created_group_id, auth.uid(), trim(owner_name), 'admin');

  return created_group_id;
end;
$$;

revoke all on function public.create_group_with_owner(text, text, text, text) from public;
revoke all on function public.create_group_with_owner(text, text, text, text) from anon;
grant execute on function public.create_group_with_owner(text, text, text, text) to authenticated;

create or replace function public.join_group_by_invite(target_invite text)
returns uuid language plpgsql security definer set search_path = public
as $$
declare target_group uuid; claimed_id uuid; profile_name text;
begin
  if auth.uid() is null then raise exception 'Authentication required'; end if;
  select g.id into target_group from public.groups g where g.invite_code = trim(target_invite);
  if target_group is null then raise exception 'Invite link not found'; end if;
  if exists (select 1 from public.group_members where group_id = target_group and user_id = auth.uid()) then return target_group; end if;
  select display_name into profile_name from public.profiles where id = auth.uid();
  if profile_name is null or length(trim(profile_name)) = 0 then raise exception 'Set a display name before joining a group'; end if;
  update public.group_members set user_id = auth.uid()
  where id = (select id from public.group_members where group_id = target_group and user_id is null and lower(display_name) = lower(trim(profile_name)) order by created_at limit 1 for update)
  returning id into claimed_id;
  if claimed_id is null then
    insert into public.group_members(group_id, user_id, display_name, role)
      values (target_group, auth.uid(), trim(profile_name), 'member');
  end if;
  return target_group;
end;
$$;
revoke all on function public.join_group_by_invite(text) from public;
grant execute on function public.join_group_by_invite(text) to authenticated;

create or replace function public.touch_updated_at()
returns trigger language plpgsql set search_path = public
as $$ begin new.updated_at = now(); return new; end; $$;

create or replace function public.handle_new_auth_user()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  insert into public.profiles (id, display_name)
  values (
    new.id,
    coalesce(
      nullif(trim(new.raw_user_meta_data ->> 'display_name'), ''),
      nullif(trim(new.raw_user_meta_data ->> 'full_name'), ''),
      nullif(split_part(coalesce(new.email, ''), '@', 1), ''),
      ''
    )
  )
  on conflict (id) do nothing;
  return new;
end;
$$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_auth_user();

drop trigger if exists profiles_touch_updated_at on public.profiles;
create trigger profiles_touch_updated_at before update on public.profiles for each row execute function public.touch_updated_at();
drop trigger if exists expenses_touch_updated_at on public.expenses;
create trigger expenses_touch_updated_at before update on public.expenses for each row execute function public.touch_updated_at();

alter table public.profiles enable row level security;
alter table public.groups enable row level security;
alter table public.group_members enable row level security;
alter table public.expenses enable row level security;
alter table public.expense_payers enable row level security;
alter table public.expense_splits enable row level security;
alter table public.expense_items enable row level security;
alter table public.settlements enable row level security;
alter table public.activity_events enable row level security;

create policy "Profiles are visible to group peers" on public.profiles for select to authenticated using (
  id = auth.uid() or exists (select 1 from public.group_members mine join public.group_members theirs on theirs.group_id = mine.group_id where mine.user_id = auth.uid() and theirs.user_id = profiles.id)
);
create policy "Users insert their own profile" on public.profiles for insert to authenticated with check (id = auth.uid());
create policy "Users update their own profile" on public.profiles for update to authenticated using (id = auth.uid()) with check (id = auth.uid());

create policy "Members read groups" on public.groups for select to authenticated using (public.is_group_member(id));
create policy "Authenticated users create groups" on public.groups for insert to authenticated with check (created_by = auth.uid());
create policy "Group admins update groups" on public.groups for update to authenticated using (public.is_group_admin(id)) with check (public.is_group_admin(id));
create policy "Group admins delete groups" on public.groups for delete to authenticated using (public.is_group_admin(id));

create policy "Members read group roster" on public.group_members for select to authenticated using (public.is_group_member(group_id));
create policy "Admins add members and creators add themselves" on public.group_members for insert to authenticated with check (
  public.is_group_admin(group_id) or (
    user_id = auth.uid() and role = 'admin'
    and public.is_group_creator(group_id)
  )
);
create policy "Admins update group roster" on public.group_members for update to authenticated using (public.is_group_admin(group_id)) with check (public.is_group_admin(group_id));
create policy "Admins remove members" on public.group_members for delete to authenticated using (public.is_group_admin(group_id));
create policy "Members leave groups" on public.group_members for delete to authenticated using (user_id = auth.uid());

create policy "Members read expenses" on public.expenses for select to authenticated using (public.is_group_member(group_id));
create policy "Members create expenses" on public.expenses for insert to authenticated with check (public.is_group_member(group_id) and created_by = auth.uid() and updated_by = auth.uid());
create policy "Members update expenses" on public.expenses for update to authenticated using (public.is_group_member(group_id)) with check (public.is_group_member(group_id) and updated_by = auth.uid());
create policy "Members delete expenses" on public.expenses for delete to authenticated using (public.is_group_member(group_id));

create policy "Members read payers" on public.expense_payers for select to authenticated using (public.is_group_member(group_id) and exists (select 1 from public.expenses e where e.id = expense_id and e.group_id = expense_payers.group_id));
create policy "Members add payers" on public.expense_payers for insert to authenticated with check (public.is_group_member(group_id) and exists (select 1 from public.expenses e join public.group_members m on m.id = member_id where e.id = expense_id and e.group_id = expense_payers.group_id and e.group_id = m.group_id));
create policy "Members update payers" on public.expense_payers for update to authenticated using (public.is_group_member(group_id) and exists (select 1 from public.expenses e where e.id = expense_id and e.group_id = expense_payers.group_id)) with check (public.is_group_member(group_id) and exists (select 1 from public.expenses e join public.group_members m on m.id = member_id where e.id = expense_id and e.group_id = expense_payers.group_id and e.group_id = m.group_id));
create policy "Members delete payers" on public.expense_payers for delete to authenticated using (public.is_group_member(group_id) and exists (select 1 from public.expenses e where e.id = expense_id and e.group_id = expense_payers.group_id));

create policy "Members read splits" on public.expense_splits for select to authenticated using (public.is_group_member(group_id) and exists (select 1 from public.expenses e where e.id = expense_id and e.group_id = expense_splits.group_id));
create policy "Members add splits" on public.expense_splits for insert to authenticated with check (public.is_group_member(group_id) and exists (select 1 from public.expenses e join public.group_members m on m.id = member_id where e.id = expense_id and e.group_id = expense_splits.group_id and e.group_id = m.group_id));
create policy "Members update splits" on public.expense_splits for update to authenticated using (public.is_group_member(group_id) and exists (select 1 from public.expenses e where e.id = expense_id and e.group_id = expense_splits.group_id)) with check (public.is_group_member(group_id) and exists (select 1 from public.expenses e join public.group_members m on m.id = member_id where e.id = expense_id and e.group_id = expense_splits.group_id and e.group_id = m.group_id));
create policy "Members delete splits" on public.expense_splits for delete to authenticated using (public.is_group_member(group_id) and exists (select 1 from public.expenses e where e.id = expense_id and e.group_id = expense_splits.group_id));

create policy "Members read expense items" on public.expense_items for select to authenticated using (
  public.is_group_member(group_id) and exists (select 1 from public.expenses e where e.id = expense_id and e.group_id = expense_items.group_id)
);
create policy "Members add expense items" on public.expense_items for insert to authenticated with check (
  exists (
    select 1 from public.expenses e where e.id = expense_id and e.group_id = expense_items.group_id and public.is_group_member(e.group_id)
      and not exists (
        select 1 from unnest(member_ids) assigned(member_id)
        left join public.group_members m on m.id = assigned.member_id
        where m.id is null or m.group_id <> e.group_id
      )
  )
);
create policy "Members update expense items" on public.expense_items for update to authenticated using (
  public.is_group_member(group_id) and exists (select 1 from public.expenses e where e.id = expense_id and e.group_id = expense_items.group_id)
) with check (
  exists (
    select 1 from public.expenses e where e.id = expense_id and e.group_id = expense_items.group_id and public.is_group_member(e.group_id)
      and not exists (
        select 1 from unnest(member_ids) assigned(member_id)
        left join public.group_members m on m.id = assigned.member_id
        where m.id is null or m.group_id <> e.group_id
      )
  )
);
create policy "Members delete expense items" on public.expense_items for delete to authenticated using (
  public.is_group_member(group_id) and exists (select 1 from public.expenses e where e.id = expense_id and e.group_id = expense_items.group_id)
);

create policy "Members read settlements" on public.settlements for select to authenticated using (public.is_group_member(group_id));
create policy "Members create settlements" on public.settlements for insert to authenticated with check (
  public.is_group_member(group_id) and created_by = auth.uid()
  and exists (select 1 from public.group_members m where m.id = from_member_id and m.group_id = settlements.group_id)
  and exists (select 1 from public.group_members m where m.id = to_member_id and m.group_id = settlements.group_id)
);
create policy "Members delete settlements" on public.settlements for delete to authenticated using (public.is_group_member(group_id));

create policy "Members read activity" on public.activity_events for select to authenticated using (public.is_group_member(group_id));
create policy "Members add activity" on public.activity_events for insert to authenticated with check (public.is_group_member(group_id) and actor_id = auth.uid());

do $$
declare table_name text;
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    foreach table_name in array array['group_members', 'expenses', 'expense_payers', 'expense_splits', 'expense_items', 'settlements', 'activity_events'] loop
      if not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = table_name) then
        execute format('alter publication supabase_realtime add table public.%I', table_name);
      end if;
    end loop;
  end if;
end;
$$;