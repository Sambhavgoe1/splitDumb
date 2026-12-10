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