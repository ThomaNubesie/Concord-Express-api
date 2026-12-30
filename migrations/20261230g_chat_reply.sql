-- Chat v2: reply to one message (quoted) inside a chat.
alter table public.messages add column if not exists reply_to_id uuid references public.messages(id) on delete set null;
create index if not exists messages_reply_to on public.messages (reply_to_id) where reply_to_id is not null;
