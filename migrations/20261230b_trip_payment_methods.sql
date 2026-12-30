-- Drivers choose which payment types a trip accepts (several allowed).
alter table public.trips
  add column if not exists accepts_card    boolean,
  add column if not exists accepts_interac boolean not null default false,
  add column if not exists accepts_cash    boolean;
update public.trips set accepts_card = not coalesce(cash_only,false) where accepts_card is null;
update public.trips set accepts_cash = coalesce(cash_only,false)     where accepts_cash is null;
alter table public.trips alter column accepts_card set default true, alter column accepts_cash set default false;

-- How each passenger paid, and when Concord sent the driver their Interac share.
alter table public.bookings
  add column if not exists pay_method     text,
  add column if not exists driver_paid_at timestamptz;

-- Interac shares owed to drivers: paid by e-Transfer, trip completed, not yet sent.
-- Driver share = fare − 10% commission (same rule as card fares).
create or replace view public.interac_driver_payouts_due as
select b.id booking_id, b.interac_reference, t.id trip_id, t.from_city, t.to_city, t.departure_at,
       t.driver_id, u.full_name driver_name, dp.interac_contact,
       b.fare_amount, round(b.fare_amount * 0.9, 2) driver_share, b.interac_paid_at
from public.bookings b
join public.trips t on t.id = b.trip_id
join public.users u on u.id = t.driver_id
left join public.driver_profiles dp on dp.user_id = t.driver_id
where b.payment_provider = 'interac' and b.interac_paid_at is not null
  and b.driver_paid_at is null and b.status = 'completed';
revoke all on public.interac_driver_payouts_due from anon, authenticated;
