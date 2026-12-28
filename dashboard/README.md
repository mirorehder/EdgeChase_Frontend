# Content-Dashboard

Eine Seite für alle Content-Generatoren: welche Sparte läuft, was wann gepostet wurde, wo etwas klemmt.
**Nur lesen** - das Dashboard postet nichts und ändert nichts.

## Stufe 1 (diese Version)

- Sparten-Übersicht mit Ampel (Tageslauf, Direkt posten, gepostet heute / 7 / 30 Tage, Status)
- Fehler und Hänger der letzten Tage
- Gepostet pro Tag (14 Tage) und Liste der letzten Posts
- Datenquelle: die gemeinsame Datenbank von EdgeChase und Doc Meiro

Noch nicht dabei: Aufrufe pro Sparte (Instagram), Overground, Gutschein-Automat.

## Einrichten in Vercel

1. Neues Projekt aus dem GitHub-Repo, **Root Directory: `dashboard`**.
2. Datenbank verbinden: in Vercel *Storage* -> Neon-Datenbank **edgechase-content-generator** -> *Projects* ->
   *Connect Project* -> `content-dashboard`. Das setzt `DATABASE_URL` automatisch.
   (Alternativ `CONTENT_DATABASE_URL` von Hand setzen, z.B. mit einer reinen Lese-Rolle; sie hat Vorrang.)
3. Optional `DASHBOARD_PASSWORD` für einen zusätzlichen Passwortschutz (der Vercel-Login bleibt aktiv).

## Lokal

```
cd dashboard
npm install
CONTENT_DATABASE_URL=postgresql://... npm run dev   # http://localhost:3100
```
