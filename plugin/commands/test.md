---
description: Prüft, ob EmberCrew deinen Server erreicht und dein Geräte-Token gültig ist
allowed-tools: Bash(node:*)
---

Führe aus:

`node "${CLAUDE_PLUGIN_ROOT}/scripts/embercrew.mjs" test`

Gib das Ergebnis kurz wieder. Falls ein Fehler kommt: Bei `invalid_token` soll der Nutzer im Dashboard ein neues Geräte-Token erzeugen und es über `/plugin` → EmberCrew → Konfigurieren eintragen; bei `not_configured` fehlen Server-URL, Key oder Token.
