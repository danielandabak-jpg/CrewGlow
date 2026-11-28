import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mapEvent, buildPing, loadConfig } from '../scripts/crewglow.mjs';

test('Hook-Events werden richtig übersetzt', () => {
  assert.equal(mapEvent('SessionStart'), 'start');
  assert.equal(mapEvent('SessionEnd'), 'end');
  assert.equal(mapEvent('Stop'), 'heartbeat');
  assert.equal(mapEvent('PreToolUse'), null);
});

test('Privates Projekt sendet leeren Projektnamen', () => {
  const b = buildPing({ hook_event_name: 'SessionStart', session_id: 's' }, { privateProject: true, project: 'Geheim' });
  assert.equal(b.p_project, '');
});

test('Zusammenfassung macht aus Heartbeat ein summary-Event', () => {
  const b = buildPing({ hook_event_name: 'Stop', session_id: 's' }, { privateProject: false, project: 'App', summary: 'Baut Login' });
  assert.equal(b.p_event, 'summary');
  assert.equal(b.p_summary, 'Baut Login');
});

test('Ohne session_id kein Ping', () => {
  assert.equal(buildPing({ hook_event_name: 'Stop' }, {}), null);
});

test('Plugin-Optionen haben Vorrang', () => {
  const c = loadConfig({ CLAUDE_PLUGIN_OPTION_SUPABASE_URL: 'https://a.supabase.co/', CREWGLOW_URL: 'https://b', CLAUDE_PLUGIN_OPTION_DEVICE_TOKEN: 't' });
  assert.equal(c.url, 'https://a.supabase.co');
  assert.equal(c.token, 't');
});

import { checkConfig } from '../scripts/crewglow.mjs';

const okCfg = { url: 'https://x.supabase.co', anonKey: 'sb_publishable_x', token: 'glow_' + 'a'.repeat(48) };

test('Gültige Konfiguration wird akzeptiert', () => {
  assert.equal(checkConfig(okCfg), null);
});

test('Platzhalter-Token wird erkannt', () => {
  assert.equal(checkConfig({ ...okCfg, token: 'DEIN_TOKEN' }).error, 'token_format');
});

test('Fehlende Werte werden benannt', () => {
  const r = checkConfig({ url: '', anonKey: 'k', token: '' });
  assert.equal(r.error, 'not_configured');
  assert.match(r.detail, /Server-URL/);
  assert.match(r.detail, /Geräte-Token/);
});

test('Leerzeichen um das Token werden entfernt', () => {
  const c = loadConfig({ CLAUDE_PLUGIN_OPTION_DEVICE_TOKEN: '  glow_abc \n' });
  assert.equal(c.token, 'glow_abc');
});

test('Lokales Supabase per http erlaubt, fremdes http nicht', () => {
  assert.equal(checkConfig({ ...okCfg, url: 'http://127.0.0.1:54321' }), null);
  assert.equal(checkConfig({ ...okCfg, url: 'http://evil.example.com' }).error, 'bad_url');
});
