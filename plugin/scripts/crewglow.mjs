#!/usr/bin/env node
// CrewGlow – meldet Claude-Code-Sessions an deine Crew.
//
// Aufrufe:
//   crewglow.mjs hook                 von Claude-Code-Hooks (liest Hook-JSON von stdin)
//   crewglow.mjs status "<text>"      Kurz-Zusammenfassung vormerken (wird beim nächsten Stop gesendet)
//   crewglow.mjs status --clear       Zusammenfassung entfernen
//   crewglow.mjs private [on|off]     aktuelles Projekt privat schalten (.crewglow-private)
//   crewglow.mjs test                 Verbindung prüfen
//
// Grundregel: Ein Hook darf NIE deine Session stören. Fehler werden still
// geloggt (~/.crewglow/crewglow.log) und das Skript endet immer mit Code 0.

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const STATE_DIR = path.join(os.homedir(), '.crewglow');
const LOG_FILE = path.join(STATE_DIR, 'crewglow.log');
const PENDING_SUMMARY = path.join(STATE_DIR, 'pending-summary.txt');
const LAST_RESULT = path.join(STATE_DIR, 'last-result.json');
const PRIVATE_MARKER = '.crewglow-private';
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

/** Konfiguration: Plugin-Optionen > Umgebungsvariablen > ~/.crewglow/config.json */
export function loadConfig(env = process.env) {
  let file = {};
  try {
    file = JSON.parse(fs.readFileSync(path.join(STATE_DIR, 'config.json'), 'utf8'));
  } catch { /* optional */ }
  const pick = (...vals) => String(vals.find((v) => v && String(v).trim()) ?? '').trim();
  return {
    url: pick(env.CLAUDE_PLUGIN_OPTION_SUPABASE_URL, env.CREWGLOW_URL, file.url).replace(/\/+$/, ''),
    anonKey: pick(env.CLAUDE_PLUGIN_OPTION_SUPABASE_ANON_KEY, env.CREWGLOW_ANON_KEY, file.anonKey),
    token: pick(env.CLAUDE_PLUGIN_OPTION_DEVICE_TOKEN, env.CREWGLOW_TOKEN, file.token),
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

/** Hook-Event -> CrewGlow-Event */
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

/** Prüft die Konfiguration ohne Netzwerk. Gibt null oder einen Fehler zurück. Exportiert für Tests. */
export function checkConfig(cfg) {
  const missing = [];
  if (!cfg.url) missing.push('Server-URL');
  if (!cfg.anonKey) missing.push('Public Key');
  if (!cfg.token) missing.push('Geräte-Token');
  if (missing.length) return { ok: false, error: 'not_configured', detail: `fehlt: ${missing.join(', ')}` };
  // https:// – oder http:// nur für lokales Supabase (supabase start).
  if (!/^(https:\/\/[\w.-]+|http:\/\/(localhost|127\.0\.0\.1)(:\d+)?)/.test(cfg.url)) {
    return { ok: false, error: 'bad_url', detail: 'Server-URL muss mit https:// beginnen' };
  }
  if (!/^glow_[0-9a-f]{48}$/.test(cfg.token)) {
    return {
      ok: false, error: 'token_format',
      detail: `Token hat das falsche Format (erwartet: glow_ + 48 Zeichen, bekommen: ${cfg.token.length} Zeichen, beginnt mit "${cfg.token.slice(0, 5)}")`,
    };
  }
  return null;
}

/** Ergebnis des letzten Pings – ohne Geheimnisse – für /crewglow:test. */
function writeLastResult(event, result) {
  try {
    ensureStateDir();
    fs.writeFileSync(LAST_RESULT, JSON.stringify({
      at: new Date().toISOString(), event,
      ok: !!result?.ok, error: result?.error ?? null, detail: result?.detail ?? null,
      share_level: result?.share_level ?? null, visible: result?.visible ?? null,
    }, null, 2));
  } catch { /* egal */ }
}

function readLastResult() {
  try { return JSON.parse(fs.readFileSync(LAST_RESULT, 'utf8')); } catch { return null; }
}

async function ping(cfg, body) {
  const bad = checkConfig(cfg);
  if (bad) {
    log(`Konfiguration: ${bad.error} – ${bad.detail}`);
    return bad;
  }
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), REQUEST_TIMEOUT_MS);
  try {
    const res = await fetch(`${cfg.url}/rest/v1/rpc/glow_ping`, {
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
    if (!res.ok) {
      log(`HTTP ${res.status}: ${JSON.stringify(json)}`);
      return { ok: false, error: `http_${res.status}`, detail: json?.message ?? null };
    }
    return json;
  } catch (e) {
    return { ok: false, error: 'network', detail: e?.name === 'AbortError' ? 'Zeitüberschreitung' : String(e?.message || e) };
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
  if (result?.ok === false) log(`ping ${body.p_event} fehlgeschlagen: ${result.error}${result.detail ? ` (${result.detail})` : ''}`);
  writeLastResult(body.p_event, result);

  if (body.p_event === 'end') forgetSession(sessionId);
  else rememberPing(sessionId);
}

function cmdStatus(args) {
  ensureStateDir();
  if (args[0] === '--clear') {
    try { fs.unlinkSync(PENDING_SUMMARY); } catch { /* egal */ }
    console.log('CrewGlow: Zusammenfassung entfernt.');
    return;
  }
  const text = args.join(' ').replace(/\s+/g, ' ').trim().slice(0, 280);
  if (!text) {
    console.log('Nutzung: crewglow status "<kurzer Satz>"');
    return;
  }
  fs.writeFileSync(PENDING_SUMMARY, text);
  console.log(`CrewGlow: Status vorgemerkt – wird nach dieser Antwort an deine Crew gesendet:\n  "${text}"\n(Nur sichtbar, wenn deine Freigabestufe "summary" ist.)`);
}

function cmdPrivate(args) {
  const root = findProjectRoot(process.cwd());
  const marker = path.join(root, PRIVATE_MARKER);
  if (args[0] === 'off') {
    try { fs.unlinkSync(marker); } catch { /* egal */ }
    console.log(`CrewGlow: ${path.basename(root)} ist wieder normal sichtbar (gemäß deiner Freigabestufe).`);
  } else {
    fs.writeFileSync(marker, 'Dieses Projekt wird von CrewGlow nicht mit Namen geteilt.\n');
    console.log(`CrewGlow: ${path.basename(root)} ist jetzt privat – Freunde sehen nur, dass du codest.\nTipp: ${PRIVATE_MARKER} in .gitignore eintragen, wenn es nur für dich gelten soll.`);
  }
}

const HINTS = {
  not_configured: 'Werte fehlen. Trage sie ein mit: /plugin configure crewglow@crewglow (oder per --values-stdin).',
  token_format: 'Das Token ist falsch eingetragen (Platzhalter, abgeschnitten oder mit Leerzeichen). Neues Token im Dashboard erzeugen und erneut konfigurieren.',
  invalid_token: 'Der Server kennt das Token nicht. Neues Token im Dashboard unter "Geräte" erzeugen, komplett kopieren und erneut konfigurieren.',
  bad_url: 'Die Server-URL stimmt nicht. Sie muss https://….supabase.co sein.',
  network: 'Server nicht erreichbar – Internetverbindung oder Server-URL prüfen.',
};

function describe(result) {
  if (result?.ok) {
    return result.visible === false
      ? 'Verbindung ok – du bist aber auf "Unsichtbar" gestellt.'
      : `Verbindung ok (Freigabestufe: ${result.share_level ?? '?'})`;
  }
  const hint = HINTS[result?.error] ?? '';
  return `Fehler: ${result?.error ?? 'unbekannt'}${result?.detail ? ` – ${result.detail}` : ''}${hint ? `\n  → ${hint}` : ''}`;
}

async function cmdTest() {
  const cfg = loadConfig();
  const configured = cfg.url || cfg.anonKey || cfg.token;

  // Fall 1: Werte sind in dieser Umgebung vorhanden (z. B. per CREWGLOW_*-Variablen) -> live testen.
  if (configured) {
    const result = await ping(cfg, { p_event: 'heartbeat', p_session_id: 'crewglow-test' });
    console.log(`CrewGlow (Live-Test): ${describe(result)}`);
    if (result?.ok && result.visible) await ping(cfg, { p_event: 'end', p_session_id: 'crewglow-test' }).catch(() => {});
    return;
  }

  // Fall 2: Aufruf aus Claude Code (Bash-Tool) – dort kommen die Plugin-Werte nicht an.
  // Deshalb das Ergebnis des letzten Hook-Pings auswerten.
  const last = readLastResult();
  if (!last) {
    console.log('CrewGlow: Noch kein Hook gelaufen. Starte Claude Code neu (neue Session), damit die Hooks aktiv werden, und versuche es dann erneut.');
    return;
  }
  const ageMin = Math.round((Date.now() - new Date(last.at)) / 60000);
  console.log(`CrewGlow (letzter automatischer Ping vor ${ageMin} Min., Event "${last.event}"): ${describe(last)}`);
  if (last.ok && ageMin > 15) console.log('  Hinweis: Der letzte Ping ist schon etwas her – läuft gerade eine Session?');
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
        console.log('CrewGlow – Befehle: hook | status "<text>" | status --clear | private [on|off] | test');
    }
  } catch (e) {
    log(`Fehler in ${cmd}: ${e?.stack || e}`);
    if (cmd !== 'hook') console.error(`CrewGlow: ${e?.message || e}`);
  }
}

// Nur ausführen, wenn direkt gestartet (nicht beim Import in Tests).
if (import.meta.url === `file://${process.argv[1]}` || process.argv[1]?.endsWith('crewglow.mjs')) {
  main().finally(() => process.exit(0));
}
