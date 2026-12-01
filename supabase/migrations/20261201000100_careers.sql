-- Careers: posters can delete/manage their postings and triage applicants,
-- and opportunities can be reported.

create index if not exists opportunity_applications_opportunity_idx on public.opportunity_applications (opportunity_id, created_at desc);
create index if not exists opportunity_applications_applicant_idx on public.opportunity_applications (applicant_id);

-- Posters can delete their own opportunities.
drop policy if exists "Opportunity creators delete opportunities" on public.opportunities;
create policy "Opportunity creators delete opportunities" on public.opportunities for delete to authenticated using (
  exists (select 1 from public.profiles p where p.id = created_by and p.auth_user_id = auth.uid())
);

-- Posters can see who applied to their opportunities.
drop policy if exists "Posters read applications to their opportunities" on public.opportunity_applications;
create policy "Posters read applications to their opportunities" on public.opportunity_applications for select to authenticated using (
  exists (select 1 from public.opportunities o where o.id = opportunity_id and o.created_by = public.current_profile_id())
);

-- Posters can move applications through review / accepted / declined.
drop policy if exists "Posters triage applications" on public.opportunity_applications;
create policy "Posters triage applications" on public.opportunity_applications for update to authenticated using (
  exists (select 1 from public.opportunities o where o.id = opportunity_id and o.created_by = public.current_profile_id())
) with check (
  status in ('submitted', 'reviewing', 'accepted', 'declined')
  and exists (select 1 from public.opportunities o where o.id = opportunity_id and o.created_by = public.current_profile_id())
);

-- Basic input limits (not valid = only checked for new and edited rows).
alter table public.opportunities drop constraint if exists opportunities_title_len;
alter table public.opportunities add constraint opportunities_title_len check (char_length(title) between 3 and 120) not valid;
alter table public.opportunities drop constraint if exists opportunities_company_len;
alter table public.opportunities add constraint opportunities_company_len check (char_length(company) between 1 and 100) not valid;
alter table public.opportunities drop constraint if exists opportunities_location_len;
alter table public.opportunities add constraint opportunities_location_len check (char_length(location) <= 100) not valid;
alter table public.opportunities drop constraint if exists opportunities_description_len;
alter table public.opportunities add constraint opportunities_description_len check (char_length(description) <= 4000) not valid;
-- Only web links may be stored (blocks javascript: and similar).
alter table public.opportunities drop constraint if exists opportunities_application_url_check;
alter table public.opportunities add constraint opportunities_application_url_check check (application_url is null or (char_length(application_url) <= 500 and application_url ~* '^https?://')) not valid;

-- Allow reporting opportunities (scam postings).
alter table public.reports drop constraint if exists reports_target_type_check;
alter table public.reports add constraint reports_target_type_check check (target_type in ('post', 'comment', 'profile', 'message', 'opportunity'));
