-- Vollstaendig geloeschte Clips: nur die Drive-ID, damit der Ordnerabgleich
-- die Datei nicht wieder aufnimmt. Rein additiv (neue Tabelle).
CREATE TABLE "GeloeschterClip" (
    "id" TEXT NOT NULL,
    "driveFileId" TEXT NOT NULL,
    "track" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "GeloeschterClip_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "GeloeschterClip_driveFileId_track_key" ON "GeloeschterClip"("driveFileId", "track");
