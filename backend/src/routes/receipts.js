const express = require("express");
const multer = require("multer");
const path = require("path");
const fs = require("fs");
const { PrismaClient } = require("@prisma/client");
const { extractFromFile, findMatches } = require("../services/receipts");
const { recalculateBalance } = require("../services/accountBalance");
const jobs = require("../services/scanJobs");

const router = express.Router();
const prisma = new PrismaClient();

// Receipts are kept, not staged and deleted, so they live in their own folder
// inside the uploads volume.
const RECEIPT_DIR = path.join(__dirname, "../../uploads/receipts");
fs.mkdirSync(RECEIPT_DIR, { recursive: true });

const upload = multer({
  dest: RECEIPT_DIR,
  limits: { fileSize: 15 * 1024 * 1024 },
  fileFilter: (req, file, cb) => {
    // A PDF invoice or payslip carries real text, so it is read directly rather
    // than rasterised; photos go through the vision model.
    if (/^image\//.test(file.mimetype) || file.mimetype === "application/pdf") {
      return cb(null, true);
    }
    cb(new Error("Upload an image or a PDF"));
  },
});

// GET /receipts — newest first, with whatever they were linked to
router.get("/", async (req, res) => {
  const { status } = req.query;
  const receipts = await prisma.receipt.findMany({
    // DISCARDED rows are tombstones of deleted email receipts, never shown
    where: status ? { status } : { status: { not: "DISCARDED" } },
    orderBy: { createdAt: "desc" },
    include: {
      transaction: {
        select: {
          id: true, description: true, amount: true, date: true, type: true,
          account: { select: { id: true, name: true } },
        },
      },
    },
    take: 200,
  });
  res.json(receipts);
});

// GET /receipts/:id/image — the stored file itself
router.get("/:id/image", async (req, res) => {
  const receipt = await prisma.receipt.findUnique({ where: { id: req.params.id } });
  if (!receipt) return res.status(404).json({ error: "Receipt not found" });
  const file = path.join(RECEIPT_DIR, receipt.storedName);
  if (!fs.existsSync(file)) return res.status(404).json({ error: "The stored file is missing" });
  res.type(receipt.mimeType).sendFile(file);
});

const isDocument = (mime) => /^image\//.test(mime) || mime === "application/pdf";

// A batch takes every file and reports the unreadable ones on its job, rather
// than refusing the whole request over one wrong file type.
const batchUpload = multer({ dest: RECEIPT_DIR, limits: { fileSize: 15 * 1024 * 1024, files: 100 } });

// Read one stored upload and record it as a PENDING receipt. Throws with the
// reason when it cannot be read; the file is then removed, since an upload is
// worthless without its values.
async function readUpload(file) {
  let extracted;
  try {
    if (!isDocument(file.mimetype)) throw new Error("Not an image or a PDF");
    extracted = await extractFromFile(fs.readFileSync(file.path), file.mimetype);
  } catch (err) {
    try { fs.unlinkSync(file.path); } catch {}
    throw err;
  }
  const receipt = await prisma.receipt.create({
    data: {
      filename: file.originalname,
      storedName: path.basename(file.path),
      mimeType: file.mimetype,
      size: file.size,
      merchant: extracted.merchant,
      date: extracted.date,
      amount: extracted.amount,
      currency: extracted.currency,
      kind: extracted.kind,
      rawText: extracted.summary,
      status: "PENDING",
    },
  });
  return { receipt, extracted };
}

// POST /receipts — upload a document, read it, and look for the transaction it
// belongs to. Nothing is linked or created here; the response is a proposal.
// Recorded as a one-document job so it shows up on the Scan status page.
router.post("/", upload.single("file"), async (req, res) => {
  if (!req.file) return res.status(400).json({ error: "An image or PDF file is required" });

  const job = await jobs.start({ kind: "upload", total: 1, phase: "Reading documents" });
  await jobs.update(job.id, { current: req.file.originalname });
  try {
    const { receipt, extracted } = await readUpload(req.file);
    await jobs.update(job.id, { inc: { processed: 1, created: 1 } });
    await jobs.finish(job.id, { message: `Read ${req.file.originalname}` });
    const matches = await findMatches(extracted);
    res.status(201).json({ receipt, extracted, matches });
  } catch (err) {
    await jobs.addError(job.id, req.file.originalname, err.message);
    await jobs.update(job.id, { inc: { processed: 1 } });
    await jobs.finish(job.id, { status: "failed", message: err.message });
    res.status(400).json({ error: err.message });
  }
});

// POST /receipts/batch — several documents at once. The files are stored and the
// request returns a job id straight away; they are read one by one in the
// background, so the browser can leave the page. Follow it on GET /scan-jobs/:id.
router.post("/batch", batchUpload.array("files", 100), async (req, res) => {
  const files = req.files || [];
  if (!files.length) return res.status(400).json({ error: "Choose at least one image or PDF" });

  const job = await jobs.start({ kind: "upload", total: files.length, phase: "Reading documents" });
  res.status(202).json({ jobId: job.id, total: files.length });

  (async () => {
    for (const [index, file] of files.entries()) {
      if (jobs.isCancelled(job.id)) {
        // Files not read yet are not kept
        files.slice(index).forEach((f) => { try { fs.unlinkSync(f.path); } catch {} });
        break;
      }
      await jobs.update(job.id, { current: file.originalname });
      try {
        await readUpload(file);
        await jobs.update(job.id, { inc: { processed: 1, created: 1 } });
      } catch (err) {
        await jobs.addError(job.id, file.originalname, err.message);
        await jobs.update(job.id, { inc: { processed: 1 } });
      }
    }
    const done = await jobs.get(job.id);
    const summary = `read ${done.created} of ${done.total}${done.failed ? `, ${done.failed} failed` : ""}`;
    await jobs.finish(job.id, {
      status: done.created === 0 && done.failed > 0 && !jobs.isCancelled(job.id) ? "failed" : undefined,
      message: jobs.isCancelled(job.id) ? `Stopped — ${summary}` : summary.charAt(0).toUpperCase() + summary.slice(1),
    });
  })().catch((err) => jobs.finish(job.id, { status: "failed", message: err.message }));
});

// GET /receipts/search-transactions?q= — find a transaction to link by hand when
// the automatic match missed. Searches description and amount across all dates,
// since the user knows which one it is. Declared before "/:id" routes.
router.get("/search-transactions", async (req, res) => {
  const q = String(req.query.q || "").trim();
  if (q.length < 2) return res.json([]);

  const or = [{ description: { contains: q } }];
  // "229" or "229,00" also searches by amount, which a bank description may not contain
  const asNumber = Number(q.replace(",", "."));
  if (Number.isFinite(asNumber) && asNumber > 0) or.push({ amount: asNumber });

  const rows = await prisma.transaction.findMany({
    where: { OR: or },
    include: { account: { select: { id: true, name: true } }, category: true },
    orderBy: { date: "desc" },
    take: 15,
  });
  res.json(rows.map((t) => ({
    id: t.id,
    description: t.description,
    amount: Number(t.amount),
    date: t.date,
    type: t.type,
    account: t.account,
    category: t.category,
  })));
});

// POST /receipts/auto-link — link every pending receipt whose best candidate is
// a strong match, and report the rest so they can still be reviewed by hand.
// Declared before "/:id" routes so the literal path wins.
router.post("/auto-link", async (req, res) => {
  const pending = await prisma.receipt.findMany({ where: { status: "PENDING" } });

  const linked = [];
  const needsReview = [];
  for (const receipt of pending) {
    const matches = await findMatches({
      merchant: receipt.merchant,
      date: receipt.date,
      amount: receipt.amount == null ? null : Number(receipt.amount),
      kind: receipt.kind,
    });
    const best = matches[0];
    // Only an unambiguous winner is linked without asking: a strong match, and
    // no second candidate scoring just as high.
    const unambiguous = best && best.confident && (!matches[1] || matches[1].score < best.score);
    if (!unambiguous) {
      needsReview.push({ id: receipt.id, filename: receipt.filename, merchant: receipt.merchant, candidates: matches.length });
      continue;
    }
    await prisma.receipt.update({
      where: { id: receipt.id },
      data: { transactionId: best.id, status: "MATCHED" },
    });
    linked.push({ id: receipt.id, merchant: receipt.merchant, transaction: best.description });
  }

  res.json({ linked: linked.length, needsReview: needsReview.length, details: { linked, needsReview } });
});

// POST /receipts/:id/link — attach this receipt to an existing transaction
router.post("/:id/link", async (req, res) => {
  const { transactionId } = req.body;
  if (!transactionId) return res.status(400).json({ error: "transactionId required" });

  const transaction = await prisma.transaction.findUnique({ where: { id: transactionId } });
  if (!transaction) return res.status(404).json({ error: "That transaction no longer exists" });

  const receipt = await prisma.receipt.update({
    where: { id: req.params.id },
    data: { transactionId, status: "MATCHED" },
    include: { transaction: true },
  });
  res.json(receipt);
});

// POST /receipts/:id/unlink — detach without deleting the image
router.post("/:id/unlink", async (req, res) => {
  const receipt = await prisma.receipt.update({
    where: { id: req.params.id },
    data: { transactionId: null, status: "PENDING" },
  });
  res.json(receipt);
});

// POST /receipts/:id/create-transaction — no transaction exists for this
// document, so record one from what was read and attach the receipt to it.
router.post("/:id/create-transaction", async (req, res) => {
  const { accountId, categoryId, description, amount, date, type } = req.body;
  if (!accountId) return res.status(400).json({ error: "accountId required" });

  const receipt = await prisma.receipt.findUnique({ where: { id: req.params.id } });
  if (!receipt) return res.status(404).json({ error: "Receipt not found" });

  // The request wins over what was extracted, so a misread value can be
  // corrected in the review step before anything is written.
  const finalAmount = amount !== undefined ? Number(amount) : Number(receipt.amount);
  const finalType = type || (receipt.kind === "PAYSLIP" ? "INCOME" : "EXPENSE");
  const finalDate = date ? new Date(date) : receipt.date || new Date();
  const finalDescription = description || receipt.merchant || "Receipt";

  if (!Number.isFinite(finalAmount) || finalAmount <= 0) {
    return res.status(400).json({ error: "A positive amount is required" });
  }
  if (!["INCOME", "EXPENSE"].includes(finalType)) {
    return res.status(400).json({ error: "type must be INCOME or EXPENSE" });
  }

  const transaction = await prisma.transaction.create({
    data: {
      accountId,
      categoryId: categoryId || null,
      amount: finalAmount,
      description: finalDescription,
      date: finalDate,
      type: finalType,
      notes: receipt.rawText || null,
    },
  });

  await prisma.receipt.update({
    where: { id: receipt.id },
    data: { transactionId: transaction.id, status: "CREATED" },
  });
  await recalculateBalance(accountId);

  res.status(201).json({ transaction });
});

// POST /receipts/:id/rematch — look again, e.g. after importing a statement
router.post("/:id/rematch", async (req, res) => {
  const receipt = await prisma.receipt.findUnique({ where: { id: req.params.id } });
  if (!receipt) return res.status(404).json({ error: "Receipt not found" });

  const matches = await findMatches({
    merchant: receipt.merchant,
    date: receipt.date,
    amount: receipt.amount == null ? null : Number(receipt.amount),
    kind: receipt.kind,
  });
  res.json({ matches });
});

// POST /receipts/:id/dismiss — keep the image but stop offering matches
router.post("/:id/dismiss", async (req, res) => {
  const receipt = await prisma.receipt.update({
    where: { id: req.params.id },
    data: { status: "UNMATCHED" },
  });
  res.json(receipt);
});

router.delete("/:id", async (req, res) => {
  const receipt = await prisma.receipt.findUnique({ where: { id: req.params.id } });
  if (!receipt) return res.status(404).json({ error: "Receipt not found" });
  try { fs.unlinkSync(path.join(RECEIPT_DIR, receipt.storedName)); } catch {}
  if (receipt.source === "email" && receipt.externalId) {
    // The mailbox scan looks back several days, so deleting the row would let the
    // next scan pull the same attachment in again. Keep a hidden tombstone that
    // holds only the de-dup key; the file and extracted values are gone.
    await prisma.receipt.update({
      where: { id: receipt.id },
      data: {
        status: "DISCARDED", transactionId: null,
        merchant: null, amount: null, date: null, rawText: null, emailSubject: null,
      },
    });
  } else {
    await prisma.receipt.delete({ where: { id: receipt.id } });
  }
  res.status(204).end();
});

module.exports = router;
