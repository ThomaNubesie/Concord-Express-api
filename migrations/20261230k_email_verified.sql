-- Account takeover fix (security audit 2026-12-30): an email typed in without a code no longer counts as proof of ownership.
-- Existing accounts are grandfathered as verified; new unverified emails can't be used to sign in to that account.
alter table public.users add column if not exists email_verified boolean;
update public.users set email_verified = true where email_verified is null;
alter table public.users alter column email_verified set default false;
alter table public.users alter column email_verified set not null;
