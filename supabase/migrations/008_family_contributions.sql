-- Family contributions: moderated stories, corrections, sources and media.
-- Contributions are private until an editor has reviewed and incorporated them.

create table if not exists public.family_contributions (
  id uuid primary key default gen_random_uuid(),
  contribution_type text not null check (contribution_type in ('story','correction','person','place','photo','document','other')),
  entity_type text check (entity_type in ('person','place')),
  entity_id text,
  contributor_name text not null check (char_length(contributor_name) between 2 and 120),
  contributor_email text not null check (char_length(contributor_email) between 3 and 254),
  title text not null check (char_length(title) between 3 and 180),
  message text not null check (char_length(message) between 10 and 12000),
  source_details text check (source_details is null or char_length(source_details) <= 6000),
  attachment_paths text[] not null default '{}',
  status text not null default 'pending' check (status in ('pending','reviewing','incorporated','rejected')),
  submitted_by uuid references public.profiles(id) on delete set null,
  reviewed_by uuid references public.profiles(id) on delete set null,
  review_note text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  reviewed_at timestamptz,
  check ((entity_type is null and entity_id is null) or (entity_type is not null and entity_id is not null))
);

create index if not exists family_contributions_status_created_idx
  on public.family_contributions(status, created_at desc);
create index if not exists family_contributions_entity_idx
  on public.family_contributions(entity_type, entity_id);

drop trigger if exists family_contributions_touch on public.family_contributions;
create trigger family_contributions_touch
before update on public.family_contributions
for each row execute function public.touch_updated_at();

alter table public.family_contributions enable row level security;

drop policy if exists "anyone submits family contributions" on public.family_contributions;
create policy "anyone submits family contributions"
on public.family_contributions for insert to anon, authenticated
with check (
  status = 'pending'
  and reviewed_by is null
  and reviewed_at is null
  and (submitted_by is null or submitted_by = auth.uid())
);

drop policy if exists "members read own family contributions" on public.family_contributions;
create policy "members read own family contributions"
on public.family_contributions for select to authenticated
using (submitted_by = auth.uid() or public.is_editor());

drop policy if exists "editors update family contributions" on public.family_contributions;
create policy "editors update family contributions"
on public.family_contributions for update to authenticated
using (public.is_editor()) with check (public.is_editor());

insert into storage.buckets(id, name, public, file_size_limit, allowed_mime_types)
values(
  'family-contributions',
  'family-contributions',
  false,
  15728640,
  array['image/jpeg','image/png','image/webp','image/heic','application/pdf']
)
on conflict(id) do update set
  public = excluded.public,
  file_size_limit = excluded.file_size_limit,
  allowed_mime_types = excluded.allowed_mime_types;

drop policy if exists "anyone uploads family contribution files" on storage.objects;
create policy "anyone uploads family contribution files"
on storage.objects for insert to anon, authenticated
with check(
  bucket_id = 'family-contributions'
  and (storage.foldername(name))[1] = 'incoming'
);

drop policy if exists "editors read family contribution files" on storage.objects;
create policy "editors read family contribution files"
on storage.objects for select to authenticated
using(bucket_id = 'family-contributions' and public.is_editor());

drop policy if exists "editors delete family contribution files" on storage.objects;
create policy "editors delete family contribution files"
on storage.objects for delete to authenticated
using(bucket_id = 'family-contributions' and public.is_editor());
