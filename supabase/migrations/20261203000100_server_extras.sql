-- Campus servers: events tab, chat channels, pinned post, join questions.
-- Needs the earlier server migrations (current_profile_id, is_group_manager, is_group_member). Safe to run twice.

-- ============================ CHAT CHANNELS ============================
create table if not exists public.group_channels (
  id uuid primary key default gen_random_uuid(),
  group_id uuid not null references public.groups(id) on delete cascade,
  name text not null check (name ~ '^[a-z0-9][a-z0-9-]{1,23}$'),
  kind text not null default 'custom' check (kind in ('general', 'announcements', 'custom')),
  admin_only boolean not null default false,
  position int not null default 0,
  created_at timestamptz not null default now(),
  unique (group_id, name)
);
alter table public.group_channels enable row level security;
grant select on public.group_channels to authenticated;

drop policy if exists "Members read server channels" on public.group_channels;
create policy "Members read server channels" on public.group_channels for select to authenticated
  using (public.is_group_member(group_id));

create or replace function public.ensure_default_channels(target_group uuid)
returns void language plpgsql security definer set search_path = public as $$
begin
  insert into public.group_channels (group_id, name, kind, admin_only, position)
  values (target_group, 'general', 'general', false, 0)
  on conflict (group_id, name) do nothing;
  insert into public.group_channels (group_id, name, kind, admin_only, position)
  values (target_group, 'announcements', 'announcements', true, 1)
  on conflict (group_id, name) do nothing;
end $$;

create or replace function public.groups_default_channels_trigger()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  perform public.ensure_default_channels(new.id);
  return new;
end $$;

drop trigger if exists groups_default_channels on public.groups;
create trigger groups_default_channels after insert on public.groups
  for each row execute function public.groups_default_channels_trigger();

-- Existing servers get #general and #announcements; their old messages move into #general.
select public.ensure_default_channels(id) from public.groups;

alter table public.group_messages add column if not exists channel_id uuid references public.group_channels(id) on delete cascade;
create index if not exists group_messages_channel_idx on public.group_messages (channel_id, created_at desc);
update public.group_messages m
  set channel_id = c.id
  from public.group_channels c
  where c.group_id = m.group_id and c.kind = 'general' and m.channel_id is null;

-- Admin-only channels (like #announcements): only owner, admins and moderators can post there.
drop policy if exists "Admin only channels" on public.group_messages;
create policy "Admin only channels" on public.group_messages as restrictive for insert to authenticated
  with check (
    channel_id is null
    or exists (
      select 1 from public.group_channels c
      where c.id = group_messages.channel_id
        and c.group_id = group_messages.group_id
        and (not c.admin_only or public.is_group_manager(c.group_id))
    )
  );

create or replace function public.create_group_channel(target_group uuid, channel_name text, only_admins boolean default false)
returns uuid language plpgsql security definer set search_path = public as $$
declare
  clean text := regexp_replace(lower(btrim(coalesce(channel_name, ''))), '[^a-z0-9]+', '-', 'g');
  new_id uuid;
begin
  clean := btrim(clean, '-');
  if not exists (select 1 from public.groups g where g.id = target_group and g.owner_id = public.current_profile_id()) then
    raise exception 'Only the owner can add channels.';
  end if;
  if clean !~ '^[a-z0-9][a-z0-9-]{1,23}$' then
    raise exception 'Channel names need 2 to 24 letters or numbers.';
  end if;
  if (select count(*) from public.group_channels where group_id = target_group) >= 8 then
    raise exception 'A server can have up to 8 channels.';
  end if;
  insert into public.group_channels (group_id, name, kind, admin_only, position)
  values (target_group, clean, 'custom', coalesce(only_admins, false),
          (select coalesce(max(position), 0) + 1 from public.group_channels where group_id = target_group))
  returning id into new_id;
  return new_id;
end $$;

create or replace function public.delete_group_channel(target_channel uuid)
returns void language plpgsql security definer set search_path = public as $$
begin
  delete from public.group_channels c
  where c.id = target_channel and c.kind = 'custom'
    and exists (select 1 from public.groups g where g.id = c.group_id and g.owner_id = public.current_profile_id());
end $$;

grant execute on function public.create_group_channel(uuid, text, boolean) to authenticated;
grant execute on function public.delete_group_channel(uuid) to authenticated;

-- ============================ PINNED POST ============================
alter table public.groups add column if not exists pinned_post_id uuid references public.posts(id) on delete set null;

create or replace function public.set_group_pinned_post(target_group uuid, target_post uuid)
returns void language plpgsql security definer set search_path = public as $$
begin
  if not public.is_group_manager(target_group) then raise exception 'Only admins can pin posts.'; end if;
  if target_post is not null and not exists (select 1 from public.posts p where p.id = target_post and p.group_id = target_group) then
    raise exception 'That post does not belong to this server.';
  end if;
  update public.groups set pinned_post_id = target_post where id = target_group;
end $$;
grant execute on function public.set_group_pinned_post(uuid, uuid) to authenticated;

-- ============================ JOIN QUESTIONS ============================
alter table public.groups add column if not exists join_questions text[] not null default '{}';
alter table public.groups drop constraint if exists groups_join_questions_check;
alter table public.groups add constraint groups_join_questions_check check (coalesce(array_length(join_questions, 1), 0) <= 2);

alter table public.group_join_requests add column if not exists answers jsonb not null default '[]'::jsonb;

-- answers = [{"q": "...", "a": "..."}]
create or replace function public.request_join_with_answers(target_group uuid, answers jsonb default '[]'::jsonb)
returns text language plpgsql security definer set search_path = public as $$
declare
  me uuid := public.current_profile_id();
  g public.groups%rowtype;
  clean jsonb := '[]'::jsonb;
  item jsonb;
  qa text;
  first_answer text := '';
begin
  if me is null then raise exception 'Sign in first.'; end if;
  select * into g from public.groups where id = target_group;
  if not found then raise exception 'This server no longer exists.'; end if;
  if exists (select 1 from public.group_members where group_id = target_group and profile_id = me) then return 'joined'; end if;

  if g.join_mode = 'open' then
    insert into public.group_members (group_id, profile_id) values (target_group, me) on conflict do nothing;
    return 'joined';
  end if;

  if jsonb_typeof(coalesce(answers, '[]'::jsonb)) <> 'array' then raise exception 'Invalid answers.'; end if;
  for item in select * from jsonb_array_elements(coalesce(answers, '[]'::jsonb)) loop
    qa := left(btrim(coalesce(item->>'a', '')), 300);
    clean := clean || jsonb_build_array(jsonb_build_object('q', left(coalesce(item->>'q', ''), 120), 'a', qa));
    if first_answer = '' then first_answer := qa; end if;
  end loop;
  if coalesce(array_length(g.join_questions, 1), 0) > 0 and jsonb_array_length(clean) < array_length(g.join_questions, 1) then
    raise exception 'Please answer every question.';
  end if;
  if exists (select 1 from jsonb_array_elements(clean) e where btrim(e->>'a') = '') and coalesce(array_length(g.join_questions, 1), 0) > 0 then
    raise exception 'Please answer every question.';
  end if;

  insert into public.group_join_requests (group_id, profile_id, message, status, answers)
  values (target_group, me, left(first_answer, 300), 'pending', clean)
  on conflict (group_id, profile_id) do update
    set status = 'pending', message = excluded.message, answers = excluded.answers,
        created_at = now(), decided_at = null, decided_by = null;

  insert into public.notifications (recipient_id, actor_id, kind, body)
  select distinct r.pid, me, 'server_request', 'asked to join ' || g.name
  from (
    select g.owner_id as pid
    union
    select profile_id from public.group_members where group_id = target_group and role in ('admin', 'moderator')
  ) r
  where r.pid is not null and r.pid <> me;
  return 'pending';
end $$;
grant execute on function public.request_join_with_answers(uuid, jsonb) to authenticated;

-- ============================ EVENTS ============================
-- Only owner/admins/moderators can create or remove a server's events.
drop policy if exists "Only managers create server events" on public.events;
create policy "Only managers create server events" on public.events as restrictive for insert to authenticated
  with check (group_id is null or public.is_group_manager(group_id));

drop policy if exists "Managers and creators delete events" on public.events;
create policy "Managers and creators delete events" on public.events for delete to authenticated
  using (
    created_by = public.current_profile_id()
    or (group_id is not null and public.is_group_manager(group_id))
  );

create index if not exists events_group_idx on public.events (group_id, starts_at);

-- "Going" counts (people can only read their own registration rows, so counting needs this function).
create or replace function public.event_going_counts(event_ids uuid[])
returns table (event_id uuid, going bigint)
language sql stable security definer set search_path = public as $$
  select r.event_id, count(*)::bigint
  from public.event_registrations r
  where r.event_id = any(event_ids)
  group by r.event_id
$$;
grant execute on function public.event_going_counts(uuid[]) to authenticated;

notify pgrst, 'reload schema';
