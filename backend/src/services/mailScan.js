// Orchestrates an email → invoice scan: fetch attachments, extract fields with the AI provider,
// store PendingInvoice rows, and auto-link confident matches.
const fs = require("fs");
const path = require("path");
const { PrismaClient } = require("@prisma/client");
const {
  loadMailConfig, isConfigured, isConnected, getAccessToken,
  listCandidateMessages, listInvoiceAttachments,
} = require("./msGraph");
const { loadAiConfig, extractInvoice } = require("./aiTagging");
const { UPLOAD_DIR, findMatches, linkInvoiceToTransaction } = require("./invoiceService");

const prisma = new PrismaClient();

const MAX_ATTACHMENTS_PER_SCAN = 50;
const EXT_BY_MIME = {
  "application/pdf": ".pdf", "image/png": ".png", "image/jpeg": ".jpg",
  "image/jpg": ".jpg", "image/webp": ".webp", "image/gif": ".gif",
};

let scanning = false;

function storeFile(buffer, filename, mimeType) {
  const ext = EXT_BY_MIME[mimeType] || path.extname(filename) || "";
  const storagePath = `${Date.now()}-${Math.random().toString(36).slice(2, 10)}${ext}`;
  fs.writeFileSync(path.join(UPLOAD_DIR, storagePath), buffer);
  return storagePath;
}

// Run a full mailbox scan. Returns a summary object. Never runs two scans at once.
async function scanMailbox() {
  if (scanning) return { skipped: true, reason: "A scan is already running" };
  scanning = true;
  const summary = { messages: 0, attachments: 0, created: 0, autoLinked: 0, pending: 0, errors: [] };

  try {
    const cfg = await loadMailConfig();
    if (!cfg) throw new Error("Mail integration is disabled");
    if (!isConfigured(cfg)) throw new Error("Microsoft Graph is not configured");
    if (!isConnected(cfg)) throw new Error("Mailbox is not connected");

    const aiConfig = await loadAiConfig({ requireEnabled: false }).catch(() => null);

    // Scan from the last scan time (with a small overlap), or the lookback window on first run.
    const since = cfg.lastScanAt
      ? new Date(new Date(cfg.lastScanAt).getTime() - 60 * 60 * 1000)
      : new Date(Date.now() - cfg.lookbackDays * 86400000);

    const accessToken = await getAccessToken(cfg);
    const messages = await listCandidateMessages(accessToken, { since, folder: cfg.folder });
    summary.messages = messages.length;

    let processed = 0;
    for (const msg of messages) {
      if (processed >= MAX_ATTACHMENTS_PER_SCAN) break;
      let attachments;
      try {
        attachments = await listInvoiceAttachments(accessToken, msg.id);
      } catch (e) {
        summary.errors.push(`message ${msg.id}: ${e.message}`);
        continue;
      }

      for (const att of attachments) {
        if (processed >= MAX_ATTACHMENTS_PER_SCAN) break;
        const externalId = `${msg.id}:${att.id}`;
        const exists = await prisma.pendingInvoice.findUnique({ where: { externalId } });
        if (exists) continue;

        summary.attachments++;
        processed++;

        const storagePath = storeFile(att.buffer, att.name, att.mimeType);

        // Extract invoice fields (best-effort — a failure still records the invoice for manual review).
        let fields = { vendor: null, amount: null, currency: null, invoiceDate: null, invoiceNumber: null, raw: null };
        if (aiConfig) {
          try {
            fields = await extractInvoice({ buffer: att.buffer, mimeType: att.mimeType, filename: att.name }, aiConfig);
          } catch (e) {
            summary.errors.push(`extract ${att.name}: ${e.message}`);
          }
        }

        const invoice = await prisma.pendingInvoice.create({
          data: {
            source: "email",
            externalId,
            emailSubject: msg.subject || null,
            emailFrom: msg.from?.emailAddress?.address || null,
            emailDate: msg.receivedDateTime ? new Date(msg.receivedDateTime) : null,
            filename: att.name,
            mimeType: att.mimeType,
            size: att.size,
            storagePath,
            vendor: fields.vendor,
            amount: fields.amount,
            currency: fields.currency,
            invoiceDate: fields.invoiceDate,
            invoiceNumber: fields.invoiceNumber,
            rawExtract: fields.raw,
          },
        });
        summary.created++;

        // Auto-link confident matches; otherwise leave it pending for review.
        try {
          const { autoMatch } = await findMatches(invoice);
          if (autoMatch) {
            await linkInvoiceToTransaction(invoice.id, autoMatch.id);
            summary.autoLinked++;
          } else {
            summary.pending++;
          }
        } catch (e) {
          summary.pending++;
          summary.errors.push(`match ${att.name}: ${e.message}`);
        }
      }
    }

    await prisma.settings.update({
      where: { id: "singleton" },
      data: { mailLastScanAt: new Date(), mailLastScanStatus: summary.errors.length ? "partial" : "ok" },
    });
    return summary;
  } catch (e) {
    await prisma.settings.update({
      where: { id: "singleton" },
      data: { mailLastScanStatus: `error: ${e.message}`.slice(0, 200) },
    }).catch(() => {});
    throw e;
  } finally {
    scanning = false;
  }
}

// Called by the scheduler: scan only when enabled, connected, auto-scan on, and the interval has elapsed.
async function maybeScheduledScan() {
  const cfg = await loadMailConfig().catch(() => null);
  if (!cfg || !cfg.autoScan || !isConfigured(cfg) || !isConnected(cfg)) return;
  if (cfg.lastScanAt) {
    const elapsedMin = (Date.now() - new Date(cfg.lastScanAt).getTime()) / 60000;
    if (elapsedMin < cfg.intervalMinutes) return;
  }
  await scanMailbox().catch((e) => console.error("Scheduled mail scan failed:", e.message));
}

module.exports = { scanMailbox, maybeScheduledScan };
