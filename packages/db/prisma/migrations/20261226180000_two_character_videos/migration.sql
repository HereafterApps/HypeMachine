-- Two-character videos: a guest character on campaigns and on the content made with it.

-- AlterEnum
ALTER TYPE "ContentFormat" ADD VALUE 'DEBATE';
ALTER TYPE "ContentFormat" ADD VALUE 'SKIT';

-- AlterTable
ALTER TABLE "Campaign" ADD COLUMN     "guestPersonaId" TEXT;

-- AlterTable
ALTER TABLE "GeneratedContent" ADD COLUMN     "guestPersonaId" TEXT;

-- AddForeignKey
ALTER TABLE "Campaign" ADD CONSTRAINT "Campaign_guestPersonaId_fkey" FOREIGN KEY ("guestPersonaId") REFERENCES "Persona"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "GeneratedContent" ADD CONSTRAINT "GeneratedContent_guestPersonaId_fkey" FOREIGN KEY ("guestPersonaId") REFERENCES "Persona"("id") ON DELETE SET NULL ON UPDATE CASCADE;
