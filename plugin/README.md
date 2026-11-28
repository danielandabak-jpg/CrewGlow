# 🔥 EmberCrew

**Sieh, wann deine Freunde gerade mit KI coden – und brainstormt zusammen.**

Jede laufende KI-Coding-Session ist eine glühende *Ember*. Deine Crew sieht, wer gerade glüht, woran (wenn du willst) und kann mit einem Klick einen Brainstorm-Chat aufmachen. Du entscheidest, wie viel du teilst.

![Dashboard](https://raw.githubusercontent.com/danielandabak-jpg/EmberCrew/main/docs/dashboard.png)

## Wie es funktioniert

```
Claude Code ──Hooks──▶ embercrew.mjs ──ember_ping()──▶ Supabase ──Realtime──▶ Web-Dashboard deiner Crew
```

- **Automatische Erkennung:** Das Claude-Code-Plugin hängt sich in die Hooks `SessionStart`, `UserPromptSubmit`, `PostToolUse` (gedrosselt), `Stop` und `SessionEnd`. Du musst nichts tun.
- **Heartbeat:** Kommt 10 Minuten kein Lebenszeichen (Terminal zu, Rechner abgestürzt), gilt die Session automatisch als beendet.
- **Freigabestufen** (im Dashboard, serverseitig erzwungen):

  | Stufe | Deine Crew sieht |
  |---|---|
  | Unsichtbar | nichts |
  | Nur Status *(Standard)* | „codet gerade mit Claude Code · seit 20 Min.“ |
  | + Projekt | zusätzlich den Repo-/Ordnernamen |
  | + Zusammenfassung | zusätzlich einen Satz, den du **aktiv** mit `/embercrew:status` teilst |

- **Private Projekte:** `/embercrew:private` in einem Projekt legt eine `.embercrew-private`-Datei an – dort wird nie der Name oder eine Zusammenfassung geteilt, egal welche Stufe.
- **Nichts Sensibles automatisch:** Es werden nie Prompts, Code oder Dateipfade übertragen. Die Zusammenfassung schreibt Claude nur auf deinen Befehl hin, mit der Anweisung, keine Secrets aufzunehmen.

## Projektstruktur

```
.claude-plugin/marketplace.json   Plugin-Marketplace (für /plugin marketplace add)
plugin/                           Das Claude-Code-Plugin
  .claude-plugin/plugin.json      Manifest inkl. userConfig (URL, Key, Token)
  hooks/hooks.json                Hook-Registrierung
  scripts/embercrew.mjs           Hook-Handler + CLI (Node ≥ 18, keine Dependencies)
  commands/                       /embercrew:status, /embercrew:private, /embercrew:test
supabase/migrations/              Schema, RLS-Policies und RPCs
web/                              Dashboard (eine HTML-Datei, supabase-js per CDN)
```

## Setup

### 1. Supabase

1. Neues Supabase-Projekt anlegen (z. B. `embercrew`).
2. Migration einspielen – entweder per CLI (`supabase db push`) oder den Inhalt von `supabase/migrations/20261128000000_init.sql` im SQL-Editor ausführen.
3. Für den ersten Test: *Authentication → Providers → Email* → „Confirm email“ ausschalten (oder SMTP einrichten).

### 2. Web-Dashboard

```bash
cp web/config.example.js web/config.js   # URL + anon/publishable Key eintragen
npx serve web                            # oder auf Vercel/Netlify/GitHub Pages deployen
```

Registrieren → Username wählen → Freunde per Username hinzufügen → unter **Geräte** ein Token erzeugen.

### 3. Claude-Code-Plugin

In Claude Code:

```
/plugin marketplace add danielandabak-jpg/EmberCrew
/plugin install embercrew@embercrew
```

Claude Code fragt nach Server-URL, Public Key und Geräte-Token (das Token landet im sicheren Credential Store, nicht in der `settings.json`). Danach:

```
/embercrew:test       # Verbindung prüfen
```

Ab jetzt glühst du automatisch, sobald du eine Session startest.

## Befehle in Claude Code

| Befehl | Was er tut |
|---|---|
| `/embercrew:status` | Claude formuliert einen Satz, woran ihr gerade arbeitet, und teilt ihn mit der Crew |
| `/embercrew:status Mein eigener Text` | teilt genau deinen Text |
| `/embercrew:status --clear` | entfernt die Zusammenfassung |
| `/embercrew:private` / `off` | aktuelles Projekt privat / wieder normal |
| `/embercrew:test` | Verbindung + Token prüfen |

## Entwicklung

```bash
cd plugin && node --test tests/embercrew.test.mjs
claude plugin validate ./plugin
```

Fehler der Hooks landen in `~/.embercrew/embercrew.log` – ein Hook bricht nie deine Session ab.

Ohne Plugin (z. B. für andere Tools) liest das Skript die Konfiguration auch aus `EMBERCREW_URL`, `EMBERCREW_ANON_KEY`, `EMBERCREW_TOKEN` oder `~/.embercrew/config.json`.

## Ideen für danach

- [ ] Tray-App (.NET), die auch Cursor/Codex-Prozesse erkennt
- [ ] KI im Brainstorm-Chat (fasst zusammen, schlägt nächste Schritte vor)
- [ ] Crews/Kreise mit mehr als zwei Leuten im Raum
- [ ] Live zuschauen (read-only) und gemeinsam prompten
- [ ] Push-Benachrichtigung „Tobi hat gerade angefangen zu coden“
- [ ] Rate-Limit für `ember_ping`

## Lizenz

MIT
