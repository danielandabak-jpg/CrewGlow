-- CrewGlow – Grundschema
-- Presence für KI-Coding-Sessions unter Freunden + Brainstorm-Räume.

create extension if not exists pgcrypto with schema extensions;

-- ---------------------------------------------------------------------------
-- Profile
-- ---------------------------------------------------------------------------
-- share_level steuert, was Freunde von deinen Sessions sehen:
--   off      -> nichts, du bist unsichtbar
--   status   -> nur "codet gerade" + Tool (Standard)
--   project  -> zusätzlich Projektname
--   summary  -> zusätzlich Kurz-Zusammenfassung (nur wenn du sie aktiv setzt)
create table public.profiles (
  id           uuid primary key references auth.users (id) on delete cascade,
  username     text not null unique check (username ~ '^[a-z0-9_]{3,24}$'),
  display_name text,
  share_level  text not null default 'status'
               check (share_level in ('off', 'status', 'project', 'summary')),
  created_at   timestamptz not null default now()
);

-- ---------------------------------------------------------------------------
-- Freundschaften (gerichtet angefragt, nach Annahme beidseitig)
-- ---------------------------------------------------------------------------
create table public.friendships (
  requester  uuid not null references public.profiles (id) on delete cascade,
  addressee  uuid not null references public.profiles (id) on delete cascade,
  status     text not null default 'pending' check (status in ('pending', 'accepted')),
  created_at timestamptz not null default now(),
  primary key (requester, addressee),
  check (requester <> addressee)
);

create or replace function public.are_friends(a uuid, b uuid)
returns boolean
language sql stable security definer set search_path = public
as $$
  select exists (
    select 1 from friendships
    where status = 'accepted'
      and ((requester = a and addressee = b) or (requester = b and addressee = a))
  );
$$;

-- ---------------------------------------------------------------------------
-- Geräte-Tokens: Das Plugin auf deinem Rechner meldet sich damit an.
-- Gespeichert wird nur der SHA-256-Hash.
-- ---------------------------------------------------------------------------
create table public.device_tokens (
  token_hash text primary key,
  user_id    uuid not null references public.profiles (id) on delete cascade,
  label      text not null default 'Mein Rechner',
  created_at timestamptz not null default now(),
  last_used  timestamptz
);

-- ---------------------------------------------------------------------------
-- Sessions ("Glows")
-- ---------------------------------------------------------------------------
create table public.glow_sessions (
  user_id    uuid not null references public.profiles (id) on delete cascade,
  session_id text not null,
  tool       text not null default 'claude-code',
  project    text,
  summary    text,
  started_at timestamptz not null default now(),
  last_seen  timestamptz not null default now(),
  ended_at   timestamptz,
  primary key (user_id, session_id)
);

create index glow_sessions_live_idx on public.glow_sessions (user_id) where ended_at is null;

-- Eine Session gilt als live, wenn sie nicht beendet ist und in den letzten
-- 10 Minuten ein Lebenszeichen kam (fängt abgestürzte Terminals ab).
create or replace view public.live_glows
with (security_invoker = true)
as
  select s.*, p.username, p.display_name
  from glow_sessions s
  join profiles p on p.id = s.user_id
  where s.ended_at is null
    and s.last_seen > now() - interval '10 minutes';

-- ---------------------------------------------------------------------------
-- Brainstorm-Räume
-- ---------------------------------------------------------------------------
create table public.rooms (
  id         uuid primary key default gen_random_uuid(),
  title      text not null default 'Brainstorm',
  created_by uuid not null references public.profiles (id) on delete cascade,
  created_at timestamptz not null default now()
);

create table public.room_members (
  room_id uuid not null references public.rooms (id) on delete cascade,
  user_id uuid not null references public.profiles (id) on delete cascade,
  primary key (room_id, user_id)
);

create table public.room_messages (
  id         bigint generated always as identity primary key,
  room_id    uuid not null references public.rooms (id) on delete cascade,
  user_id    uuid not null references public.profiles (id) on delete cascade,
  body       text not null check (length(body) between 1 and 4000),
  created_at timestamptz not null default now()
);

create index room_messages_room_idx on public.room_messages (room_id, created_at);

create or replace function public.is_room_member(r uuid, u uuid)
returns boolean
language sql stable security definer set search_path = public
as $$
  select exists (select 1 from room_members where room_id = r and user_id = u);
$$;

-- ---------------------------------------------------------------------------
-- Row Level Security
-- ---------------------------------------------------------------------------
alter table public.profiles       enable row level security;
alter table public.friendships    enable row level security;
alter table public.device_tokens  enable row level security;
alter table public.glow_sessions enable row level security;
alter table public.rooms          enable row level security;
alter table public.room_members   enable row level security;
alter table public.room_messages  enable row level security;

-- Profile: Usernames sind für eingeloggte Nutzer sichtbar (zum Freunde finden).
create policy "profiles_select" on public.profiles
  for select to authenticated using (true);
create policy "profiles_insert_own" on public.profiles
  for insert to authenticated with check (id = auth.uid());
create policy "profiles_update_own" on public.profiles
  for update to authenticated using (id = auth.uid()) with check (id = auth.uid());

-- Freundschaften: nur eigene sehen; Anfragen nur als requester.
-- Annehmen läuft ausschließlich über send_friend_request() (keine Update-Policy,
-- sonst könnte der Empfänger den requester austauschen).
create policy "friendships_select_own" on public.friendships
  for select to authenticated using (auth.uid() in (requester, addressee));
create policy "friendships_insert_as_requester" on public.friendships
  for insert to authenticated with check (requester = auth.uid() and status = 'pending');
create policy "friendships_delete_own" on public.friendships
  for delete to authenticated using (auth.uid() in (requester, addressee));

-- Geräte-Tokens: nur eigene sehen/löschen (Anlegen nur über RPC).
create policy "device_tokens_select_own" on public.device_tokens
  for select to authenticated using (user_id = auth.uid());
create policy "device_tokens_delete_own" on public.device_tokens
  for delete to authenticated using (user_id = auth.uid());

-- Sessions: eigene + die von Freunden. Schreiben nur über glow_ping().
create policy "glow_sessions_select" on public.glow_sessions
  for select to authenticated
  using (user_id = auth.uid() or public.are_friends(auth.uid(), user_id));

-- Räume: nur Mitglieder.
create policy "rooms_select_member" on public.rooms
  for select to authenticated using (public.is_room_member(id, auth.uid()));
create policy "room_members_select_member" on public.room_members
  for select to authenticated using (public.is_room_member(room_id, auth.uid()));
create policy "room_messages_select_member" on public.room_messages
  for select to authenticated using (public.is_room_member(room_id, auth.uid()));
create policy "room_messages_insert_member" on public.room_messages
  for insert to authenticated
  with check (user_id = auth.uid() and public.is_room_member(room_id, auth.uid()));

-- ---------------------------------------------------------------------------
-- RPCs
-- ---------------------------------------------------------------------------

-- Freundschaftsanfrage per Username.
create or replace function public.send_friend_request(p_username text)
returns text
language plpgsql security definer set search_path = public
as $$
declare
  target uuid;
begin
  if auth.uid() is null then raise exception 'not authenticated'; end if;
  select id into target from profiles where username = lower(p_username);
  if target is null then return 'not_found'; end if;
  if target = auth.uid() then return 'self'; end if;

  -- Gegenanfrage existiert schon? Dann direkt annehmen.
  update friendships set status = 'accepted'
    where requester = target and addressee = auth.uid();
  if found then return 'accepted'; end if;

  insert into friendships (requester, addressee)
    values (auth.uid(), target)
    on conflict do nothing;
  return 'requested';
end;
$$;

-- Erzeugt ein neues Geräte-Token und gibt es EINMALIG im Klartext zurück.
create or replace function public.create_device_token(p_label text default 'Mein Rechner')
returns text
language plpgsql security definer set search_path = public, extensions
as $$
declare
  plain text;
begin
  if auth.uid() is null then raise exception 'not authenticated'; end if;
  plain := 'glow_' || encode(gen_random_bytes(24), 'hex');
  insert into device_tokens (token_hash, user_id, label)
    values (encode(digest(plain, 'sha256'), 'hex'), auth.uid(), coalesce(nullif(p_label, ''), 'Mein Rechner'));
  return plain;
end;
$$;

-- Wird vom Plugin (Hooks) aufgerufen. Läuft als anon, authentifiziert über Token.
-- p_event: start | heartbeat | summary | end
create or replace function public.glow_ping(
  p_token      text,
  p_event      text,
  p_session_id text,
  p_tool       text default 'claude-code',
  p_project    text default null,
  p_summary    text default null
)
returns jsonb
language plpgsql security definer set search_path = public, extensions
as $$
declare
  uid   uuid;
  lvl   text;
  proj  text;
  summ  text;
begin
  select t.user_id into uid
    from device_tokens t
    where t.token_hash = encode(digest(p_token, 'sha256'), 'hex');
  if uid is null then
    return jsonb_build_object('ok', false, 'error', 'invalid_token');
  end if;

  update device_tokens set last_used = now()
    where token_hash = encode(digest(p_token, 'sha256'), 'hex');

  p_session_id := left(p_session_id, 128);

  select share_level into lvl from profiles where id = uid;
  if lvl = 'off' then
    -- Unsichtbar: evtl. noch offene Sessions sofort beenden.
    update glow_sessions set ended_at = now()
      where user_id = uid and ended_at is null;
    return jsonb_build_object('ok', true, 'visible', false);
  end if;

  if p_event not in ('start', 'heartbeat', 'summary', 'end') then
    return jsonb_build_object('ok', false, 'error', 'invalid_event');
  end if;

  -- Freigabestufe serverseitig erzwingen.
  -- p_project = '' heißt: Projekt ist privat -> Name und Zusammenfassung löschen.
  proj := case when lvl in ('project', 'summary') then nullif(left(p_project, 80), '') end;
  summ := case when lvl = 'summary' and p_project is distinct from '' then left(p_summary, 280) end;

  if p_event = 'end' then
    update glow_sessions set ended_at = now(), last_seen = now()
      where user_id = uid and session_id = p_session_id;
    return jsonb_build_object('ok', true);
  end if;

  insert into glow_sessions as s (user_id, session_id, tool, project, summary)
    values (uid, p_session_id, left(coalesce(p_tool, 'claude-code'), 32), proj, summ)
  on conflict (user_id, session_id) do update
    set last_seen = now(),
        ended_at  = null,
        project   = case when lvl not in ('project', 'summary') or p_project = '' then null
                         else coalesce(excluded.project, s.project) end,
        summary   = case when lvl <> 'summary' or p_project = '' then null
                         when p_event = 'summary' then excluded.summary
                         else s.summary end;

  return jsonb_build_object('ok', true, 'visible', true, 'share_level', lvl);
end;
$$;

-- Brainstorm-Raum mit einem Freund öffnen (oder den bestehenden wiederverwenden).
create or replace function public.open_room_with(p_friend uuid, p_title text default 'Brainstorm')
returns uuid
language plpgsql security definer set search_path = public
as $$
declare
  rid uuid;
begin
  if auth.uid() is null then raise exception 'not authenticated'; end if;
  if not are_friends(auth.uid(), p_friend) then raise exception 'not friends'; end if;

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

-- Rechte
revoke all on function public.glow_ping(text, text, text, text, text, text) from public;
grant execute on function public.glow_ping(text, text, text, text, text, text) to anon, authenticated;

revoke all on function public.create_device_token(text) from public, anon;
grant execute on function public.create_device_token(text) to authenticated;
revoke all on function public.send_friend_request(text) from public, anon;
grant execute on function public.send_friend_request(text) to authenticated;
revoke all on function public.open_room_with(uuid, text) from public, anon;
grant execute on function public.open_room_with(uuid, text) to authenticated;
-- Hilfsfunktionen für RLS: nicht für anonyme Aufrufer.
revoke all on function public.are_friends(uuid, uuid) from public, anon;
grant execute on function public.are_friends(uuid, uuid) to authenticated;
revoke all on function public.is_room_member(uuid, uuid) from public, anon;
grant execute on function public.is_room_member(uuid, uuid) to authenticated;

-- Realtime: Änderungen an Sessions und Nachrichten live an die Web-App pushen.
alter publication supabase_realtime add table public.glow_sessions;
alter publication supabase_realtime add table public.room_messages;
alter publication supabase_realtime add table public.friendships;
