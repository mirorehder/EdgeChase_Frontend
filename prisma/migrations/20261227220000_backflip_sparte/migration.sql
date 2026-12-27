-- Neue Sparte "Backflip Warteliste" (Schluessel "backflip").
--
-- Videos, die zur Backflip-Warteliste aufrufen. Eigene Clip-Bibliothek: der
-- Drive-Ordner "Backflip Footage" (im EdgeChase-Ordner). Konzepte gibt es
-- keine - die legt der Nutzer im Dashboard selbst an.

-- Der Zeitplan startet abgeschaltet: er soll erst laufen, wenn jemand ihn
-- bewusst einschaltet.
INSERT INTO "TrackSchedule" ("id", "enabled", "videosPerDay", "conceptMode", "conceptIds", "updatedAt")
VALUES ('backflip', false, 1, 'rotation', '[]', CURRENT_TIMESTAMP)
ON CONFLICT ("id") DO NOTHING;

-- Den Ordner "Backflip Footage" als Quellordner der Sparte eintragen. Ordner-IDs
-- sind keine Geheimnisse. Die Clips werden beim naechsten Abgleich eingelesen
-- und analysiert.
INSERT INTO "SourceFolder" ("id", "driveFolderId", "name", "track", "description", "autoAnalyze", "useInVideos", "sortIndex")
SELECT 'quelle-backflip-1', '1BCNepW7Pf3ghF6ONFhvSRCFrRBDqNo5b', 'Backflip Footage', 'backflip',
       'Nur Backflips: jeder gelungene Backflip, egal wie hoch und wo (Boden, Mauer, Bruecke, Halle).',
       true, true, 0
WHERE NOT EXISTS (
    SELECT 1 FROM "SourceFolder"
    WHERE "track" = 'backflip' AND "driveFolderId" = '1BCNepW7Pf3ghF6ONFhvSRCFrRBDqNo5b'
);
