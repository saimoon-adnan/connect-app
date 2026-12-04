-- Persist reposts as feed entries while retaining a foreign key to the original.
alter table public.posts
  add column if not exists repost_of uuid references public.posts(id) on delete cascade;

create unique index if not exists posts_author_repost_unique
  on public.posts (author_id, repost_of)
  where repost_of is not null;

create or replace function public.repost_post(target_post uuid)
returns uuid
language plpgsql
security invoker
set search_path = public
as $$
declare
  me uuid := public.current_profile_id();
  source public.posts%rowtype;
  result_id uuid;
begin
  if me is null then raise exception 'Sign in to repost.'; end if;

  select * into source
  from public.posts
  where id = target_post and repost_of is null;

  if not found then raise exception 'This post can no longer be reposted.'; end if;
  if source.author_id = me then raise exception 'You cannot repost your own post.'; end if;

  insert into public.posts (author_id, university_id, body, tag, audience, repost_of)
  values (me, source.university_id, '', source.tag, source.audience, source.id)
  on conflict (author_id, repost_of) where repost_of is not null do nothing
  returning id into result_id;

  if result_id is null then
    select id into result_id from public.posts where author_id = me and repost_of = source.id;
  end if;

  return result_id;
end;
$$;
revoke all on function public.repost_post(uuid) from public;
grant execute on function public.repost_post(uuid) to authenticated;

-- A report can hide an author's posts for just the reporting member without
-- blocking messages, connections, or other interactions.
create table if not exists public.feed_hidden_profiles (
  viewer_id uuid not null references public.profiles(id) on delete cascade,
  hidden_profile_id uuid not null references public.profiles(id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (viewer_id, hidden_profile_id),
  check (viewer_id <> hidden_profile_id)
);

alter table public.feed_hidden_profiles enable row level security;
grant select, insert, delete on public.feed_hidden_profiles to authenticated;

drop policy if exists "Members read their hidden feed profiles" on public.feed_hidden_profiles;
create policy "Members read their hidden feed profiles" on public.feed_hidden_profiles
  for select to authenticated using (viewer_id = public.current_profile_id());

drop policy if exists "Members hide feed profiles as themselves" on public.feed_hidden_profiles;
create policy "Members hide feed profiles as themselves" on public.feed_hidden_profiles
  for insert to authenticated with check (viewer_id = public.current_profile_id());

drop policy if exists "Members unhide their feed profiles" on public.feed_hidden_profiles;
create policy "Members unhide their feed profiles" on public.feed_hidden_profiles
  for delete to authenticated using (viewer_id = public.current_profile_id());

notify pgrst, 'reload schema';
