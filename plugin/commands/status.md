---
description: Teilt deiner Crew in einem Satz, woran du gerade arbeitest (die KI formuliert es für dich)
argument-hint: "[optional: eigener Text | --clear]"
allowed-tools: Bash(node:*)
---

Du hilfst dem Nutzer, seiner EmberCrew (Freunde, die sehen, wer gerade mit KI codet) einen kurzen Status zu zeigen.

Argumente des Nutzers: `$ARGUMENTS`

1. Wenn die Argumente `--clear` sind, führe aus:
   `node "${CLAUDE_PLUGIN_ROOT}/scripts/embercrew.mjs" status --clear`
   und bestätige kurz.
2. Wenn die Argumente einen eigenen Text enthalten, nimm genau diesen Text.
3. Sonst formuliere selbst **einen** lockeren Satz (max. 140 Zeichen, in der Sprache des Nutzers), woran in dieser Session gerade gearbeitet wird – z. B. „Baut Paging für den Zitate-Feed, kämpft noch mit Caching“.
   - **Niemals** Secrets, Tokens, Passwörter, Kundennamen, interne URLs, Dateipfade oder Code in den Satz.
   - Lieber allgemein als zu genau.
4. Zeig dem Nutzer den Satz und führe dann aus (Text in doppelten Anführungszeichen, innere Anführungszeichen entfernen):
   `node "${CLAUDE_PLUGIN_ROOT}/scripts/embercrew.mjs" status "<Satz>"`
5. Sag in einem Satz, dass der Status nach dieser Antwort an die Crew geht – sichtbar nur, wenn die Freigabestufe im Dashboard auf „Zusammenfassung“ steht.
