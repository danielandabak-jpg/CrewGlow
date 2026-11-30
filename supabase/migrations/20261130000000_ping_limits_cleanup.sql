-- glow_ping absichern + alte Sessions aufräumen
--
-- 1. Rate-Limits für glow_ping (läuft als anon, ohne Login):
--    - pro Geräte-Token: höchstens 60 Pings pro Minute
--      (das Plugin schickt normalerweise nur wenige pro Minute)
--    - pro Nutzer: höchstens 30 neue Sessions pro Stunde
--      (sonst könnte ein Token beliebig viele Zeilen anlegen)
--    Bewusst kein Limit pro IP: Die IP käme aus x-forwarded-for (fälschbar),
--    und eine IP-Sperre würde auch gültige Tokens hinter derselben IP treffen.
--    Ungültige Tokens kosten nur einen Index-Lookup, und 192-Bit-Tokens lassen
--    sich nicht erraten.
--    Bei Überschreitung antwortet glow_ping mit
--    {"ok": false, "error": "rate_limited", "retry_after": <Sekunden>}.
--    (Kein raise, sonst würde der Zähler mit zurückgerollt.)
--
-- 2. Aufräumen (pg_cron, alle 15 Minuten):
--    - abgestürzte Sessions (seit 1 Stunde kein Lebenszeichen) werden beendet
--    - beendete Sessions werden nach 7 Tagen gelöscht
--    - abgelaufene Rate-Limit-Zähler werden gelöscht

-- ---------------------------------------------------------------------------
-- Rate-Limit-Zähler (fixes Zeitfenster pro Bucket)
-- ---------------------------------------------------------------------------
create table if not exists private.rate_limits (
  bucket       text primary key,
  window_start timestamptz not null,
  hits         integer not null
);

alter table private.rate_limits enable row level security;
revoke all on table private.rate_limits from public, anon, authenticated;

-- Zählt einen Treffer im Bucket und gibt true zurück, wenn das Limit
-- überschritten ist. Fenster: date_bin auf p_window, d. h. feste Raster.
create or replace function private.hit_rate_limit(p_bucket text, p_limit integer, p_window interval)
returns boolean
language plpgsql security definer set search_path = ''
as $$
declare
  win  timestamptz := date_bin(p_window, now(), timestamptz '2000-01-01');
  n    integer;
begin
  insert into private.rate_limits as r (bucket, window_start, hits)
    values (p_bucket, win, 1)
  on conflict (bucket) do update
    set hits         = case when r.window_start = excluded.window_start then r.hits + 1 else 1 end,
        window_start = excluded.window_start
  returning hits into n;
  return n > p_limit;
end;
$$;

revoke all on function private.hit_rate_limit(text, integer, interval) from public, anon, authenticated;

-- Sekunden bis zum nächsten Fenster.
create or replace function private.retry_after(p_window interval)
returns integer
language sql stable set search_path = ''
as $$
  select greatest(1, ceil(extract(epoch from
    date_bin(p_window, now(), timestamptz '2000-01-01') + p_window - now()))::integer);
$$;

revoke all on function private.retry_after(interval) from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- glow_ping mit Limits (gleiche Signatur, Rechte bleiben erhalten)
-- ---------------------------------------------------------------------------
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
  hash  text;
begin
  hash := encode(digest(coalesce(p_token, ''), 'sha256'), 'hex');
  select t.user_id into uid from device_tokens t where t.token_hash = hash;
  if uid is null then
    return jsonb_build_object('ok', false, 'error', 'invalid_token');
  end if;

  if private.hit_rate_limit('token:' || hash, 60, interval '1 minute') then
    return jsonb_build_object('ok', false, 'error', 'rate_limited',
                              'retry_after', private.retry_after(interval '1 minute'));
  end if;

  -- last_used höchstens einmal pro Minute schreiben.
  update device_tokens set last_used = now()
    where token_hash = hash
      and (last_used is null or last_used < now() - interval '1 minute');

  if p_event not in ('start', 'heartbeat', 'summary', 'end') or p_event is null then
    return jsonb_build_object('ok', false, 'error', 'invalid_event');
  end if;

  p_session_id := nullif(left(p_session_id, 128), '');
  if p_session_id is null then
    return jsonb_build_object('ok', false, 'error', 'invalid_session');
  end if;

  select share_level into lvl from profiles where id = uid;
  if lvl = 'off' then
    -- Unsichtbar: evtl. noch offene Sessions sofort beenden.
    update glow_sessions set ended_at = now()
      where user_id = uid and ended_at is null;
    return jsonb_build_object('ok', true, 'visible', false);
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

  -- Neue Session? Dann pro Nutzer begrenzen.
  if not exists (select 1 from glow_sessions where user_id = uid and session_id = p_session_id) then
    if private.hit_rate_limit('newsession:' || uid, 30, interval '1 hour') then
      return jsonb_build_object('ok', false, 'error', 'rate_limited',
                                'retry_after', private.retry_after(interval '1 hour'));
    end if;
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

-- ---------------------------------------------------------------------------
-- Aufräumen
-- ---------------------------------------------------------------------------
create index if not exists glow_sessions_ended_idx on public.glow_sessions (ended_at)
  where ended_at is not null;

create or replace function private.cleanup_glows()
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  closed  integer;
  deleted integer;
  limits  integer;
begin
  -- Abgestürzte Terminals: seit 1 Stunde nichts gehört -> beenden.
  -- ended_at = last_seen, damit die Dauer stimmt.
  update public.glow_sessions set ended_at = last_seen
    where ended_at is null and last_seen < now() - interval '1 hour';
  get diagnostics closed = row_count;

  delete from public.glow_sessions where ended_at < now() - interval '7 days';
  get diagnostics deleted = row_count;

  -- Längstes Fenster ist 1 Stunde.
  delete from private.rate_limits where window_start < now() - interval '2 hours';
  get diagnostics limits = row_count;

  return jsonb_build_object('closed', closed, 'deleted', deleted, 'rate_limits', limits);
end;
$$;

revoke all on function private.cleanup_glows() from public, anon, authenticated;

-- pg_cron einschalten und Job anlegen (lokal ohne pg_cron wird das übersprungen).
do $$
begin
  if exists (select 1 from pg_available_extensions where name = 'pg_cron') then
    create extension if not exists pg_cron;
    perform cron.schedule('crewglow-cleanup', '*/15 * * * *', 'select private.cleanup_glows()');
  else
    raise notice 'pg_cron nicht verfügbar – private.cleanup_glows() bitte manuell aufrufen';
  end if;
end;
$$;
