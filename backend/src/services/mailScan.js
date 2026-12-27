// Pulls invoice/receipt attachments from a connected mailbox and feeds them
// through the same pipeline as an uploaded receipt: extract the fields with the
// configured AI model, store the file, create a PENDING Receipt, then auto-link the ones
// that match a transaction unambiguously. Everything else waits for review — a
// mailbox scan never creates a transaction on its own.
const path = require("path");
const fs = require("fs");
const crypto = require("crypto");
const { PrismaClient } = require("@prisma/client");
const msGraph = require("./msGraph");
const { extractFromFile, findMatches } = require("./receipts");
const jobs = require("./scanJobs");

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

// One scan at a time: a scheduled tick that lands during a manual scan (or a
// double click) must not read the same attachments twice.
let activeJobId = null;

// Start a mailbox scan as a tracked job. Returns { ok, jobId } straight away
// (or after the scan with `wait`, which the scheduler uses); { ok: false, reason }
// when the mailbox cannot be scanned at all.
async function startMailScan({ trigger = "manual", wait = false } = {}) {
  if (activeJobId) return { ok: false, busy: true, jobId: activeJobId, reason: "A mailbox scan is already running" };

  const cfg = await msGraph.loadMailConfig({ requireEnabled: true });
  if (!cfg) return { ok: false, reason: "Mailbox scanning is disabled" };
  if (!msGraph.isConfigured(cfg)) return { ok: false, reason: "Microsoft 365 is not configured" };
  if (!msGraph.isConnected(cfg)) return { ok: false, reason: "Mailbox is not connected" };

  const job = await jobs.start({ kind: "mail", trigger, phase: "Signing in to Microsoft 365" });
  activeJobId = job.id;
  const run = runScan(job.id, cfg)
    .catch(async (err) => {
      await jobs.finish(job.id, { status: "failed", message: err.message });
      await setScanStatus(`Scan error: ${err.message}`);
    })
    .finally(() => { activeJobId = null; });
  if (wait) await run;
  return { ok: true, jobId: job.id };
}

// The scan itself. Counts every new attachment first so the job has a total,
// then reads them one by one. A failure on one document is recorded on the job
// and the scan goes on; only sign-in or listing failures end it early.
async function runScan(jobId, cfg) {
  let accessToken;
  try {
    accessToken = await msGraph.getAccessToken(cfg);
  } catch (err) {
    const message = `Authentication failed: ${err.message}`;
    await jobs.finish(jobId, { status: "failed", message });
    await setScanStatus(message);
    return;
  }

  await jobs.update(jobId, { phase: "Looking for mails with attachments" });
  const since = new Date(Date.now() - cfg.lookbackDays * 86400000);
  let messages;
  try {
    messages = await msGraph.listCandidateMessages(accessToken, { since, folder: cfg.folder });
  } catch (err) {
    const message = `Could not list messages: ${err.message}`;
    await jobs.finish(jobId, { status: "failed", message });
    await setScanStatus(message);
    return;
  }

  // Phase 1 — count. Attachment names only; nothing is downloaded yet.
  const queue = [];
  for (const [index, msg] of messages.entries()) {
    if (jobs.isCancelled(jobId)) break;
    await jobs.update(jobId, {
      phase: `Checking mail ${index + 1} of ${messages.length} for documents`,
      current: msg.subject || "(no subject)",
    });
    try {
      for (const att of await msGraph.listInvoiceAttachments(accessToken, msg.id)) {
        queue.push({ msg, att, externalId: `${msg.id}:${att.id}` });
      }
    } catch (err) {
      await jobs.addError(jobId, msg.subject || msg.id, `Could not list attachments: ${err.message}`);
    }
  }

  // Attachments pulled on an earlier scan are skipped, found in one query.
  const seen = new Set();
  for (let i = 0; i < queue.length; i += 500) {
    const ids = queue.slice(i, i + 500).map((q) => q.externalId);
    const rows = await prisma.receipt.findMany({ where: { externalId: { in: ids } }, select: { externalId: true } });
    rows.forEach((r) => seen.add(r.externalId));
  }
  const todo = queue.filter((q) => !seen.has(q.externalId));
  await jobs.update(jobId, { total: todo.length, skipped: queue.length - todo.length, phase: "Reading documents", current: null });

  // Phase 2 — read, store and match each new document.
  fs.mkdirSync(RECEIPT_DIR, { recursive: true });
  for (const { msg, att, externalId } of todo) {
    if (jobs.isCancelled(jobId)) break;
    const label = msg.subject ? `${att.name} — ${msg.subject}` : att.name;
    await jobs.update(jobId, { current: label });
    try {
      const linked = await importAttachment(accessToken, msg, att, externalId);
      await jobs.update(jobId, { inc: { processed: 1, created: 1, linked: linked ? 1 : 0 } });
    } catch (err) {
      await jobs.addError(jobId, label, err.message);
      await jobs.update(jobId, { inc: { processed: 1 } });
    }
  }

  const job = await jobs.get(jobId);
  const cancelled = jobs.isCancelled(jobId);
  const summary = `${job.created} new, ${job.linked} linked, ${job.skipped} already seen${job.failed ? `, ${job.failed} failed` : ""}`;
  await jobs.finish(jobId, { message: cancelled ? `Stopped — ${summary}` : summary });
  await setScanStatus(`${cancelled ? "Stopped" : "OK"} — ${summary}`, new Date());
}

// Download, read, store and (when unambiguous) link one attachment. Throws with
// a readable message when the document cannot be used. Returns true if linked.
async function importAttachment(accessToken, msg, att, externalId) {
  const buffer = await msGraph.getAttachmentContent(accessToken, msg.id, att.id);
  // A scanned PDF with no text layer, or an attachment that is not really a
  // document, throws here with the reason — common for mail.
  const extracted = await extractFromFile(buffer, att.mimeType);

  const storedName = `${crypto.randomUUID()}${extFor(att.name, att.mimeType)}`;
  try {
    fs.writeFileSync(path.join(RECEIPT_DIR, storedName), buffer);
  } catch (err) {
    throw new Error(`could not store file (${err.message})`);
  }

  const receipt = await prisma.receipt.create({
    data: {
      filename: att.name,
      storedName,
      mimeType: att.mimeType,
      size: att.size || buffer.length,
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

  // Auto-link only an unambiguous, strong match — same rule as the upload
  // auto-link route. Everything else waits for review on the Receipts page.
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
      await prisma.receipt.update({ where: { id: receipt.id }, data: { transactionId: best.id, status: "MATCHED" } });
      return true;
    }
  } catch {
    // Matching is best-effort; the receipt stays PENDING for manual review.
  }
  return false;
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

  await startMailScan({ trigger: "scheduled", wait: true });
}

module.exports = { startMailScan, maybeScheduledScan };
