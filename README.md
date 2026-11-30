# ✨ CrewGlow

**Sieh, wann deine Freunde gerade mit KI coden – und brainstormt zusammen.**

Wer gerade mit KI codet, leuchtet. Deine Crew sieht auf einen Blick, wer gerade „an“ ist, woran (wenn du willst) und kann mit einem Klick einen Brainstorm-Chat aufmachen. Du entscheidest, wie viel du teilst.

![Dashboard](docs/dashboard.png)

## Wie es funktioniert

```
Claude Code ──Hooks──▶ crewglow.mjs ──glow_ping()──▶ Supabase ──Realtime──▶ Web-Dashboard deiner Crew
```

- **Automatische Erkennung:** Das Claude-Code-Plugin hängt sich in die Hooks `SessionStart`, `UserPromptSubmit`, `PostToolUse` (gedrosselt), `Stop` und `SessionEnd`. Du musst nichts tun.
- **Heartbeat:** Kommt 10 Minuten kein Lebenszeichen (Terminal zu, Rechner abgestürzt), gilt die Session automatisch als beendet.
- **Freigabestufen** (im Dashboard, serverseitig erzwungen):

  | Stufe | Deine Crew sieht |
  |---|---|
  | Unsichtbar | nichts |
  | Nur Status *(Standard)* | „codet gerade mit Claude Code · seit 20 Min.“ |
  | + Projekt | zusätzlich den Repo-/Ordnernamen |
  | + Zusammenfassung | zusätzlich einen Satz, den du **aktiv** mit `/crewglow:status` teilst |

- **Private Projekte:** `/crewglow:private` in einem Projekt legt eine `.crewglow-private`-Datei an – dort wird nie der Name oder eine Zusammenfassung geteilt, egal welche Stufe.
- **Nichts Sensibles automatisch:** Es werden nie Prompts, Code oder Dateipfade übertragen. Die Zusammenfassung schreibt Claude nur auf deinen Befehl hin, mit der Anweisung, keine Secrets aufzunehmen.

## Projektstruktur

```
.claude-plugin/marketplace.json   Plugin-Marketplace (für /plugin marketplace add)
plugin/                           Das Claude-Code-Plugin
  .claude-plugin/plugin.json      Manifest inkl. userConfig (URL, Key, Token)
  hooks/hooks.json                Hook-Registrierung
  scripts/crewglow.mjs           Hook-Handler + CLI (Node ≥ 18, keine Dependencies)
  commands/                       /crewglow:status, /crewglow:private, /crewglow:test
supabase/migrations/              Schema, RLS-Policies und RPCs
web/                              Dashboard (eine HTML-Datei, supabase-js per CDN)
```

## Setup

Du brauchst drei Dinge: ein Supabase-Projekt (einmal pro Crew), das Web-Dashboard und auf jedem Rechner das Claude-Code-Plugin.

### 1. Supabase (einmal pro Crew)

1. Neues Supabase-Projekt anlegen (z. B. `crewglow`).
2. Beide Migrationen **in dieser Reihenfolge** einspielen – per CLI (`supabase db push`) oder im SQL-Editor:
   1. `supabase/migrations/20261128000000_init.sql`
   2. `supabase/migrations/20261128010000_hardening.sql`
3. Für den ersten Test: *Authentication → Sign In / Providers → Email* → „Confirm email“ ausschalten (oder SMTP einrichten). Sonst verschickt Supabase nur wenige Bestätigungsmails pro Stunde.
4. Unter *Project Settings → API* die **Project URL** und den **Publishable Key** (`sb_publishable_…`) notieren. Beide sind öffentlich – der Schutz läuft über Row Level Security.

### 2. Web-Dashboard

```powershell
git clone https://github.com/danielandabak-jpg/CrewGlow
cd CrewGlow
copy web\config.example.js web\config.js   # macOS/Linux: cp web/config.example.js web/config.js
```

In `web/config.js` die Project URL und den Publishable Key eintragen, dann starten:

```powershell
npx serve web
```

`http://localhost:3000` öffnen → registrieren → Username wählen → Freigabestufe einstellen → Freunde per Username hinzufügen.

#### Dashboard online stellen (GitHub Pages)

Damit deine Crew nichts lokal starten muss, veröffentlicht der Workflow `.github/workflows/pages.yml` den Ordner `web/` auf GitHub Pages. `config.js` wird dabei aus Repository-Variablen erzeugt, sie bleibt also weiterhin aus Git heraus.

1. Auf GitHub: *Settings → Pages → Build and deployment → Source* auf **GitHub Actions** stellen.
2. *Settings → Secrets and variables → Actions → Variables* → zwei Variablen anlegen:
   - `CREWGLOW_SUPABASE_URL` = Project URL (`https://….supabase.co`)
   - `CREWGLOW_SUPABASE_ANON_KEY` = Publishable Key (`sb_publishable_…`)

   Variablen statt Secrets reichen, weil beide Werte ohnehin öffentlich im Browser landen.
3. *Actions → Dashboard auf GitHub Pages → Run workflow* (danach läuft er bei jeder Änderung an `web/` auf `main` automatisch).
4. In Supabase unter *Authentication → URL Configuration* die Pages-Adresse (z. B. `https://<user>.github.io/CrewGlow/`) als **Site URL** eintragen und zusätzlich unter **Redirect URLs** hinzufügen. Sonst führen Bestätigungsmails auf `localhost`.

> **Tipp zum Testen allein:** Deine eigene Session siehst du nicht in deiner Crew-Liste. Leg in einem privaten Browserfenster einen zweiten Account an (z. B. `name+test@gmail.com`) und befreunde beide.

### 3. Claude Code installieren (falls noch nicht vorhanden)

Voraussetzungen: Claude Pro/Max-Abo und **Node.js 18+** (`node --version`; Windows: `winget install OpenJS.NodeJS.LTS`).

**Windows (PowerShell):**

```powershell
irm https://claude.ai/install.ps1 | iex
```

Warten, bis wieder `PS C:\…>` erscheint. Meldet der Installer *„…\.local\bin is not in your PATH“*, einmalig ausführen und danach ein **neues** Terminal öffnen:

```powershell
[Environment]::SetEnvironmentVariable("Path", [Environment]::GetEnvironmentVariable("Path","User") + ";$env:USERPROFILE\.local\bin", "User")
```

**macOS / Linux:** `curl -fsSL https://claude.ai/install.sh | bash`

Prüfen mit `claude --version`, dann einmal `claude` starten und im Browser anmelden.

### 4. Plugin installieren

Funktioniert überall im normalen Terminal – auch dort, wo `/plugin` nicht verfügbar ist:

```powershell
claude plugin marketplace add danielandabak-jpg/CrewGlow
claude plugin install crewglow@crewglow
```

### 5. Plugin konfigurieren

Im Dashboard unter **Geräte** → *Token erzeugen* → **Kopieren**. Jeder Rechner bekommt ein eigenes Token; es wird nur einmal angezeigt.

**Windows (PowerShell)** – Token per Eingabeaufforderung, damit nichts von Hand in der langen Zeile ersetzt werden muss:

```powershell
$url = "https://DEIN-PROJEKT.supabase.co"
$key = "sb_publishable_DEIN-KEY"
$t   = (Read-Host "Token einfügen").Trim()
@{ supabase_url = $url; supabase_anon_key = $key; device_token = $t } | ConvertTo-Json -Compress | claude plugin configure crewglow@crewglow --values-stdin
```

**macOS / Linux:**

```bash
read -rp "Token einfügen: " t
printf '{"supabase_url":"%s","supabase_anon_key":"%s","device_token":"%s"}' \
  "https://DEIN-PROJEKT.supabase.co" "sb_publishable_DEIN-KEY" "$t" \
  | claude plugin configure crewglow@crewglow --values-stdin
```

Alternativ interaktiv im Terminal-`claude`: `/plugin configure crewglow@crewglow`.

Das Token landet im sicheren Anmeldespeicher des Systems, nicht in der `settings.json`. Kontrolle – alle drei Werte müssen **set** zeigen:

```powershell
claude plugin configure crewglow@crewglow
```

### 6. Neu starten und testen

1. Claude Code **neu starten** – Plugin-Einstellungen gelten erst für neue Sessions.
2. In einem Projekt `claude` starten und eine kurze Nachricht schicken (damit ein Ping rausgeht).
3. `/crewglow:test` eingeben → erwartet: **„Verbindung ok (Freigabestufe: …)“**.
4. Im Dashboard (zweiter Account) leuchtest du jetzt.

> **Wichtig:** `/crewglow:test` zeigt das Ergebnis des **letzten automatischen Pings**. Die Plugin-Einstellungen erreichen nur die Hooks, nicht Befehle, die Claude ausführt. Nach jeder Änderung der Konfiguration deshalb neu starten und erst eine Nachricht schicken.

### Plugin aktualisieren

```powershell
claude plugin marketplace update crewglow
claude plugin update crewglow@crewglow
```

Danach Claude Code neu starten.

### Fehlersuche

| Meldung von `/crewglow:test` | Ursache | Lösung |
|---|---|---|
| *Noch kein Hook gelaufen* | Claude Code nach der Installation nicht neu gestartet | Neu starten, eine Nachricht schicken, erneut testen |
| `not_configured` | Ein Wert fehlt – die Meldung nennt welcher | Schritt 5 wiederholen |
| `token_format` | Platzhalter, abgeschnittenes Token oder Leerzeichen | Neues Token erzeugen, Schritt 5 wiederholen |
| `invalid_token` | Server kennt das Token nicht (gelöscht, falsches Projekt) | Neues Token erzeugen, Schritt 5 wiederholen |
| `bad_url` | URL beginnt nicht mit `https://` | Project URL aus Supabase kopieren |
| `network` | Server nicht erreichbar | Internet / URL prüfen |
| *Verbindung ok – du bist auf „Unsichtbar“* | Freigabestufe im Dashboard auf *Unsichtbar* | Im Dashboard Stufe ändern |

| Problem | Lösung |
|---|---|
| `claude` wird nicht gefunden | Schritt 3: PATH ergänzen, **neues** Terminal öffnen |
| `/plugin isn't available in this environment` | Die `claude plugin …`-Befehle aus Schritt 4/5 im normalen Terminal nutzen |
| Plugin läuft, aber du leuchtest nie | Läuft Claude Code lokal? Sessions in der Cloud (Browser) nutzen das lokale Plugin nicht |

Details zu jedem Ping stehen in `~/.crewglow/crewglow.log` (Windows: `type $env:USERPROFILE\.crewglow\crewglow.log`), das letzte Ergebnis in `~/.crewglow/last-result.json`. Ein Hook bricht nie deine Session ab.

## Befehle in Claude Code

| Befehl | Was er tut |
|---|---|
| `/crewglow:status` | Claude formuliert einen Satz, woran ihr gerade arbeitet, und teilt ihn mit der Crew |
| `/crewglow:status Mein eigener Text` | teilt genau deinen Text |
| `/crewglow:status --clear` | entfernt die Zusammenfassung |
| `/crewglow:private` / `off` | aktuelles Projekt privat / wieder normal |
| `/crewglow:test` | Ergebnis des letzten automatischen Pings anzeigen (inkl. Lösungshinweis) |

## Entwicklung

```bash
cd plugin && node --test tests/crewglow.test.mjs
claude plugin validate ./plugin
```

Ohne Plugin (z. B. für andere Tools) liest das Skript die Konfiguration auch aus `CREWGLOW_URL`, `CREWGLOW_ANON_KEY`, `CREWGLOW_TOKEN` oder `~/.crewglow/config.json`.

## Ideen für danach

- [ ] Tray-App (.NET), die auch Cursor/Codex-Prozesse erkennt
- [ ] KI im Brainstorm-Chat (fasst zusammen, schlägt nächste Schritte vor)
- [ ] Crews/Kreise mit mehr als zwei Leuten im Raum
- [ ] Live zuschauen (read-only) und gemeinsam prompten
- [ ] Push-Benachrichtigung „Tobi hat gerade angefangen zu coden“
- [ ] Rate-Limit für `glow_ping`

## Lizenz

MIT
