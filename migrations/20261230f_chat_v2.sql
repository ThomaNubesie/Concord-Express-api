-- Chat v2 (2026-12-30): group trip chat, reactions, "seen by", driver's pinned note, per-language translations.
-- Before this, group chat sent the TRIP id to the per-booking messages API and always got "Booking not found".

-- A message belongs to one booking (driver <-> one passenger) OR to a trip's group chat.
alter table public.messages alter column booking_id drop not null;
alter table public.messages add column if not exists trip_id uuid references public.trips(id) on delete cascade;
alter table public.messages add column if not exists translations jsonb;          -- {"fr": "...", "en": "..."}
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'messages_one_target') then
    alter table public.messages add constraint messages_one_target
      check ((booking_id is not null) <> (trip_id is not null));
  end if;
end $$;
create index if not exists messages_trip_created on public.messages (trip_id, created_at) where trip_id is not null;
create index if not exists messages_booking_created on public.messages (booking_id, created_at);

-- One reaction per person per message.
create table if not exists public.message_reactions (
  message_id uuid not null references public.messages(id) on delete cascade,
  user_id    uuid not null references public.users(id) on delete cascade,
  emoji      text not null check (char_length(emoji) <= 8),
  created_at timestamptz not null default now(),
  primary key (message_id, user_id)
);
create index if not exists message_reactions_user on public.message_reactions (user_id);

-- Group chat read position per person (drives "Seen by N").
create table if not exists public.chat_reads (
  trip_id      uuid not null references public.trips(id) on delete cascade,
  user_id      uuid not null references public.users(id) on delete cascade,
  last_read_at timestamptz not null default now(),
  primary key (trip_id, user_id)
);
create index if not exists chat_reads_user on public.chat_reads (user_id);

-- Driver's pinned note at the top of the group chat.
alter table public.trips add column if not exists chat_pinned_note text;
alter table public.trips add column if not exists chat_pinned_at timestamptz;

-- API-only (service role), like messages.
alter table public.message_reactions enable row level security;
alter table public.chat_reads enable row level security;
revoke all on public.message_reactions, public.chat_reads from anon, authenticated;
