---
description: Prüft, ob CrewGlow deinen Server erreicht und dein Geräte-Token gültig ist
allowed-tools: Bash(node:*)
---

Führe aus:

`node "${CLAUDE_PLUGIN_ROOT}/scripts/crewglow.mjs" test`

Gib das Ergebnis kurz und auf Deutsch wieder, inklusive des Hinweises hinter dem Pfeil (→), falls einer da ist.

Wichtig zum Verständnis: Die Plugin-Einstellungen (URL, Key, Token) erreichen nur die automatischen Hooks, nicht diesen Befehl. Der Test zeigt deshalb das Ergebnis des **letzten automatischen Pings**. Nach einer Änderung der Konfiguration muss Claude Code neu gestartet werden; erst danach ist das Ergebnis aktuell.
