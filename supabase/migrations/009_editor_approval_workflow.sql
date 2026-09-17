-- Editors prepare changes; administrators are the only role allowed to publish them.
-- This migration also stores account email addresses so administrators can manage invitations.

alter table public.profiles add column if not exists email text;

update public.profiles as profile
set email = account.email
from auth.users as account
where profile.id = account.id
  and profile.email is distinct from account.email;

create or replace function public.create_profile_for_new_user()
returns trigger security definer set search_path = public language plpgsql as $$
begin
  insert into public.profiles(id, display_name, email)
  values(
    new.id,
    coalesce(new.raw_user_meta_data ->> 'display_name', split_part(new.email, '@', 1)),
    new.email
  )
  on conflict(id) do update set
    email = excluded.email,
    display_name = coalesce(public.profiles.display_name, excluded.display_name);
  return new;
end;
$$;

-- Published archive records may only be changed by administrators.
drop policy if exists "editors manage people" on public.people;
drop policy if exists "admins manage people" on public.people;
create policy "admins manage people" on public.people for all to authenticated
using (public.is_admin()) with check (public.is_admin());
drop policy if exists "editors read all people" on public.people;
create policy "editors read all people" on public.people for select to authenticated
using (public.is_editor());

drop policy if exists "editors manage places" on public.places;
drop policy if exists "admins manage places" on public.places;
create policy "admins manage places" on public.places for all to authenticated
using (public.is_admin()) with check (public.is_admin());
drop policy if exists "editors read all places" on public.places;
create policy "editors read all places" on public.places for select to authenticated
using (public.is_editor());

drop policy if exists "editors manage family units" on public.family_units;
drop policy if exists "admins manage family units" on public.family_units;
create policy "admins manage family units" on public.family_units for all to authenticated
using (public.is_admin()) with check (public.is_admin());

drop policy if exists "editors manage relationships" on public.relationships;
drop policy if exists "admins manage relationships" on public.relationships;
create policy "admins manage relationships" on public.relationships for all to authenticated
using (public.is_admin()) with check (public.is_admin());

drop policy if exists "editors manage events" on public.events;
drop policy if exists "admins manage events" on public.events;
create policy "admins manage events" on public.events for all to authenticated
using (public.is_admin()) with check (public.is_admin());
drop policy if exists "editors read all events" on public.events;
create policy "editors read all events" on public.events for select to authenticated
using (public.is_editor());

drop policy if exists "editors manage sources" on public.sources;
drop policy if exists "admins manage sources" on public.sources;
create policy "admins manage sources" on public.sources for all to authenticated
using (public.is_admin()) with check (public.is_admin());

-- Editors may stage private media while preparing a proposal. Publishing remains admin-only.
drop policy if exists "members add media metadata" on public.media;
drop policy if exists "editors manage media" on public.media;
drop policy if exists "editors stage media metadata" on public.media;
drop policy if exists "admins manage media" on public.media;
create policy "editors stage media metadata" on public.media for insert to authenticated
with check (
  public.is_editor()
  and uploaded_by = auth.uid()
  and publish_status = 'draft'
  and visibility = 'private'
);
create policy "admins manage media" on public.media for all to authenticated
using (public.is_admin()) with check (public.is_admin());
drop policy if exists "editors read all media" on public.media;
create policy "editors read all media" on public.media for select to authenticated
using (public.is_editor());

drop policy if exists "members read own profile" on public.profiles;
create policy "members read own profile" on public.profiles for select to authenticated
using (id = auth.uid() or public.is_admin());

drop policy if exists "members read own changes" on public.change_requests;
drop policy if exists "editors review changes" on public.change_requests;
drop policy if exists "admins review changes" on public.change_requests;
create policy "members read own changes" on public.change_requests for select to authenticated
using (submitted_by = auth.uid() or public.is_admin());
create policy "admins review changes" on public.change_requests for update to authenticated
using (public.is_admin()) with check (public.is_admin());

drop policy if exists "editors read revisions" on public.revisions;
drop policy if exists "admins read revisions" on public.revisions;
create policy "admins read revisions" on public.revisions for select to authenticated
using (public.is_admin());

drop policy if exists "editors manage archive tombstones" on public.archive_tombstones;
drop policy if exists "admins manage archive tombstones" on public.archive_tombstones;
create policy "admins manage archive tombstones" on public.archive_tombstones for all to authenticated
using (public.is_admin()) with check (public.is_admin());

-- Editors can upload an image while composing a proposal, but only admins may replace or remove files.
drop policy if exists "editors update public gallery media" on storage.objects;
drop policy if exists "editors delete public gallery media" on storage.objects;
drop policy if exists "admins update public gallery media" on storage.objects;
drop policy if exists "admins delete public gallery media" on storage.objects;
create policy "admins update public gallery media" on storage.objects for update to authenticated
using(bucket_id = 'family-public-media' and public.is_admin())
with check(bucket_id = 'family-public-media' and public.is_admin());
create policy "admins delete public gallery media" on storage.objects for delete to authenticated
using(bucket_id = 'family-public-media' and public.is_admin());

drop policy if exists "editors delete media files" on storage.objects;
drop policy if exists "admins delete family media files" on storage.objects;
create policy "admins delete family media files" on storage.objects for delete to authenticated
using(bucket_id = 'family-media' and public.is_admin());
