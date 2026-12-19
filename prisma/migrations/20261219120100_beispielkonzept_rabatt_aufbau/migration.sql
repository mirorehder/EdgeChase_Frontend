-- Beispielkonzept fuer die deutsche Promo-Sparte: Rabatt-Reel mit durchgehendem
-- deutschem Text, erst 3 Action-Clips, dann 4 Kleidershots. Nur anlegen, wenn
-- es noch nicht da ist - ein spaeter bearbeitetes Konzept wird nie ueberschrieben.
INSERT INTO "Concept" (
  "id", "title", "track", "hookText", "textPhases", "textStyle",
  "clipCount", "totalSeconds", "secondsPerScene",
  "theme", "postCaption", "notes", "ordnerIds", "clipPlan"
)
SELECT
  'promo_de-beispiel-lifestyle-aufbau',
  'Lifestyle-Aufbau: 3 Action, dann Kleidershots (Beispiel)',
  'promo_de',
  E'Wenn das dein Lifestyle ist …\nFolge uns & kommentier deinen Namen\nfür deinen persönlichen Rabattcode\nVersand CH/DE/AT',
  '[{"text":"Wenn das dein Lifestyle ist …\nFolge uns & kommentier deinen Namen\nfür deinen persönlichen Rabattcode\nVersand CH/DE/AT","seconds":14,"role":"plain","sceneHint":"Zuerst Action, danach Kleidershots","useReference":false}]'::jsonb,
  'reference',
  7, 14, 2,
  'Zuerst drei verrückte Action-Clips (Parkour, Sprünge, Freestyle), möglichst schon in EdgeChase-Kleidung, danach Kleidershots mit Produkten und Logo.',
  E'Wenn das dein Lifestyle ist, bist du hier richtig 🤙\nFolge uns und kommentier deinen Namen – du bekommst deinen persönlichen Rabattcode für unsere Kleidung.\nVersand CH/DE/AT',
  'Beispielkonzept. Der Abschnitt "Action" nimmt noch aus allen Ordnern - wähle dort den Ordner mit Action-Clips (in EdgeChase-Kleidung), sobald er in der Clip-Bibliothek liegt. "Kleidershots" nimmt aus "Videos" und "Sommerkollektion".',
  ARRAY[]::TEXT[],
  '[{"label":"Action","anzahl":3,"sekunden":2,"ordnerIds":[]},{"label":"Kleidershots","anzahl":4,"sekunden":2,"ordnerIds":["1C4hMu8nycB-If-7uACz_rwB_OSRu6tY6","1_6vabm-n5J8YikFpCgUOVEvVVUqnIsfJ"]}]'::jsonb
WHERE NOT EXISTS (SELECT 1 FROM "Concept" WHERE "id" = 'promo_de-beispiel-lifestyle-aufbau');
