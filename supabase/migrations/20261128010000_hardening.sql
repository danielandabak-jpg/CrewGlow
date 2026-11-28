-- Härtung nach Supabase-Advisor:
-- 1. RLS-Hilfsfunktionen in ein nicht exponiertes Schema verschieben
--    (sonst könnte jeder per /rpc/are_friends fremde Freundschaften abfragen).
-- 2. auth.uid() in Policies als (select auth.uid()) -> einmal pro Query statt pro Zeile.
-- 3. Indizes auf Foreign Keys.

create schema if not exists private;
revoke all on schema private from public, anon;
grant usage on schema private to authenticated;

create or replace function private.are_friends(a uuid, b uuid)
returns boolean
language sql stable security definer set search_path = public
as $$
  select exists (
    select 1 from public.friendships
    where status = 'accepted'
      and ((requester = a and addressee = b) or (requester = b and addressee = a))
  );
$$;

create or replace function private.is_room_member(r uuid, u uuid)
returns boolean
language sql stable security definer set search_path = public
as $$
  select exists (select 1 from public.room_members where room_id = r and user_id = u);
$$;

revoke all on function private.are_friends(uuid, uuid) from public, anon;
grant execute on function private.are_friends(uuid, uuid) to authenticated;
revoke all on function private.is_room_member(uuid, uuid) from public, anon;
grant execute on function private.is_room_member(uuid, uuid) to authenticated;

-- Policies neu anlegen
drop policy "profiles_insert_own" on public.profiles;
drop policy "profiles_update_own" on public.profiles;
drop policy "friendships_select_own" on public.friendships;
drop policy "friendships_insert_as_requester" on public.friendships;
drop policy "friendships_delete_own" on public.friendships;
drop policy "device_tokens_select_own" on public.device_tokens;
drop policy "device_tokens_delete_own" on public.device_tokens;
drop policy "glow_sessions_select" on public.glow_sessions;
drop policy "rooms_select_member" on public.rooms;
drop policy "room_members_select_member" on public.room_members;
drop policy "room_messages_select_member" on public.room_messages;
drop policy "room_messages_insert_member" on public.room_messages;

create policy "profiles_insert_own" on public.profiles
  for insert to authenticated with check (id = (select auth.uid()));
create policy "profiles_update_own" on public.profiles
  for update to authenticated using (id = (select auth.uid())) with check (id = (select auth.uid()));

create policy "friendships_select_own" on public.friendships
  for select to authenticated using ((select auth.uid()) in (requester, addressee));
create policy "friendships_insert_as_requester" on public.friendships
  for insert to authenticated with check (requester = (select auth.uid()) and status = 'pending');
create policy "friendships_delete_own" on public.friendships
  for delete to authenticated using ((select auth.uid()) in (requester, addressee));

create policy "device_tokens_select_own" on public.device_tokens
  for select to authenticated using (user_id = (select auth.uid()));
create policy "device_tokens_delete_own" on public.device_tokens
  for delete to authenticated using (user_id = (select auth.uid()));

create policy "glow_sessions_select" on public.glow_sessions
  for select to authenticated
  using (user_id = (select auth.uid()) or private.are_friends((select auth.uid()), user_id));

create policy "rooms_select_member" on public.rooms
  for select to authenticated using (private.is_room_member(id, (select auth.uid())));
create policy "room_members_select_member" on public.room_members
  for select to authenticated using (private.is_room_member(room_id, (select auth.uid())));
create policy "room_messages_select_member" on public.room_messages
  for select to authenticated using (private.is_room_member(room_id, (select auth.uid())));
create policy "room_messages_insert_member" on public.room_messages
  for insert to authenticated
  with check (user_id = (select auth.uid()) and private.is_room_member(room_id, (select auth.uid())));

-- open_room_with nutzt jetzt die private Variante
create or replace function public.open_room_with(p_friend uuid, p_title text default 'Brainstorm')
returns uuid
language plpgsql security definer set search_path = public
as $$
declare
  rid uuid;
begin
  if auth.uid() is null then raise exception 'not authenticated'; end if;
  if not private.are_friends(auth.uid(), p_friend) then raise exception 'not friends'; end if;

  select m1.room_id into rid
    from room_members m1
    join room_members m2 on m2.room_id = m1.room_id and m2.user_id = p_friend
    where m1.user_id = auth.uid()
      and (select count(*) from room_members m where m.room_id = m1.room_id) = 2
    limit 1;
  if rid is not null then return rid; end if;

  insert into rooms (title, created_by) values (coalesce(nullif(p_title, ''), 'Brainstorm'), auth.uid())
    returning id into rid;
  insert into room_members (room_id, user_id) values (rid, auth.uid()), (rid, p_friend);
  return rid;
end;
$$;

drop function public.are_friends(uuid, uuid);
drop function public.is_room_member(uuid, uuid);

-- Indizes auf Foreign Keys
create index if not exists device_tokens_user_idx on public.device_tokens (user_id);
create index if not exists friendships_addressee_idx on public.friendships (addressee);
create index if not exists room_members_user_idx on public.room_members (user_id);
create index if not exists room_messages_user_idx on public.room_messages (user_id);
create index if not exists rooms_created_by_idx on public.rooms (created_by);
