-- Promo: die 25 Sommer-Clips aus dem urspruenglichen Quellordner standen ohne
-- Ordner in der Bibliothek und kamen deshalb in keinem Video vor (die Auswahl
-- nimmt nur Clips aus eingetragenen Ordnern). Den Ordner eintragen und die Clips
-- zuordnen. Greift nur, wo solche Clips wirklich liegen (die Produktions-
-- datenbank); anderswo passiert nichts.
INSERT INTO "SourceFolder" ("id", "driveFolderId", "name", "track", "description", "autoAnalyze", "useInVideos", "sortIndex")
SELECT 'quelle-promo-sommer', '1_6vabm-n5J8YikFpCgUOVEvVVUqnIsfJ', 'Sommerkollektion', 'promo',
       'Sommerkollektion: Kleidung fuer warme Tage, kurze Aermel und kurze Hosen.', true, true, 1
WHERE EXISTS (
    SELECT 1 FROM "Clip"
    WHERE "track" = 'promo' AND "rootFolderId" IS NULL
      AND "sourceFolderId" = '1_6vabm-n5J8YikFpCgUOVEvVVUqnIsfJ'
)
AND NOT EXISTS (
    SELECT 1 FROM "SourceFolder"
    WHERE "track" = 'promo' AND "driveFolderId" = '1_6vabm-n5J8YikFpCgUOVEvVVUqnIsfJ'
);

UPDATE "Clip"
SET "rootFolderId" = '1_6vabm-n5J8YikFpCgUOVEvVVUqnIsfJ'
WHERE "track" = 'promo'
  AND "rootFolderId" IS NULL
  AND "sourceFolderId" = '1_6vabm-n5J8YikFpCgUOVEvVVUqnIsfJ'
  AND EXISTS (
    SELECT 1 FROM "SourceFolder"
    WHERE "track" = 'promo' AND "driveFolderId" = '1_6vabm-n5J8YikFpCgUOVEvVVUqnIsfJ'
  );
