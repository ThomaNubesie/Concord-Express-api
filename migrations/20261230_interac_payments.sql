-- Interac e-Transfer as a booking payment method.
-- Passenger sends the total to the ConcordXpress Interac address with the
-- booking's CX- reference in the message; the Gmail script posts each deposit
-- to POST /api/interac/inbound, which marks the booking paid.
-- The seat is held (status confirmed, seats_booked incremented) until departure.

alter table public.bookings
  add column if not exists interac_reference    text,
  add column if not exists interac_amount_cents integer,
  add column if not exists interac_paid_at      timestamptz;

create unique index if not exists bookings_interac_reference_key
  on public.bookings (interac_reference) where interac_reference is not null;

-- Every deposit email is logged before any matching, so none can be lost.
create table if not exists public.interac_inbound (
  id            bigserial primary key,
  received_at   timestamptz not null default now(),
  amount_cents  integer,
  reference     text,
  sender_name   text,
  sender_email  text,
  raw_text      text,
  booking_id    uuid references public.bookings(id) on delete set null,
  matched       boolean not null default false,
  note          text
);
alter table public.interac_inbound enable row level security;  -- backend only (service key)

-- HST on the booking fee is now charged (was shown in the app but not collected).
alter table public.bookings add column if not exists tax_amount numeric(10,2) not null default 0;
