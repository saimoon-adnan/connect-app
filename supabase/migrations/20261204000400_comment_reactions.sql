-- Allow each person to react to a comment with one of the supported reactions.
alter table public.comment_likes
  add column if not exists reaction_key text not null default 'like';

do $$ begin
  alter table public.comment_likes
    add constraint comment_likes_reaction_key_check
    check (reaction_key in ('like', 'love', 'haha', 'wow', 'sad', 'angry'));
exception when duplicate_object then null;
end $$;

grant update on public.comment_likes to authenticated;
drop policy if exists "Users update their own comment reaction" on public.comment_likes;
create policy "Users update their own comment reaction" on public.comment_likes
  for update to authenticated
  using (exists (select 1 from public.profiles p where p.id = profile_id and p.auth_user_id = auth.uid()))
  with check (exists (select 1 from public.profiles p where p.id = profile_id and p.auth_user_id = auth.uid()));
