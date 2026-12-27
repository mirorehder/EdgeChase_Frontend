-- Backflip-Warteliste: Schalter und Teilnahme-Tabelle (nur neue Tabellen, bestehende bleiben unberührt)

-- CreateTable
CREATE TABLE "BackflipConfig" (
    "id" TEXT NOT NULL DEFAULT 'default',
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "BackflipConfig_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "BackflipTeilnahme" (
    "id" TEXT NOT NULL,
    "igScopedId" TEXT NOT NULL,
    "mediaId" TEXT NOT NULL,
    "messageId" TEXT NOT NULL,
    "name" TEXT,
    "kommentar" TEXT,
    "status" TEXT NOT NULL DEFAULT 'neu',
    "hinweis" TEXT,
    "linkGesendetAm" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "BackflipTeilnahme_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "BackflipTeilnahme_messageId_key" ON "BackflipTeilnahme"("messageId");

-- CreateIndex
CREATE INDEX "BackflipTeilnahme_createdAt_idx" ON "BackflipTeilnahme"("createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "BackflipTeilnahme_igScopedId_mediaId_key" ON "BackflipTeilnahme"("igScopedId", "mediaId");
