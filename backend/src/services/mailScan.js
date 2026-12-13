// Pulls invoice/receipt attachments from a connected mailbox and feeds them
// through the same pipeline as an uploaded receipt: extract the fields with the
// local model, store the file, create a PENDING Receipt, then auto-link the ones
// that match a transaction unambiguously. Everything else waits for review — a
// mailbox scan never creates a transaction on its own.
const path = require("path");
const fs = require("fs");
const crypto = require("crypto");
const { PrismaClient } = require("@prisma/client");
const msGraph = require("./msGraph");
const { extractFromFile, findMatches } = require("./receipts");

const prisma = new PrismaClient();

// Same folder the upload route writes to, resolved from this file's location.
const RECEIPT_DIR = path.join(__dirname, "../../uploads/receipts");

function extFor(name, mimeType) {
  const fromName = path.extname(name || "").toLowerCase();
  if (fromName) return fromName;
  if (mimeType === "application/pdf") return ".pdf";
  if (mimeType === "image/png") return ".png";
  if (mimeType === "image/jpeg") return ".jpg";
  return "";
}

// Scan the mailbox once. Returns a summary; never throws for a per-document
// failure (one bad attachment should not abort the batch).
async function scanMailbox({ markStatus = true } = {}) {
  const cfg = await msGraph.loadMailConfig({ requireEnabled: true });
  if (!cfg) return { ok: false, reason: "Mailbox scanning is disabled" };
  if (!msGraph.isConfigured(cfg)) return { ok: false, reason: "Microsoft 365 is not configured" };
  if (!msGraph.isConnected(cfg)) return { ok: false, reason: "Mailbox is not connected" };

  const summary = { ok: true, scanned: 0, created: 0, skipped: 0, failed: 0, linked: 0, errors: [] };

  let accessToken;
  try {
    accessToken = await msGraph.getAccessToken(cfg);
  } catch (err) {
    const status = `Authentication failed: ${err.message}`;
    if (markStatus) await setScanStatus(status);
    return { ok: false, reason: status };
  }

  const since = new Date(Date.now() - cfg.lookbackDays * 86400000);

  let messages;
  try {
    messages = await msGraph.listCandidateMessages(accessToken, { since, folder: cfg.folder });
  } catch (err) {
    const status = `Could not list messages: ${err.message}`;
    if (markStatus) await setScanStatus(status);
    return { ok: false, reason: status };
  }

  fs.mkdirSync(RECEIPT_DIR, { recursive: true });

  for (const msg of messages) {
    let attachments;
    try {
      attachments = await msGraph.listInvoiceAttachments(accessToken, msg.id);
    } catch (err) {
      summary.failed++;
      summary.errors.push(`${msg.subject || msg.id}: ${err.message}`);
      continue;
    }

    for (const att of attachments) {
      summary.scanned++;
      const externalId = `${msg.id}:${att.id}`;

      // Already pulled this exact attachment on an earlier scan.
      const existing = await prisma.receipt.findUnique({ where: { externalId } }).catch(() => null);
      if (existing) { summary.skipped++; continue; }

      let extracted;
      try {
        extracted = await extractFromFile(att.buffer, att.mimeType);
      } catch (err) {
        // A scanned PDF with no text layer, or an attachment that is not really a
        // document, is skipped rather than failing the run — common for mail.
        summary.failed++;
        summary.errors.push(`${att.name}: ${err.message}`);
        continue;
      }

      const storedName = `${crypto.randomUUID()}${extFor(att.name, att.mimeType)}`;
      try {
        fs.writeFileSync(path.join(RECEIPT_DIR, storedName), att.buffer);
      } catch (err) {
        summary.failed++;
        summary.errors.push(`${att.name}: could not store file (${err.message})`);
        continue;
      }

      const receipt = await prisma.receipt.create({
        data: {
          filename: att.name,
          storedName,
          mimeType: att.mimeType,
          size: att.size || att.buffer.length,
          merchant: extracted.merchant,
          date: extracted.date,
          amount: extracted.amount,
          currency: extracted.currency,
          kind: extracted.kind,
          rawText: extracted.summary,
          status: "PENDING",
          source: "email",
          externalId,
          emailSubject: msg.subject || null,
          emailFrom: msg.from?.emailAddress?.address || msg.from?.emailAddress?.name || null,
          emailDate: msg.receivedDateTime ? new Date(msg.receivedDateTime) : null,
        },
      });
      summary.created++;

      // Auto-link only an unambiguous, strong match — same rule as the upload
      // auto-link route. The image is kept beside the values so a misread amount
      // is still caught before it becomes anything.
      try {
        const matches = await findMatches({
          merchant: extracted.merchant,
          date: extracted.date,
          amount: extracted.amount,
          kind: extracted.kind,
        });
        const best = matches[0];
        const unambiguous = best && best.confident && (!matches[1] || matches[1].score < best.score);
        if (unambiguous) {
          await prisma.receipt.update({
            where: { id: receipt.id },
            data: { transactionId: best.id, status: "MATCHED" },
          });
          summary.linked++;
        }
      } catch {
        // Matching is best-effort; the receipt stays PENDING for manual review.
      }
    }
  }

  if (markStatus) {
    const status = `OK — ${summary.created} new, ${summary.linked} linked, ${summary.skipped} already seen${summary.failed ? `, ${summary.failed} failed` : ""}`;
    await setScanStatus(status, new Date());
  }
  return summary;
}

async function setScanStatus(status, at) {
  await prisma.settings
    .update({
      where: { id: "singleton" },
      data: { mailLastScanStatus: status, ...(at ? { mailLastScanAt: at } : {}) },
    })
    .catch(() => {});
}

// Called by the cron tick. Runs a scan only when auto-scan is on and enough time
// has passed since the last one.
async function maybeScheduledScan() {
  const cfg = await msGraph.loadMailConfig({ requireEnabled: true });
  if (!cfg || !cfg.autoScan) return;
  if (!msGraph.isConnected(cfg)) return;

  const dueAt = cfg.lastScanAt ? new Date(cfg.lastScanAt).getTime() + cfg.intervalMinutes * 60000 : 0;
  if (Date.now() < dueAt) return;

  try {
    await scanMailbox({ markStatus: true });
  } catch (err) {
    await setScanStatus(`Scan error: ${err.message}`);
  }
}

module.exports = { scanMailbox, maybeScheduledScan };
