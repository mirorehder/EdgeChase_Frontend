-- Einmalig (12.12.): Nur ein Format funktioniert, "Sorry, we don't sponsor anyone
-- below 10k". In "Doc Meiro Reels" (viral) und "EdgeChase Sports Reels" (sports)
-- werden alle anderen Konzepte archiviert (nicht geloescht, im Dashboard unter
-- "Archivierte Konzepte" wieder aktivierbar).
--
-- Abgesichert: archiviert wird nur, wenn das zu behaltende Konzept in dieser
-- Datenbank existiert. Fehlt es (z. B. in einer leeren Vorschau-Datenbank),
-- passiert nichts - sonst waere am Ende gar kein Konzept aktiv.
UPDATE "Concept"
SET "archived" = true
WHERE "track" = 'viral'
  AND "id" <> 'cmsyophav0001gza443ukjcby'
  AND EXISTS (SELECT 1 FROM "Concept" WHERE "id" = 'cmsyophav0001gza443ukjcby' AND "track" = 'viral');

UPDATE "Concept"
SET "archived" = true
WHERE "track" = 'sports'
  AND "id" <> 'sports-cmsyophav0001gza443ukjcby'
  AND EXISTS (SELECT 1 FROM "Concept" WHERE "id" = 'sports-cmsyophav0001gza443ukjcby' AND "track" = 'sports');
