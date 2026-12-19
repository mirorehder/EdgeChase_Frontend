-- "Hey Roman Numeral IIV Katt Drop It Like It's Hot" (kattmckinney) wurde vom
-- Nutzer als schlecht bewertet (wie der Daumen nach unten in der Sound-Liste):
-- der Sound wird nirgends mehr gewaehlt. Nur dieser eine Sound.
UPDATE "SoundBibliothek"
SET "urteil" = 'schlecht', "urteilAt" = NOW()
WHERE "audioId" = '411513011945364'
  AND "urteil" IS DISTINCT FROM 'schlecht';
