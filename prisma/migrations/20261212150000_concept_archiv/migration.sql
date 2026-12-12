-- Konzepte koennen archiviert werden: sie bleiben erhalten, werden aber nirgends
-- mehr verwendet. Rein additiv, Vorgabe "nicht archiviert".
ALTER TABLE "Concept" ADD COLUMN "archived" BOOLEAN NOT NULL DEFAULT false;
