-- Ordner koennen im Dashboard umbenannt werden (der Drive-Name wird beim Abgleich
-- nachgezogen und ueberschriebe sonst die Umbenennung). Rein additiv.
ALTER TABLE "SourceFolder" ADD COLUMN "anzeigeName" TEXT;

-- Promo: der Ordner "Videos" heisst im Dashboard "Diagnosed".
UPDATE "SourceFolder"
SET "anzeigeName" = 'Diagnosed'
WHERE "track" = 'promo'
  AND "driveFolderId" = '1C4hMu8nycB-If-7uACz_rwB_OSRu6tY6'
  AND "anzeigeName" IS NULL;
