-- Approval-required servers: outsiders can read posts only (no members, chat or details).

create or replace function public.is_group_member(target_group uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from public.group_members m
    where m.group_id = target_group and m.profile_id = public.current_profile_id()
  )
$$;

-- Member counts stay visible on server cards even when the member list is private.
create or replace function public.group_member_counts(group_ids uuid[])
returns table (group_id uuid, member_count bigint)
language sql stable security definer set search_path = public as $$
  select m.group_id, count(*)::bigint
  from public.group_members m
  where m.group_id = any(group_ids)
  group by m.group_id
$$;

grant execute on function public.is_group_member(uuid) to authenticated;
grant execute on function public.group_member_counts(uuid[]) to anon, authenticated;

-- Only members (or open servers, or your own row) can read who is in a server.
drop policy if exists "Group membership is readable" on public.group_members;
create policy "Group membership is readable" on public.group_members for select using (
  profile_id = public.current_profile_id()
  or public.is_group_member(group_id)
  or exists (select 1 from public.groups g where g.id = group_id and g.join_mode = 'open')
);

-- Only members can post inside a server (blocks it even if the app is bypassed).
drop policy if exists "Only members post in servers" on public.posts;
create policy "Only members post in servers" on public.posts as restrictive for insert to authenticated with check (
  group_id is null or public.is_group_member(group_id)
);

notify pgrst, 'reload schema';
