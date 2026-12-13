-- Sports-Clips, deren Auswertung dreimal an Gemini 503 ("hohe Nachfrage")
-- gescheitert ist und die deshalb nie mehr versucht werden: Fehlerzaehler
-- zuruecksetzen, damit der Nachhol-Lauf sie auswertet. Betroffen sind nur
-- noch nie ausgewertete Clips der Sparte sports mit genau diesem Fehler.
UPDATE "Clip"
SET "analysisFailures" = 0, "analysisError" = NULL
WHERE "track" = 'sports'
  AND "analysisVersion" IS NULL
  AND "analysisFailures" >= 3
  AND "analysisError" LIKE '%503%';
