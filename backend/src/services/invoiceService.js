// Matching pending invoices to transactions, and turning them into attachments / expenses.
const fs = require("fs");
const path = require("path");
const { PrismaClient } = require("@prisma/client");
const { loadAiConfig, tagStoredAttachment } = require("./aiTagging");

const prisma = new PrismaClient();

// Invoice files are stored in the same directory as transaction attachments, so that linking is
// just a matter of creating an Attachment row that references the already-stored file (no copy).
const UPLOAD_DIR = path.join(__dirname, "../../uploads/attachments");
fs.mkdirSync(UPLOAD_DIR, { recursive: true });

const ATT_SELECT = { id: true, filename: true, mimeType: true, size: true, tags: true, createdAt: true };

const DATE_WINDOW_DAYS = 14; // how far a payment may sit from the invoice date
const AMOUNT_EXACT = 0.02; // absolute tolerance for an "exact" amount match

function daysBetween(a, b) {
  return Math.abs((new Date(a).getTime() - new Date(b).getTime()) / 86400000);
}

function tokens(s) {
  return String(s || "").toLowerCase().split(/[^a-z0-9]+/).filter((t) => t.length >= 3);
}

function vendorMatches(vendor, description) {
  const vt = new Set(tokens(vendor));
  if (!vt.size) return false;
  return tokens(description).some((t) => vt.has(t));
}

// Score how well a transaction matches an invoice. Returns null when the amount is not even close.
function scoreCandidate(invoice, txn) {
  const amount = invoice.amount != null ? Number(invoice.amount) : null;
  if (amount == null) return null;
  const txnAmount = Math.abs(Number(txn.amount));
  const amountDiff = Math.abs(txnAmount - amount);
  const amountClose = amountDiff <= Math.max(0.5, amount * 0.02);
  if (!amountClose) return null;
  const amountExact = amountDiff <= AMOUNT_EXACT;

  let dateDiff = null;
  if (invoice.invoiceDate) dateDiff = daysBetween(invoice.invoiceDate, txn.date);

  let score = amountExact ? 100 : 60;
  if (dateDiff != null) score += Math.max(0, 30 - dateDiff * 2);
  const vendor = vendorMatches(invoice.vendor, txn.description);
  if (vendor) score += 20;

  return { amountExact, amountClose, dateDiff, vendor, score };
}

// Find candidate transactions for an invoice. Returns { candidates: [...], autoMatch: txn|null }.
async function findMatches(invoice) {
  const amount = invoice.amount != null ? Number(invoice.amount) : null;
  if (amount == null) return { candidates: [], autoMatch: null };

  // Narrow the DB query: expenses in a date window (or a recent window when no invoice date is known).
  const where = { type: "EXPENSE" };
  if (invoice.invoiceDate) {
    const lo = new Date(invoice.invoiceDate); lo.setDate(lo.getDate() - DATE_WINDOW_DAYS);
    const hi = new Date(invoice.invoiceDate); hi.setDate(hi.getDate() + DATE_WINDOW_DAYS);
    where.date = { gte: lo, lte: hi };
  } else {
    const lo = new Date(); lo.setDate(lo.getDate() - 90);
    where.date = { gte: lo };
  }

  const txns = await prisma.transaction.findMany({
    where,
    include: { account: true, category: true },
    orderBy: { date: "desc" },
    take: 200,
  });

  const scored = [];
  for (const t of txns) {
    const s = scoreCandidate(invoice, t);
    if (s) scored.push({ transaction: t, ...s });
  }
  scored.sort((a, b) => b.score - a.score);

  // Confident auto-match: exactly one transaction whose amount is exact and (if dated) within window.
  const exact = scored.filter((c) => c.amountExact && (c.dateDiff == null ? !!invoice.invoiceDate : c.dateDiff <= DATE_WINDOW_DAYS));
  const autoMatch = exact.length === 1 ? exact[0].transaction : null;

  return { candidates: scored.slice(0, 5), autoMatch };
}

// Create an Attachment on a transaction that references the invoice's stored file, then best-effort tag it.
async function attachInvoiceToTransaction(invoice, transactionId) {
  const attachment = await prisma.attachment.create({
    data: {
      transactionId,
      filename: invoice.filename,
      mimeType: invoice.mimeType,
      size: invoice.size,
      storagePath: invoice.storagePath,
    },
    select: { ...ATT_SELECT, storagePath: true },
  });

  const aiConfig = await loadAiConfig().catch(() => null);
  if (aiConfig) {
    try { attachment.tags = JSON.stringify(await tagStoredAttachment(attachment, aiConfig)); }
    catch (e) { console.error(`AI tagging failed for invoice attachment ${attachment.id}:`, e.message); }
  }
  return attachment;
}

// Link an invoice to an existing transaction.
async function linkInvoiceToTransaction(invoiceId, transactionId) {
  const invoice = await prisma.pendingInvoice.findUnique({ where: { id: invoiceId } });
  if (!invoice) throw new Error("Invoice not found");
  const txn = await prisma.transaction.findUnique({ where: { id: transactionId } });
  if (!txn) throw new Error("Transaction not found");

  const attachment = await attachInvoiceToTransaction(invoice, transactionId);
  await prisma.pendingInvoice.update({
    where: { id: invoiceId },
    data: { status: "linked", matchedTxnId: transactionId, attachmentId: attachment.id },
  });
  return { ...attachment, storagePath: undefined };
}

function delta(type, amount) {
  return type === "INCOME" ? Number(amount) : -Number(amount);
}

// Create a new transaction from an invoice ("yes, this is a new expense") and attach the invoice to it.
async function createExpenseFromInvoice(invoiceId, input) {
  const invoice = await prisma.pendingInvoice.findUnique({ where: { id: invoiceId } });
  if (!invoice) throw new Error("Invoice not found");

  const type = input.type === "INCOME" ? "INCOME" : "EXPENSE";
  const amount = input.amount != null ? Number(input.amount) : (invoice.amount != null ? Number(invoice.amount) : null);
  if (amount == null || !Number.isFinite(amount)) throw new Error("An amount is required");
  if (!input.accountId) throw new Error("An account is required");
  const description = (input.description || invoice.vendor || invoice.filename || "Invoice").toString().slice(0, 200);
  const date = input.date ? new Date(input.date) : (invoice.invoiceDate || new Date());

  const txn = await prisma.$transaction(async (tx) => {
    const t = await tx.transaction.create({
      data: {
        accountId: input.accountId,
        categoryId: input.categoryId || null,
        amount,
        description,
        date,
        type,
        notes: input.notes || (invoice.invoiceNumber ? `Invoice ${invoice.invoiceNumber}` : null),
      },
    });
    await tx.account.update({ where: { id: input.accountId }, data: { balance: { increment: delta(type, amount) } } });
    return t;
  });

  const attachment = await attachInvoiceToTransaction(invoice, txn.id);
  await prisma.pendingInvoice.update({
    where: { id: invoiceId },
    data: { status: "expense_created", matchedTxnId: txn.id, attachmentId: attachment.id },
  });
  return { transaction: txn, attachment: { ...attachment, storagePath: undefined } };
}

// Dismiss an invoice (not an expense / already recorded). Removes the stored file if nothing links it.
async function dismissInvoice(invoiceId) {
  const invoice = await prisma.pendingInvoice.findUnique({ where: { id: invoiceId } });
  if (!invoice) throw new Error("Invoice not found");
  if (!invoice.attachmentId && invoice.storagePath) {
    fs.unlink(path.join(UPLOAD_DIR, invoice.storagePath), () => {});
  }
  await prisma.pendingInvoice.update({ where: { id: invoiceId }, data: { status: "dismissed" } });
}

module.exports = {
  UPLOAD_DIR,
  findMatches,
  linkInvoiceToTransaction,
  createExpenseFromInvoice,
  dismissInvoice,
};
