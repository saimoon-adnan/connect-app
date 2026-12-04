-- Continue accepting legacy Supabase URLs while allowing the same owner-scoped
-- path (`<auth uid>/stories/...`) on the new B2 public media base URL.
drop policy if exists "Members create their own campus stories" on public.stories;
create policy "Members create their own campus stories" on public.stories
for insert to authenticated with check (
  exists (
    select 1 from public.profiles author
    where author.id = stories.author_id and author.auth_user_id = auth.uid()
  )
  and image_url like ('%/' || auth.uid()::text || '/stories/%')
);
