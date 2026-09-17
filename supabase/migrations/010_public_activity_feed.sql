-- A deliberately small, public activity surface for the home page.
-- The function exposes no editor identity, revision payload or private record.

create or replace function public.get_public_archive_activity(p_limit integer default 12)
returns table(
  activity_id bigint,
  entity_type text,
  entity_id text,
  activity_type text,
  title text,
  summary text,
  happened_at timestamptz
)
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  with raw_events as (
    select
      revision.id as activity_id,
      'person'::text as entity_type,
      person.id as entity_id,
      case
        when revision.action = 'insert' then 'created'
        when coalesce(revision.before_data #> '{content,images}', '[]'::jsonb)
             is distinct from coalesce(revision.after_data #> '{content,images}', '[]'::jsonb)
          or coalesce(revision.before_data #>> '{content,photo}', '')
             is distinct from coalesce(revision.after_data #>> '{content,photo}', '') then 'media'
        else 'updated'
      end as activity_type,
      person.name as title,
      case
        when revision.action = 'insert' then 'Ny person i familjearkivet'
        when coalesce(revision.before_data #> '{content,images}', '[]'::jsonb)
             is distinct from coalesce(revision.after_data #> '{content,images}', '[]'::jsonb)
          or coalesce(revision.before_data #>> '{content,photo}', '')
             is distinct from coalesce(revision.after_data #>> '{content,photo}', '') then 'Nytt bildmaterial har lagts till'
        else 'Livshistoria eller personuppgifter har uppdaterats'
      end as summary,
      revision.created_at as happened_at
    from public.revisions as revision
    join public.people as person on person.id = revision.entity_id
    where revision.entity_type = 'people'
      and revision.action in ('insert', 'update')
      and person.publish_status = 'published'
      and person.visibility = 'public'
      and not coalesce(person.is_living, false)

    union all

    select
      revision.id as activity_id,
      'place'::text as entity_type,
      place.id as entity_id,
      case
        when revision.action = 'insert' then 'created'
        when coalesce(revision.before_data #> '{content,images}', '[]'::jsonb)
             is distinct from coalesce(revision.after_data #> '{content,images}', '[]'::jsonb)
          or coalesce(revision.before_data #>> '{content,coverImage}', '')
             is distinct from coalesce(revision.after_data #>> '{content,coverImage}', '') then 'media'
        else 'updated'
      end as activity_type,
      place.name as title,
      case
        when revision.action = 'insert' then 'Ny gård eller plats i familjearkivet'
        when coalesce(revision.before_data #> '{content,images}', '[]'::jsonb)
             is distinct from coalesce(revision.after_data #> '{content,images}', '[]'::jsonb)
          or coalesce(revision.before_data #>> '{content,coverImage}', '')
             is distinct from coalesce(revision.after_data #>> '{content,coverImage}', '') then 'Nytt bildmaterial har lagts till'
        else 'Platsens historia eller uppgifter har uppdaterats'
      end as summary,
      revision.created_at as happened_at
    from public.revisions as revision
    join public.places as place on place.id = revision.entity_id
    where revision.entity_type = 'places'
      and revision.action in ('insert', 'update')
      and place.publish_status = 'published'
      and place.visibility = 'public'
  ), deduplicated as (
    select *, row_number() over (
      partition by entity_type, entity_id, activity_type, date_trunc('day', happened_at)
      order by happened_at desc, activity_id desc
    ) as duplicate_rank
    from raw_events
  )
  select activity_id, entity_type, entity_id, activity_type, title, summary, happened_at
  from deduplicated
  where duplicate_rank = 1
  order by happened_at desc, activity_id desc
  limit least(greatest(coalesce(p_limit, 12), 1), 30);
$$;

revoke all on function public.get_public_archive_activity(integer) from public;
grant execute on function public.get_public_archive_activity(integer) to anon, authenticated;
