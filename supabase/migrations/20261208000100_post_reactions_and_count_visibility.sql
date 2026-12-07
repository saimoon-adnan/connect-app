-- Store each post reaction and its optional visible-count preference.
alter table public.post_likes
  add column if not exists reaction text not null default 'like';

do $$ begin
  alter table public.post_likes
    add constraint post_likes_reaction_check
    check (reaction in ('like', 'love', 'haha', 'wow', 'sad', 'angry'));
exception when duplicate_object then null;
end $$;

grant update on public.post_likes to authenticated;
drop policy if exists "Users update their own post reaction" on public.post_likes;
create policy "Users update their own post reaction" on public.post_likes
  for update to authenticated
  using (exists (select 1 from public.profiles p where p.id = profile_id and p.auth_user_id = auth.uid()))
  with check (exists (select 1 from public.profiles p where p.id = profile_id and p.auth_user_id = auth.uid()));

alter table public.posts
  add column if not exists hide_like_count boolean not null default false;