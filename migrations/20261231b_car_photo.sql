-- Car photo as a required driver document (2026-12-31).
alter table public.driver_profiles
  add column if not exists car_photo_url         text,
  add column if not exists car_photo_status      text,
  add column if not exists car_photo_note        text,
  add column if not exists car_photo_expires_at  date,
  add column if not exists car_photo_reviewed_at timestamptz;

-- Approved car photos are what passengers see: public bucket, images only, 10 MB.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('vehicle-photos', 'vehicle-photos', true, 10485760, array['image/jpeg','image/png','image/webp','image/heic'])
on conflict (id) do update set public = true, file_size_limit = excluded.file_size_limit, allowed_mime_types = excluded.allowed_mime_types;
