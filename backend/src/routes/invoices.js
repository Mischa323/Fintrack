const express = require("express");
const fs = require("fs");
const path = require("path");
const { PrismaClient } = require("@prisma/client");
const { scanMailbox } = require("../services/mailScan");
const {
  UPLOAD_DIR, findMatches, linkInvoiceToTransaction, createExpenseFromInvoice, dismissInvoice,
} = require("../services/invoiceService");

const router = express.Router();
const prisma = new PrismaClient();

function toNum(v) {
  return v == null ? null : Number(v);
}

function serialize(inv) {
  return {
    id: inv.id,
    source: inv.source,
    emailSubject: inv.emailSubject,
    emailFrom: inv.emailFrom,
    emailDate: inv.emailDate,
    filename: inv.filename,
    mimeType: inv.mimeType,
    size: inv.size,
    vendor: inv.vendor,
    amount: toNum(inv.amount),
    currency: inv.currency,
    invoiceDate: inv.invoiceDate,
    invoiceNumber: inv.invoiceNumber,
    status: inv.status,
    matchedTxnId: inv.matchedTxnId,
    attachmentId: inv.attachmentId,
    createdAt: inv.createdAt,
  };
}

function serializeCandidate(c) {
  const t = c.transaction;
  return {
    transactionId: t.id,
    description: t.description,
    amount: Math.abs(Number(t.amount)),
    type: t.type,
    date: t.date,
    account: t.account?.name || null,
    category: t.category?.name || null,
    score: Math.round(c.score),
    amountExact: c.amountExact,
    dateDiff: c.dateDiff == null ? null : Math.round(c.dateDiff),
    vendorMatch: c.vendor,
  };
}

// GET /invoices?status=pending — list invoices (default: pending)
router.get("/", async (req, res) => {
  const status = req.query.status || "pending";
  const where = status === "all" ? {} : { status };
  const invoices = await prisma.pendingInvoice.findMany({ where, orderBy: { createdAt: "desc" }, take: 200 });
  res.json(invoices.map(serialize));
});

// GET /invoices/count — pending count for the nav badge
router.get("/count", async (_req, res) => {
  const pending = await prisma.pendingInvoice.count({ where: { status: "pending" } });
  res.json({ pending });
});

// POST /invoices/scan — run a mailbox scan now
router.post("/scan", async (_req, res) => {
  try {
    const summary = await scanMailbox();
    res.json(summary);
  } catch (e) {
    res.status(400).json({ error: e.message });
  }
});

// GET /invoices/:id/matches — suggested transactions for an invoice
router.get("/:id/matches", async (req, res) => {
  const invoice = await prisma.pendingInvoice.findUnique({ where: { id: req.params.id } });
  if (!invoice) return res.status(404).json({ error: "Invoice not found" });
  const { candidates, autoMatch } = await findMatches({ ...invoice, amount: toNum(invoice.amount) });
  res.json({ candidates: candidates.map(serializeCandidate), autoMatchId: autoMatch?.id || null });
});

// GET /invoices/:id/file — stream the stored invoice file for inline viewing
router.get("/:id/file", async (req, res) => {
  const inv = await prisma.pendingInvoice.findUnique({ where: { id: req.params.id } });
  if (!inv) return res.status(404).json({ error: "Invoice not found" });
  const filePath = path.join(UPLOAD_DIR, inv.storagePath);
  if (!fs.existsSync(filePath)) return res.status(404).json({ error: "File missing" });
  res.setHeader("Content-Type", inv.mimeType);
  res.setHeader("Content-Disposition", `inline; filename="${encodeURIComponent(inv.filename)}"`);
  fs.createReadStream(filePath).pipe(res);
});

// POST /invoices/:id/link { transactionId } — link to an existing transaction
router.post("/:id/link", async (req, res) => {
  const { transactionId } = req.body;
  if (!transactionId) return res.status(400).json({ error: "transactionId is required" });
  try {
    const attachment = await linkInvoiceToTransaction(req.params.id, transactionId);
    res.json({ ok: true, attachment });
  } catch (e) {
    res.status(400).json({ error: e.message });
  }
});

// POST /invoices/:id/expense — create a new transaction from the invoice and attach it
router.post("/:id/expense", async (req, res) => {
  try {
    const result = await createExpenseFromInvoice(req.params.id, req.body || {});
    res.status(201).json(result);
  } catch (e) {
    res.status(400).json({ error: e.message });
  }
});

// DELETE /invoices/:id — dismiss (not an expense / already recorded)
router.delete("/:id", async (req, res) => {
  try {
    await dismissInvoice(req.params.id);
    res.status(204).end();
  } catch (e) {
    res.status(400).json({ error: e.message });
  }
});

module.exports = router;
