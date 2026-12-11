create policy "Members leave groups" on public.group_members
  for delete
  to authenticated
  using (user_id = auth.uid());
