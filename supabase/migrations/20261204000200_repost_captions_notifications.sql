-- Add optional captions to reposts and notify the author of the original post.
drop function if exists public.repost_post(uuid);

create or replace function public.repost_post(target_post uuid, caption_text text default '')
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
  if char_length(coalesce(caption_text, '')) > 1000 then raise exception 'Caption must be 1000 characters or fewer.'; end if;

  select * into source
  from public.posts
  where id = target_post and repost_of is null;

  if not found then raise exception 'This post can no longer be reposted.'; end if;
  if source.author_id = me then raise exception 'You cannot repost your own post.'; end if;

  insert into public.posts (author_id, university_id, body, tag, audience, repost_of)
  values (me, source.university_id, btrim(coalesce(caption_text, '')), source.tag, source.audience, source.id)
  on conflict (author_id, repost_of) where repost_of is not null
  do update set body = excluded.body, updated_at = now()
  returning id into result_id;

  return result_id;
end;
$$;
revoke all on function public.repost_post(uuid, text) from public;
grant execute on function public.repost_post(uuid, text) to authenticated;

create or replace function public.notify_post_repost()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  original_author uuid;
begin
  if new.repost_of is null then return new; end if;

  select author_id into original_author
  from public.posts
  where id = new.repost_of;

  if original_author is not null and original_author <> new.author_id then
    insert into public.notifications (recipient_id, actor_id, kind, body)
    values (original_author, new.author_id, 'post_repost', 'reposted your post');
  end if;

  return new;
end;
$$;
revoke all on function public.notify_post_repost() from public;

drop trigger if exists post_repost_notification on public.posts;
create trigger post_repost_notification
after insert on public.posts
for each row when (new.repost_of is not null)
execute function public.notify_post_repost();

notify pgrst, 'reload schema';
