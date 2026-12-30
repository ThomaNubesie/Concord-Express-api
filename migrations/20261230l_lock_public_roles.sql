-- Security audit 2026-12-30 (H4): the users table (incl. admin_password_hash, phones, emails) was readable with the
-- public anon key, and anon/authenticated had full grants on every table. Nothing legitimate uses those roles:
-- the API connects with the secret key, the app and website only talk to the API, and there are no edge functions.
-- Approved by Thomas 2026-12-30.
revoke all on all tables    in schema public from anon, authenticated;
revoke all on all sequences in schema public from anon, authenticated;
revoke execute on all functions in schema public from anon, authenticated, public;
grant  execute on all functions in schema public to service_role;
alter default privileges in schema public revoke all on tables    from anon, authenticated;
alter default privileges in schema public revoke all on sequences from anon, authenticated;
alter default privileges in schema public revoke execute on functions from anon, authenticated, public;
drop policy if exists users_read_public on public.users;
