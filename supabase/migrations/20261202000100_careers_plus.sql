-- Careers plus: richer postings, CV + cover note, notifications, alerts, views,
-- deadline reminders, verified posters. Safe to run more than once.
-- Run AFTER 20261201000100_careers.sql.

-- 1) Extra posting details -----------------------------------------------------
alter table public.opportunities
  add column if not exists work_mode text,
  add column if not exists salary text not null default '',
  add column if not exists duration text not null default '',
  add column if not exists experience_level text,
  add column if not exists skills text[] not null default '{}',
  add column if not exists is_filled boolean not null default false;

alter table public.opportunities drop constraint if exists opportunities_work_mode_check;
alter table public.opportunities add constraint opportunities_work_mode_check check (work_mode is null or work_mode in ('Onsite', 'Remote', 'Hybrid')) not valid;
alter table public.opportunities drop constraint if exists opportunities_experience_check;
alter table public.opportunities add constraint opportunities_experience_check check (experience_level is null or experience_level in ('Entry level', 'Mid level', 'Senior')) not valid;
alter table public.opportunities drop constraint if exists opportunities_salary_len;
alter table public.opportunities add constraint opportunities_salary_len check (char_length(salary) <= 100) not valid;
alter table public.opportunities drop constraint if exists opportunities_duration_len;
alter table public.opportunities add constraint opportunities_duration_len check (char_length(duration) <= 60) not valid;
alter table public.opportunities drop constraint if exists opportunities_skills_len;
alter table public.opportunities add constraint opportunities_skills_len check (cardinality(skills) <= 10) not valid;

-- 2) Verified posters (only an admin / SQL editor can change this) ---------------
alter table public.profiles add column if not exists is_verified boolean not null default false;

create or replace function public.protect_profile_verification()
returns trigger language plpgsql as $$
begin
  if auth.uid() is not null then
    if tg_op = 'INSERT' then new.is_verified := false; else new.is_verified := old.is_verified; end if;
  end if;
  return new;
end;
$$;
drop trigger if exists profiles_protect_verification on public.profiles;
create trigger profiles_protect_verification before insert or update on public.profiles
  for each row execute function public.protect_profile_verification();

-- 3) Cover note + CV on applications ------------------------------------------
alter table public.opportunity_applications
  add column if not exists cover_note text not null default '',
  add column if not exists cv_path text,
  add column if not exists cv_name text;
alter table public.opportunity_applications drop constraint if exists opportunity_applications_note_len;
alter table public.opportunity_applications add constraint opportunity_applications_note_len check (char_length(cover_note) <= 1000) not valid;

-- Applicants always start as "submitted" and cannot change their own status;
-- posters can only change the status (nothing else on the application).
create or replace function public.guard_opportunity_applications()
returns trigger language plpgsql as $$
begin
  if auth.uid() is null then return new; end if;
  if tg_op = 'INSERT' then
    new.status := 'submitted';
  elsif public.current_profile_id() = old.applicant_id then
    new.status := old.status;
    new.opportunity_id := old.opportunity_id;
    new.applicant_id := old.applicant_id;
  else
    new.opportunity_id := old.opportunity_id;
    new.applicant_id := old.applicant_id;
    new.cover_note := old.cover_note;
    new.cv_path := old.cv_path;
    new.cv_name := old.cv_name;
    new.created_at := old.created_at;
  end if;
  return new;
end;
$$;
drop trigger if exists opportunity_applications_guard on public.opportunity_applications;
create trigger opportunity_applications_guard before insert or update on public.opportunity_applications
  for each row execute function public.guard_opportunity_applications();

-- Private bucket for CVs: applicants upload to their own folder, posters can read
-- the CV of people who applied to their opportunities.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('application-cvs', 'application-cvs', false, 5242880,
  array['application/pdf', 'application/msword', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'])
on conflict (id) do update set public = false, file_size_limit = excluded.file_size_limit, allowed_mime_types = excluded.allowed_mime_types;

drop policy if exists "Applicants upload their CVs" on storage.objects;
create policy "Applicants upload their CVs" on storage.objects for insert to authenticated
  with check (bucket_id = 'application-cvs' and (storage.foldername(name))[1] = auth.uid()::text);

drop policy if exists "Applicants and posters read CVs" on storage.objects;
create policy "Applicants and posters read CVs" on storage.objects for select to authenticated
  using (
    bucket_id = 'application-cvs'
    and (
      (storage.foldername(name))[1] = auth.uid()::text
      or exists (
        select 1 from public.opportunity_applications a
        join public.opportunities o on o.id = a.opportunity_id
        where a.cv_path = storage.objects.name and o.created_by = public.current_profile_id()
      )
    )
  );

drop policy if exists "Applicants delete their CVs" on storage.objects;
create policy "Applicants delete their CVs" on storage.objects for delete to authenticated
  using (bucket_id = 'application-cvs' and (storage.foldername(name))[1] = auth.uid()::text);

-- 4) Notifications: someone applied / status changed -------------------------------
create or replace function public.notify_opportunity_application()
returns trigger language plpgsql security definer set search_path = public as $$
declare opp record;
begin
  select id, title, created_by into opp from public.opportunities where id = new.opportunity_id;
  if opp.id is null then return new; end if;
  if tg_op = 'INSERT' then
    if opp.created_by is not null and opp.created_by <> new.applicant_id then
      insert into public.notifications (recipient_id, actor_id, kind, body)
      values (opp.created_by, new.applicant_id, 'opportunity_apply', 'applied to your opportunity "' || left(opp.title, 80) || '"');
    end if;
  elsif new.status is distinct from old.status and new.status in ('reviewing', 'accepted', 'declined') then
    insert into public.notifications (recipient_id, actor_id, kind, body)
    values (
      new.applicant_id, opp.created_by, 'opportunity_status',
      case new.status
        when 'reviewing' then 'is reviewing your application for "' || left(opp.title, 80) || '"'
        when 'accepted' then 'accepted your application for "' || left(opp.title, 80) || '"'
        else 'updated your application for "' || left(opp.title, 80) || '": not selected this time'
      end
    );
  end if;
  return new;
end;
$$;
drop trigger if exists opportunity_application_notify on public.opportunity_applications;
create trigger opportunity_application_notify after insert or update on public.opportunity_applications
  for each row execute function public.notify_opportunity_application();

-- 5) Views (one per person per posting; only the poster can read them) -------------
create table if not exists public.opportunity_views (
  opportunity_id uuid not null references public.opportunities(id) on delete cascade,
  viewer_id uuid not null references public.profiles(id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (opportunity_id, viewer_id)
);
alter table public.opportunity_views enable row level security;
grant select, insert on public.opportunity_views to authenticated;
drop policy if exists "Members record their own views" on public.opportunity_views;
create policy "Members record their own views" on public.opportunity_views for insert to authenticated
  with check (viewer_id = public.current_profile_id());
drop policy if exists "Posters read views of their opportunities" on public.opportunity_views;
create policy "Posters read views of their opportunities" on public.opportunity_views for select to authenticated
  using (exists (select 1 from public.opportunities o where o.id = opportunity_id and o.created_by = public.current_profile_id()));

-- 6) Job alerts ---------------------------------------------------------------------
create table if not exists public.opportunity_alerts (
  id uuid primary key default gen_random_uuid(),
  profile_id uuid not null references public.profiles(id) on delete cascade,
  type text,
  keyword text check (keyword is null or char_length(keyword) <= 60),
  location text check (location is null or char_length(location) <= 60),
  work_mode text,
  created_at timestamptz not null default now()
);
alter table public.opportunity_alerts enable row level security;
grant select, insert, delete on public.opportunity_alerts to authenticated;
drop policy if exists "Members read their alerts" on public.opportunity_alerts;
create policy "Members read their alerts" on public.opportunity_alerts for select to authenticated using (profile_id = public.current_profile_id());
drop policy if exists "Members create their alerts" on public.opportunity_alerts;
create policy "Members create their alerts" on public.opportunity_alerts for insert to authenticated with check (profile_id = public.current_profile_id());
drop policy if exists "Members delete their alerts" on public.opportunity_alerts;
create policy "Members delete their alerts" on public.opportunity_alerts for delete to authenticated using (profile_id = public.current_profile_id());

create or replace function public.limit_opportunity_alerts()
returns trigger language plpgsql as $$
begin
  if (select count(*) from public.opportunity_alerts where profile_id = new.profile_id) >= 5 then
    raise exception 'You can keep up to 5 alerts. Delete one to add another.';
  end if;
  return new;
end;
$$;
drop trigger if exists opportunity_alerts_limit on public.opportunity_alerts;
create trigger opportunity_alerts_limit before insert on public.opportunity_alerts
  for each row execute function public.limit_opportunity_alerts();

create or replace function public.notify_opportunity_alerts()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  insert into public.notifications (recipient_id, actor_id, kind, body)
  select distinct on (a.profile_id) a.profile_id, new.created_by, 'opportunity_alert',
         'posted a new opportunity matching your alert: "' || left(new.title, 80) || '"'
  from public.opportunity_alerts a
  join public.profiles p on p.id = a.profile_id
  where p.university_id is not distinct from new.university_id
    and a.profile_id is distinct from new.created_by
    and (a.type is null or a.type = new.type)
    and (a.work_mode is null or a.work_mode = new.work_mode)
    and (a.keyword is null or (new.title || ' ' || new.company || ' ' || new.description) ilike '%' || a.keyword || '%')
    and (a.location is null or new.location ilike '%' || a.location || '%')
  order by a.profile_id;
  return new;
end;
$$;
drop trigger if exists opportunity_alert_notify on public.opportunities;
create trigger opportunity_alert_notify after insert on public.opportunities
  for each row execute function public.notify_opportunity_alerts();

-- 7) Deadline reminders for saved opportunities (closing within 2 days) -------------
create table if not exists public.opportunity_reminders (
  profile_id uuid not null references public.profiles(id) on delete cascade,
  opportunity_id uuid not null references public.opportunities(id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (profile_id, opportunity_id)
);
alter table public.opportunity_reminders enable row level security;

create or replace function public.send_opportunity_deadline_reminders(target uuid default null)
returns integer language plpgsql security definer set search_path = public as $$
declare sent integer;
begin
  with due as (
    select s.profile_id, o.id as opportunity_id, o.title, o.created_by
    from public.saved_opportunities s
    join public.opportunities o on o.id = s.opportunity_id
    where o.deadline is not null and o.deadline > now() and o.deadline <= now() + interval '2 days'
      and not o.is_filled
      and (target is null or s.profile_id = target)
      and not exists (select 1 from public.opportunity_reminders r where r.profile_id = s.profile_id and r.opportunity_id = o.id)
  ), logged as (
    insert into public.opportunity_reminders (profile_id, opportunity_id)
    select profile_id, opportunity_id from due returning profile_id
  ), notified as (
    insert into public.notifications (recipient_id, actor_id, kind, body)
    select d.profile_id, d.created_by, 'opportunity_deadline', 'posted "' || left(d.title, 80) || '" which you saved. It closes soon.' from due d
    returning 1
  )
  select count(*) into sent from notified;
  return coalesce(sent, 0);
end;
$$;
revoke all on function public.send_opportunity_deadline_reminders(uuid) from public, anon, authenticated;

-- Called by the app when a signed-in member opens Careers (only for themselves).
create or replace function public.send_my_deadline_reminders()
returns integer language plpgsql security definer set search_path = public as $$
declare me uuid := public.current_profile_id();
begin
  if me is null then return 0; end if;
  return public.send_opportunity_deadline_reminders(me);
end;
$$;
revoke all on function public.send_my_deadline_reminders() from public, anon;
grant execute on function public.send_my_deadline_reminders() to authenticated;

-- Optional: send reminders for everyone on a schedule (Database > Extensions > pg_cron):
-- select cron.schedule('opportunity-deadline-reminders', '0 * * * *', 'select public.send_opportunity_deadline_reminders()');

notify pgrst, 'reload schema';
