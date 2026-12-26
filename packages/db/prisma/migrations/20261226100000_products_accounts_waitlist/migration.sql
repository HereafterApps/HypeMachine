-- Products (parent of campaigns), account permissions, content formats, waitlist.

-- CreateEnum
CREATE TYPE "ContentFormat" AS ENUM ('CHARACTER_SHOW', 'EXPLAINER', 'QA', 'STORY', 'TEASER', 'LAUNCH');

-- AlterEnum
ALTER TYPE "Platform" ADD VALUE 'TELEGRAM';

-- AlterTable
ALTER TABLE "Campaign" ADD COLUMN     "formats" "ContentFormat"[] DEFAULT ARRAY[]::"ContentFormat"[],
ADD COLUMN     "productId" TEXT;

-- AlterTable
ALTER TABLE "GeneratedContent" ADD COLUMN     "format" "ContentFormat";

-- AlterTable
ALTER TABLE "PublishedPost" ADD COLUMN     "accountId" TEXT;

-- CreateTable
CREATE TABLE "Product" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "slug" TEXT NOT NULL,
    "status" "EntityStatus" NOT NULL DEFAULT 'ACTIVE',
    "description" TEXT NOT NULL DEFAULT '',
    "url" TEXT,
    "targetAudience" TEXT,
    "mainMessage" TEXT,
    "brandVoice" TEXT,
    "facts" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "bannedClaims" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "bannedTopics" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "monthlyBudgetUsd" DOUBLE PRECISION,
    "waitlistEnabled" BOOLEAN NOT NULL DEFAULT false,
    "waitlistHeadline" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Product_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ProductAccount" (
    "productId" TEXT NOT NULL,
    "accountId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ProductAccount_pkey" PRIMARY KEY ("productId","accountId")
);

-- CreateTable
CREATE TABLE "CampaignAccount" (
    "campaignId" TEXT NOT NULL,
    "accountId" TEXT NOT NULL,

    CONSTRAINT "CampaignAccount_pkey" PRIMARY KEY ("campaignId","accountId")
);

-- CreateTable
CREATE TABLE "WaitlistSignup" (
    "id" TEXT NOT NULL,
    "productId" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "consentText" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "WaitlistSignup_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "Product_slug_key" ON "Product"("slug");

-- CreateIndex
CREATE INDEX "ProductAccount_accountId_idx" ON "ProductAccount"("accountId");

-- CreateIndex
CREATE INDEX "CampaignAccount_accountId_idx" ON "CampaignAccount"("accountId");

-- CreateIndex
CREATE UNIQUE INDEX "WaitlistSignup_productId_email_key" ON "WaitlistSignup"("productId", "email");

-- CreateIndex
CREATE INDEX "Campaign_productId_idx" ON "Campaign"("productId");

-- AddForeignKey
ALTER TABLE "ProductAccount" ADD CONSTRAINT "ProductAccount_productId_fkey" FOREIGN KEY ("productId") REFERENCES "Product"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProductAccount" ADD CONSTRAINT "ProductAccount_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "PlatformAccount"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CampaignAccount" ADD CONSTRAINT "CampaignAccount_campaignId_fkey" FOREIGN KEY ("campaignId") REFERENCES "Campaign"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CampaignAccount" ADD CONSTRAINT "CampaignAccount_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "PlatformAccount"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "WaitlistSignup" ADD CONSTRAINT "WaitlistSignup_productId_fkey" FOREIGN KEY ("productId") REFERENCES "Product"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Campaign" ADD CONSTRAINT "Campaign_productId_fkey" FOREIGN KEY ("productId") REFERENCES "Product"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PublishedPost" ADD CONSTRAINT "PublishedPost_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "PlatformAccount"("id") ON DELETE SET NULL ON UPDATE CASCADE;


-- Backfill: one product per distinct product name on existing campaigns, so
-- nothing stops working after the upgrade. Additive except that campaign
-- values identical to the new product's are cleared and inherited instead.
CREATE TEMP TABLE "_campaign_product" AS
SELECT
  c."id" AS "campaignId",
  c."personaId",
  c."updatedAt",
  trim(c."productName") AS "name",
  c."productDescription",
  c."productUrl",
  COALESCE(
    NULLIF(left(trim(both '-' from regexp_replace(lower(trim(c."productName")), '[^a-z0-9]+', '-', 'g')), 64), ''),
    'product-' || left(md5(trim(c."productName")), 8)
  ) AS "slug"
FROM "Campaign" c
WHERE trim(COALESCE(c."productName", '')) <> '';

INSERT INTO "Product" ("id", "name", "slug", "description", "url", "updatedAt")
SELECT DISTINCT ON ("slug")
  'prd_' || md5("slug"), "name", "slug", COALESCE("productDescription", ''), NULLIF("productUrl", ''), CURRENT_TIMESTAMP
FROM "_campaign_product"
ORDER BY "slug", "updatedAt" DESC;

UPDATE "Campaign" c SET "productId" = p."id"
FROM "_campaign_product" t JOIN "Product" p ON p."slug" = t."slug"
WHERE c."id" = t."campaignId";

UPDATE "Campaign" c SET
  "productName" = CASE WHEN trim(c."productName") = p."name" THEN NULL ELSE c."productName" END,
  "productDescription" = NULLIF(c."productDescription", p."description"),
  "productUrl" = NULLIF(c."productUrl", p."url")
FROM "Product" p WHERE c."productId" = p."id";

-- Every account a persona already had stays usable for the products it promotes.
INSERT INTO "ProductAccount" ("productId", "accountId")
SELECT DISTINCT p."id", a."id"
FROM "_campaign_product" t
JOIN "Product" p ON p."slug" = t."slug"
JOIN "PlatformAccount" a ON a."personaId" = t."personaId";

-- Link old posts to their account only where there is no doubt which one it was.
UPDATE "PublishedPost" pp SET "accountId" = one."accountId"
FROM "GeneratedContent" g
JOIN (
  SELECT "personaId", "platform", min("id") AS "accountId"
  FROM "PlatformAccount" GROUP BY "personaId", "platform" HAVING count(*) = 1
) one ON one."personaId" = g."personaId"
WHERE pp."generatedContentId" = g."id" AND one."platform" = pp."platform";

DROP TABLE "_campaign_product";
