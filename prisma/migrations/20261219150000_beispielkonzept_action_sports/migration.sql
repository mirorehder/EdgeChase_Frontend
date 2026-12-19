-- Beispielkonzept Promo Deutsch: der Abschnitt "Action" nimmt jetzt aus dem
-- Sports-Material (Ordner "Parkour-Bangers" der Sparte Sports). Nur, wenn das
-- Konzept noch unveraendert ist - eine Bearbeitung wird nie ueberschrieben.
UPDATE "Concept"
SET
  "clipPlan" = '[{"label":"Action","anzahl":3,"sekunden":2,"ordnerIds":["1WDtxBREWE1MPYAvqjUbAtI8mRbXziYMO"]},{"label":"Kleidershots","anzahl":4,"sekunden":2,"ordnerIds":["1C4hMu8nycB-If-7uACz_rwB_OSRu6tY6","1_6vabm-n5J8YikFpCgUOVEvVVUqnIsfJ"]}]'::jsonb,
  "notes" = 'Beispielkonzept. "Action" nimmt aus dem Sports-Material (Parkour-Bangers) - wähle dort bei Bedarf den Ordner mit Action-Clips in EdgeChase-Kleidung, sobald er in der Clip-Bibliothek liegt. "Kleidershots" nimmt aus "Videos" und "Sommerkollektion".'
WHERE "id" = 'promo_de-beispiel-lifestyle-aufbau'
  AND "clipPlan" = '[{"label":"Action","anzahl":3,"sekunden":2,"ordnerIds":[]},{"label":"Kleidershots","anzahl":4,"sekunden":2,"ordnerIds":["1C4hMu8nycB-If-7uACz_rwB_OSRu6tY6","1_6vabm-n5J8YikFpCgUOVEvVVUqnIsfJ"]}]'::jsonb;
