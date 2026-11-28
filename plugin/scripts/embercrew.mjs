#!/usr/bin/env node
// EmberCrew – meldet Claude-Code-Sessions an deine Crew.
//
// Aufrufe:
//   embercrew.mjs hook                 von Claude-Code-Hooks (liest Hook-JSON von stdin)
//   embercrew.mjs status "<text>"      Kurz-Zusammenfassung vormerken (wird beim nächsten Stop gesendet)
//   embercrew.mjs status --clear       Zusammenfassung entfernen
//   embercrew.mjs private [on|off]     aktuelles Projekt privat schalten (.embercrew-private)
//   embercrew.mjs test                 Verbindung prüfen
//
// Grundregel: Ein Hook darf NIE deine Session stören. Fehler werden still
// geloggt (~/.embercrew/embercrew.log) und das Skript endet immer mit Code 0.

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const STATE_DIR = path.join(os.homedir(), '.embercrew');
const LOG_FILE = path.join(STATE_DIR, 'embercrew.log');
const PENDING_SUMMARY = path.join(STATE_DIR, 'pending-summary.txt');
const PRIVATE_MARKER = '.embercrew-private';
const HEARTBEAT_EVERY_MS = 2 * 60 * 1000; // PostToolUse höchstens alle 2 Minuten melden
const REQUEST_TIMEOUT_MS = 3000;

// ---------------------------------------------------------------------------
// Hilfsfunktionen
// ---------------------------------------------------------------------------

function ensureStateDir() {
  fs.mkdirSync(STATE_DIR, { recursive: true });
}

function log(msg) {
  try {
    ensureStateDir();
    fs.appendFileSync(LOG_FILE, `${new Date().toISOString()} ${msg}\n`);
  } catch { /* egal */ }
}

/** Konfiguration: Plugin-Optionen > Umgebungsvariablen > ~/.embercrew/config.json */
export function loadConfig(env = process.env) {
  let file = {};
  try {
    file = JSON.parse(fs.readFileSync(path.join(STATE_DIR, 'config.json'), 'utf8'));
  } catch { /* optional */ }
  return {
    url: (env.CLAUDE_PLUGIN_OPTION_SUPABASE_URL || env.EMBERCREW_URL || file.url || '').replace(/\/+$/, ''),
    anonKey: env.CLAUDE_PLUGIN_OPTION_SUPABASE_ANON_KEY || env.EMBERCREW_ANON_KEY || file.anonKey || '',
    token: env.CLAUDE_PLUGIN_OPTION_DEVICE_TOKEN || env.EMBERCREW_TOKEN || file.token || '',
  };
}

function readStdin() {
  return new Promise((resolve) => {
    if (process.stdin.isTTY) return resolve('');
    let data = '';
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', (c) => (data += c));
    process.stdin.on('end', () => resolve(data));
    setTimeout(() => resolve(data), 1000); // nicht ewig warten
  });
}

/** Findet das Projekt-Root (Ordner mit .git) ab cwd. */
function findProjectRoot(cwd) {
  let dir = path.resolve(cwd);
  for (;;) {
    if (fs.existsSync(path.join(dir, '.git'))) return dir;
    const parent = path.dirname(dir);
    if (parent === dir) return path.resolve(cwd);
    dir = parent;
  }
}

export function isPrivateProject(cwd) {
  const root = findProjectRoot(cwd);
  return fs.existsSync(path.join(root, PRIVATE_MARKER)) || fs.existsSync(path.join(cwd, PRIVATE_MARKER));
}

/** Projektname: Repo-Name aus git remote, sonst Ordnername. */
export function detectProject(cwd) {
  try {
    const remote = execFileSync('git', ['-C', cwd, 'config', '--get', 'remote.origin.url'], {
      encoding: 'utf8', timeout: 1000, stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
    const name = remote.split(/[/:]/).pop()?.replace(/\.git$/, '');
    if (name) return name;
  } catch { /* kein git */ }
  return path.basename(findProjectRoot(cwd));
}

/** Hook-Event -> EmberCrew-Event */
export function mapEvent(hookEvent) {
  switch (hookEvent) {
    case 'SessionStart': return 'start';
    case 'SessionEnd': return 'end';
    case 'UserPromptSubmit':
    case 'PostToolUse':
    case 'Stop': return 'heartbeat';
    default: return null;
  }
}

/** Drosselung für häufige Events (PostToolUse). */
function shouldThrottle(sessionId, hookEvent) {
  if (hookEvent !== 'PostToolUse') return false;
  const file = path.join(STATE_DIR, `last-${sessionId.replace(/[^\w-]/g, '_')}`);
  try {
    const last = Number(fs.readFileSync(file, 'utf8'));
    if (Date.now() - last < HEARTBEAT_EVERY_MS) return true;
  } catch { /* erste Meldung */ }
  return false;
}

function rememberPing(sessionId) {
  try {
    ensureStateDir();
    fs.writeFileSync(path.join(STATE_DIR, `last-${sessionId.replace(/[^\w-]/g, '_')}`), String(Date.now()));
  } catch { /* egal */ }
}

function forgetSession(sessionId) {
  try { fs.unlinkSync(path.join(STATE_DIR, `last-${sessionId.replace(/[^\w-]/g, '_')}`)); } catch { /* egal */ }
}

function takePendingSummary() {
  try {
    const text = fs.readFileSync(PENDING_SUMMARY, 'utf8').trim();
    fs.unlinkSync(PENDING_SUMMARY);
    return text || null;
  } catch {
    return null;
  }
}

async function ping(cfg, body) {
  if (!cfg.url || !cfg.anonKey || !cfg.token) {
    log('nicht konfiguriert (URL, Key oder Token fehlt)');
    return { ok: false, error: 'not_configured' };
  }
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), REQUEST_TIMEOUT_MS);
  try {
    const res = await fetch(`${cfg.url}/rest/v1/rpc/ember_ping`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        apikey: cfg.anonKey,
        Authorization: `Bearer ${cfg.anonKey}`,
      },
      body: JSON.stringify({ p_token: cfg.token, ...body }),
      signal: ctrl.signal,
    });
    const json = await res.json().catch(() => ({}));
    if (!res.ok) log(`HTTP ${res.status}: ${JSON.stringify(json)}`);
    return json;
  } finally {
    clearTimeout(timer);
  }
}

// ---------------------------------------------------------------------------
// Befehle
// ---------------------------------------------------------------------------

/** Baut den Request für ein Hook-Event. Exportiert für Tests. */
export function buildPing(input, { privateProject, project, summary }) {
  const event = mapEvent(input.hook_event_name);
  if (!event || !input.session_id) return null;
  const body = {
    p_event: event,
    p_session_id: input.session_id,
    p_tool: 'claude-code',
    // '' signalisiert dem Server "privat": Name + Zusammenfassung werden gelöscht.
    p_project: privateProject ? '' : project,
  };
  if (summary && event !== 'end') {
    body.p_event = 'summary';
    body.p_summary = summary;
  }
  return body;
}

async function cmdHook() {
  const raw = await readStdin();
  let input;
  try { input = JSON.parse(raw); } catch { log('Hook ohne gültiges JSON'); return; }

  const sessionId = input.session_id;
  const hookEvent = input.hook_event_name;
  if (!sessionId || !mapEvent(hookEvent)) return;
  if (shouldThrottle(sessionId, hookEvent)) return;

  const cwd = input.cwd || process.cwd();
  const privateProject = isPrivateProject(cwd);
  const summary = hookEvent === 'Stop' && !privateProject ? takePendingSummary() : null;
  const body = buildPing(input, {
    privateProject,
    project: privateProject ? null : detectProject(cwd),
    summary,
  });
  if (!body) return;

  const result = await ping(loadConfig(), body);
  if (result?.ok === false) log(`ping ${body.p_event} fehlgeschlagen: ${result.error}`);

  if (body.p_event === 'end') forgetSession(sessionId);
  else rememberPing(sessionId);
}

function cmdStatus(args) {
  ensureStateDir();
  if (args[0] === '--clear') {
    try { fs.unlinkSync(PENDING_SUMMARY); } catch { /* egal */ }
    console.log('EmberCrew: Zusammenfassung entfernt.');
    return;
  }
  const text = args.join(' ').replace(/\s+/g, ' ').trim().slice(0, 280);
  if (!text) {
    console.log('Nutzung: embercrew status "<kurzer Satz>"');
    return;
  }
  fs.writeFileSync(PENDING_SUMMARY, text);
  console.log(`EmberCrew: Status vorgemerkt – wird nach dieser Antwort an deine Crew gesendet:\n  "${text}"\n(Nur sichtbar, wenn deine Freigabestufe "summary" ist.)`);
}

function cmdPrivate(args) {
  const root = findProjectRoot(process.cwd());
  const marker = path.join(root, PRIVATE_MARKER);
  if (args[0] === 'off') {
    try { fs.unlinkSync(marker); } catch { /* egal */ }
    console.log(`EmberCrew: ${path.basename(root)} ist wieder normal sichtbar (gemäß deiner Freigabestufe).`);
  } else {
    fs.writeFileSync(marker, 'Dieses Projekt wird von EmberCrew nicht mit Namen geteilt.\n');
    console.log(`EmberCrew: ${path.basename(root)} ist jetzt privat – Freunde sehen nur, dass du codest.\nTipp: ${PRIVATE_MARKER} in .gitignore eintragen, wenn es nur für dich gelten soll.`);
  }
}

async function cmdTest() {
  const cfg = loadConfig();
  const result = await ping(cfg, { p_event: 'heartbeat', p_session_id: 'embercrew-test' }).catch((e) => ({ ok: false, error: e.message }));
  console.log(result?.ok ? `EmberCrew: Verbindung ok (Freigabestufe: ${result.share_level ?? 'off'})` : `EmberCrew: Fehler – ${result?.error ?? 'unbekannt'}`);
  if (result?.ok && result.visible) {
    await ping(cfg, { p_event: 'end', p_session_id: 'embercrew-test' }).catch(() => {});
  }
}

async function main() {
  const [cmd, ...args] = process.argv.slice(2);
  try {
    switch (cmd) {
      case 'hook': await cmdHook(); break;
      case 'status': cmdStatus(args); break;
      case 'private': cmdPrivate(args); break;
      case 'test': await cmdTest(); break;
      default:
        console.log('EmberCrew – Befehle: hook | status "<text>" | status --clear | private [on|off] | test');
    }
  } catch (e) {
    log(`Fehler in ${cmd}: ${e?.stack || e}`);
    if (cmd !== 'hook') console.error(`EmberCrew: ${e?.message || e}`);
  }
}

// Nur ausführen, wenn direkt gestartet (nicht beim Import in Tests).
if (import.meta.url === `file://${process.argv[1]}` || process.argv[1]?.endsWith('embercrew.mjs')) {
  main().finally(() => process.exit(0));
}
