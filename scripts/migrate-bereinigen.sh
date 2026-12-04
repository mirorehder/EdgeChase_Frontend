#!/usr/bin/env bash
# Gibt zwei Migrationen frei, die in der gemeinsamen Datenbank als "fehlgeschlagen"
# stehen und damit JEDEN weiteren `prisma migrate deploy` blockieren (Fehler P3009).
#
# Hintergrund (4.12.): Ein Merge des Gutschein-Branches brachte zwei Migrationen
# (instagram_kommentar_automat, instagram_dashboard) ins Generator-Repo. Sie
# wollen Tabellen anlegen, die in der Datenbank schon existieren, und blieben
# als fehlgeschlagen eingetragen. Die Dateien sind inzwischen aus dem Repo
# entfernt; der Eintrag in der Datenbank muss aber noch als "zurueckgerollt"
# markiert werden. Das geschieht hier beim Build, mit der echten DATABASE_URL.
#
# Harmlos und wiederholbar: Steht eine Migration nicht (mehr) als fehlgeschlagen
# da, lehnt Prisma das ab und es passiert nichts. Der Build laeuft in jedem Fall
# weiter. Nach einem erfolgreichen Production-Deploy kann dieses Skript samt
# Aufruf in package.json entfernt werden.
#
# Achtung: Vorschau-Builds sehen eine ANDERE Datenbank als Production (dort stehen
# die Migrationen nicht als fehlgeschlagen). Ob es gewirkt hat, zeigt nur der
# Production-Build.
for name in \
  20260901210000_instagram_kommentar_automat \
  20260902090000_instagram_dashboard; do
  if out=$(npx prisma migrate resolve --rolled-back "$name" 2>&1); then
    echo "[migrate-bereinigen] $name: als zurueckgerollt markiert."
  else
    echo "[migrate-bereinigen] $name: nichts zu tun ($(echo "$out" | tail -n 1 | cut -c1-120))"
  fi
done
exit 0
