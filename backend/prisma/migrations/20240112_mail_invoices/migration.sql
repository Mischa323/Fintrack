-- Settings: Microsoft Graph mail → invoice automation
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

-- Pending invoices pulled from email
CREATE TABLE "PendingInvoice" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "source" TEXT NOT NULL DEFAULT 'email',
    "externalId" TEXT,
    "emailSubject" TEXT,
    "emailFrom" TEXT,
    "emailDate" DATETIME,
    "filename" TEXT NOT NULL,
    "mimeType" TEXT NOT NULL,
    "size" INTEGER NOT NULL,
    "storagePath" TEXT NOT NULL,
    "vendor" TEXT,
    "amount" DECIMAL,
    "currency" TEXT,
    "invoiceDate" DATETIME,
    "invoiceNumber" TEXT,
    "rawExtract" TEXT,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "matchedTxnId" TEXT,
    "attachmentId" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL
);

CREATE UNIQUE INDEX "PendingInvoice_externalId_key" ON "PendingInvoice"("externalId");
CREATE INDEX "PendingInvoice_status_idx" ON "PendingInvoice"("status");
