import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mapEvent, buildPing, loadConfig } from '../scripts/embercrew.mjs';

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
  const c = loadConfig({ CLAUDE_PLUGIN_OPTION_SUPABASE_URL: 'https://a.supabase.co/', EMBERCREW_URL: 'https://b', CLAUDE_PLUGIN_OPTION_DEVICE_TOKEN: 't' });
  assert.equal(c.url, 'https://a.supabase.co');
  assert.equal(c.token, 't');
});
