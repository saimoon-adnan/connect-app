-- Safety (report + block) and account deletion.
-- Run in the Supabase SQL Editor. Safe to run more than once.

-- Helper (same definition as in the server admin migration, repeated so this file stands alone).
create or replace function public.current_profile_id()
returns uuid language sql stable security definer set search_path = public as $$
  select id from public.profiles where auth_user_id = auth.uid() limit 1
$$;
grant execute on function public.current_profile_id() to authenticated;

-- ============================ BLOCKS ============================
create table if not exists public.user_blocks (
  blocker_id uuid not null references public.profiles(id) on delete cascade,
  blocked_id uuid not null references public.profiles(id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (blocker_id, blocked_id),
  check (blocker_id <> blocked_id)
);
alter table public.user_blocks enable row level security;
grant select, insert, delete on public.user_blocks to authenticated;

drop policy if exists "Users read their blocks" on public.user_blocks;
create policy "Users read their blocks" on public.user_blocks for select to authenticated
  using (blocker_id = public.current_profile_id());
drop policy if exists "Users create their blocks" on public.user_blocks;
create policy "Users create their blocks" on public.user_blocks for insert to authenticated
  with check (blocker_id = public.current_profile_id());
drop policy if exists "Users remove their blocks" on public.user_blocks;
create policy "Users remove their blocks" on public.user_blocks for delete to authenticated
  using (blocker_id = public.current_profile_id());

-- True when either person has blocked the other (works even though users only read their own rows).
create or replace function public.blocked_either_way(a uuid, b uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from public.user_blocks
    where (blocker_id = a and blocked_id = b) or (blocker_id = b and blocked_id = a)
  )
$$;
grant execute on function public.blocked_either_way(uuid, uuid) to authenticated;

-- Block someone: records the block and removes follows and connections between the two people.
create or replace function public.block_user(target uuid)
returns void language plpgsql security definer set search_path = public as $$
declare me uuid := public.current_profile_id();
begin
  if me is null then raise exception 'Sign in first.'; end if;
  if target is null or target = me then raise exception 'You cannot block yourself.'; end if;
  insert into public.user_blocks (blocker_id, blocked_id) values (me, target) on conflict do nothing;
  delete from public.follows
    where (follower_id = me and followed_id = target) or (follower_id = target and followed_id = me);
  delete from public.connection_requests
    where (sender_id = me and recipient_id = target) or (sender_id = target and recipient_id = me);
end $$;
grant execute on function public.block_user(uuid) to authenticated;

-- Nobody can message or send a connection request across a block (in either direction).
drop policy if exists "No messages across blocks" on public.messages;
create policy "No messages across blocks" on public.messages as restrictive for insert to authenticated
  with check (
    not exists (
      select 1 from public.conversation_members cm
      where cm.conversation_id = messages.conversation_id
        and cm.profile_id <> messages.sender_id
        and public.blocked_either_way(cm.profile_id, messages.sender_id)
    )
  );

drop policy if exists "No requests across blocks" on public.connection_requests;
create policy "No requests across blocks" on public.connection_requests as restrictive for insert to authenticated
  with check (not public.blocked_either_way(sender_id, recipient_id));

-- ============================ REPORTS ============================
create table if not exists public.reports (
  id uuid primary key default gen_random_uuid(),
  reporter_id uuid not null references public.profiles(id) on delete cascade,
  target_type text not null check (target_type in ('post', 'comment', 'profile', 'message')),
  target_id uuid not null,
  reported_profile_id uuid references public.profiles(id) on delete set null,
  reason text not null check (reason in ('spam', 'harassment', 'hate', 'sexual', 'violence', 'misinformation', 'scam', 'other')),
  details text not null default '' check (char_length(details) <= 500),
  status text not null default 'open' check (status in ('open', 'reviewing', 'actioned', 'dismissed')),
  created_at timestamptz not null default now(),
  unique (reporter_id, target_type, target_id)
);
create index if not exists reports_status_idx on public.reports (status, created_at desc);
alter table public.reports enable row level security;
grant select, insert on public.reports to authenticated;

drop policy if exists "Users file their own reports" on public.reports;
create policy "Users file their own reports" on public.reports for insert to authenticated
  with check (reporter_id = public.current_profile_id());
drop policy if exists "Users read their own reports" on public.reports;
create policy "Users read their own reports" on public.reports for select to authenticated
  using (reporter_id = public.current_profile_id());

-- ============================ DELETE ACCOUNT ============================
-- Deletes the signed-in user's profile (everything they own cascades) and their login.
-- Servers they own are handed to the longest-standing other member, or deleted if nobody else is in them.
create or replace function public.delete_my_account()
returns void language plpgsql security definer set search_path = public, auth as $$
declare
  me uuid := public.current_profile_id();
  uid uuid := auth.uid();
  g record;
  heir uuid;
begin
  if uid is null then raise exception 'Sign in first.'; end if;

  if me is not null then
    for g in select id from public.groups where owner_id = me loop
      select profile_id into heir
      from public.group_members
      where group_id = g.id and profile_id <> me
      order by case role when 'admin' then 0 when 'moderator' then 1 else 2 end, joined_at
      limit 1;

      if heir is null then
        delete from public.groups where id = g.id;
      else
        update public.groups set owner_id = heir where id = g.id;
        update public.group_members set role = 'member' where group_id = g.id and profile_id = heir;
      end if;
    end loop;

    delete from public.profiles where id = me;
  end if;

  delete from auth.users where id = uid;
end $$;
grant execute on function public.delete_my_account() to authenticated;

notify pgrst, 'reload schema';
