-- Konzepte: Ordnerauswahl und Clip-Aufbau je Konzept. Rein additiv.
ALTER TABLE "Concept" ADD COLUMN "ordnerIds" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];
ALTER TABLE "Concept" ADD COLUMN "clipPlan" JSONB;
