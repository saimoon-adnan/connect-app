-- Threaded comment replies, reactions, and mention notifications.
alter table public.comments add column if not exists parent_comment_id uuid references public.comments(id) on delete cascade;
create index if not exists comments_parent_created_idx on public.comments(parent_comment_id, created_at);

create table if not exists public.comment_likes (
  comment_id uuid not null references public.comments(id) on delete cascade,
  profile_id uuid not null references public.profiles(id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (comment_id, profile_id)
);
alter table public.comment_likes enable row level security;
grant select on public.comment_likes to anon, authenticated;
grant insert, delete on public.comment_likes to authenticated;
drop policy if exists "Comment reactions are readable with comments" on public.comment_likes;
create policy "Comment reactions are readable with comments" on public.comment_likes for select to authenticated using (exists (select 1 from public.comments c where c.id = comment_id));
drop policy if exists "Users react as themselves" on public.comment_likes;
create policy "Users react as themselves" on public.comment_likes for insert to authenticated with check (exists (select 1 from public.profiles p where p.id = profile_id and p.auth_user_id = auth.uid()));
drop policy if exists "Users remove their own comment reactions" on public.comment_likes;
create policy "Users remove their own comment reactions" on public.comment_likes for delete to authenticated using (exists (select 1 from public.profiles p where p.id = profile_id and p.auth_user_id = auth.uid()));

create table if not exists public.comment_mentions (
  comment_id uuid not null references public.comments(id) on delete cascade,
  mentioned_profile_id uuid not null references public.profiles(id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (comment_id, mentioned_profile_id)
);
alter table public.comment_mentions enable row level security;
grant insert on public.comment_mentions to authenticated;
drop policy if exists "Comment authors add mentions" on public.comment_mentions;
create policy "Comment authors add mentions" on public.comment_mentions for insert to authenticated with check (exists (select 1 from public.comments c join public.profiles p on p.id = c.author_id where c.id = comment_id and p.auth_user_id = auth.uid()));

create or replace function public.create_comment(target_post uuid, comment_body text, parent_comment uuid default null, mentioned_profiles uuid[] default '{}'::uuid[])
returns uuid language plpgsql set search_path = public as $$
declare actor_profile uuid; created_comment uuid; mentioned_profile uuid;
begin
  select id into actor_profile from public.profiles where auth_user_id = auth.uid();
  if actor_profile is null then raise exception 'Sign in to comment'; end if;
  if parent_comment is not null and not exists (select 1 from public.comments where id = parent_comment and post_id = target_post) then raise exception 'Reply target does not belong to this post'; end if;
  insert into public.comments(post_id, author_id, body, parent_comment_id) values(target_post, actor_profile, trim(comment_body), parent_comment) returning id into created_comment;
  foreach mentioned_profile in array coalesce(mentioned_profiles, '{}'::uuid[]) loop
    if mentioned_profile <> actor_profile then
      insert into public.comment_mentions(comment_id, mentioned_profile_id) values(created_comment, mentioned_profile) on conflict do nothing;
    end if;
  end loop;
  return created_comment;
end;
$$;
revoke all on function public.create_comment(uuid, text, uuid, uuid[]) from public;
grant execute on function public.create_comment(uuid, text, uuid, uuid[]) to authenticated;

create or replace function public.notify_comment_reply()
returns trigger language plpgsql security definer set search_path = public as $$
declare target_profile_id uuid;
begin
  if new.parent_comment_id is not null then
    select author_id into target_profile_id from public.comments where id = new.parent_comment_id;
    if target_profile_id is not null and target_profile_id <> new.author_id then
      insert into public.notifications(recipient_id, actor_id, kind, body) values(target_profile_id, new.author_id, 'post_comment_reply', 'replied to your comment');
    end if;
  end if;
  return new;
end;
$$;
drop trigger if exists comment_reply_notification on public.comments;
create trigger comment_reply_notification after insert on public.comments for each row execute function public.notify_comment_reply();

create or replace function public.notify_comment_mention()
returns trigger language plpgsql security definer set search_path = public as $$
declare comment_author uuid;
begin
  select author_id into comment_author from public.comments where id = new.comment_id;
  if comment_author is not null and comment_author <> new.mentioned_profile_id then
    insert into public.notifications(recipient_id, actor_id, kind, body) values(new.mentioned_profile_id, comment_author, 'post_comment_mention', 'mentioned you in a comment');
  end if;
  return new;
end;
$$;
drop trigger if exists comment_mention_notification on public.comment_mentions;
create trigger comment_mention_notification after insert on public.comment_mentions for each row execute function public.notify_comment_mention();
