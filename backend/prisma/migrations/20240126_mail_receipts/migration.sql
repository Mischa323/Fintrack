-- Receipt: where it came from + email dedup metadata
ALTER TABLE "Receipt" ADD COLUMN "source" TEXT NOT NULL DEFAULT 'upload';
ALTER TABLE "Receipt" ADD COLUMN "externalId" TEXT;
ALTER TABLE "Receipt" ADD COLUMN "emailSubject" TEXT;
ALTER TABLE "Receipt" ADD COLUMN "emailFrom" TEXT;
ALTER TABLE "Receipt" ADD COLUMN "emailDate" DATETIME;
CREATE UNIQUE INDEX "Receipt_externalId_key" ON "Receipt"("externalId");

-- Settings: Microsoft Graph mail → receipt automation
ALTER TABLE "Settings" ADD COLUMN "mailEnabled" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "Settings" ADD COLUMN "mailProvider" TEXT NOT NULL DEFAULT 'msgraph';
ALTER TABLE "Settings" ADD COLUMN "mailAutoScan" BOOLEAN NOT NULL DEFAULT true;
ALTER TABLE "Settings" ADD COLUMN "mailScanIntervalMinutes" INTEGER NOT NULL DEFAULT 60;
ALTER TABLE "Settings" ADD COLUMN "mailLookbackDays" INTEGER NOT NULL DEFAULT 30;
ALTER TABLE "Settings" ADD COLUMN "mailFolder" TEXT NOT NULL DEFAULT 'inbox';
ALTER TABLE "Settings" ADD COLUMN "msGraphTenant" TEXT;
ALTER TABLE "Settings" ADD COLUMN "msGraphClientId" TEXT;
ALTER TABLE "Settings" ADD COLUMN "msGraphClientSecret" TEXT;
ALTER TABLE "Settings" ADD COLUMN "msGraphRedirectUri" TEXT;
ALTER TABLE "Settings" ADD COLUMN "msGraphRefreshToken" TEXT;
ALTER TABLE "Settings" ADD COLUMN "mailLastScanAt" DATETIME;
ALTER TABLE "Settings" ADD COLUMN "mailLastScanStatus" TEXT;
