-- Backflip: der Ablauf hängt jetzt am Kommentar statt an einer geteilten DM.
-- Die Spalte heisst deshalb kommentarId (vorher messageId); Daten bleiben erhalten.
ALTER TABLE "BackflipTeilnahme" RENAME COLUMN "messageId" TO "kommentarId";
ALTER INDEX "BackflipTeilnahme_messageId_key" RENAME TO "BackflipTeilnahme_kommentarId_key";
