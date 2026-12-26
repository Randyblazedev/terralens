-- Allow Moments to name a place without creating a full place record.
alter table public.moments add column if not exists place_name text;
alter table public.moments alter column place_id drop not null;
alter table public.moments drop constraint if exists moments_place_reference_check;
alter table public.moments add constraint moments_place_reference_check
  check (place_id is not null or char_length(btrim(coalesce(place_name, ''))) between 1 and 160);
