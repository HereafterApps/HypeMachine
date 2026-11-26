-- Video pipeline, platform account identity, publish failure reason, cost breakdown.

-- AlterTable
ALTER TABLE "Persona" ADD COLUMN "voiceId" TEXT,
ADD COLUMN "avatarId" TEXT,
ADD COLUMN "cameraStyle" TEXT;

-- AlterTable
ALTER TABLE "PlatformAccount" ADD COLUMN "externalId" TEXT,
ADD COLUMN "scope" TEXT,
ADD COLUMN "lastError" TEXT;

-- AlterTable
ALTER TABLE "GeneratedContent" ADD COLUMN "lastError" TEXT;

-- AlterTable
ALTER TABLE "VideoAsset" ADD COLUMN "durationSec" DOUBLE PRECISION,
ADD COLUMN "costUsd" DOUBLE PRECISION,
ADD COLUMN "metadata" JSONB;

-- AlterTable
ALTER TABLE "JobLog" ADD COLUMN "metadata" JSONB;

-- CreateIndex
CREATE INDEX "JobLog_contentId_idx" ON "JobLog"("contentId");
