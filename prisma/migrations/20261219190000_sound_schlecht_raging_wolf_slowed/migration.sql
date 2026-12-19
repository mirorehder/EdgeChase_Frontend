-- "Raging Wolf (Slowed)" (zooomball) - der Sound des zuletzt geposteten Videos
-- (Promo Deutsch, Testvideo vom 19.12.) - wurde vom Nutzer als schlecht
-- bewertet (wie der Daumen nach unten in der Sound-Liste): er wird nirgends mehr
-- gewaehlt. Nur dieser eine Sound, andere Fassungen des Liedes bleiben im Pool.
UPDATE "SoundBibliothek"
SET "urteil" = 'schlecht', "urteilAt" = NOW()
WHERE "audioId" = '28510558731956127'
  AND "urteil" IS DISTINCT FROM 'schlecht';
