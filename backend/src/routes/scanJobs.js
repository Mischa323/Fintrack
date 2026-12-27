// Scan status: progress, counts and errors of mailbox scans and receipt uploads.
const express = require("express");
const jobs = require("../services/scanJobs");

const router = express.Router();

// GET /scan-jobs — newest first (running ones included)
router.get("/", async (req, res) => {
  const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 30, 1), 100);
  res.json(await jobs.list({ limit }));
});

// DELETE /scan-jobs — clear the history of finished jobs; running ones stay
router.delete("/", async (req, res) => {
  res.json({ deleted: await jobs.clearFinished() });
});

router.get("/:id", async (req, res) => {
  const job = await jobs.get(req.params.id);
  if (!job) return res.status(404).json({ error: "Scan not found" });
  res.json(job);
});

// POST /scan-jobs/:id/cancel — stop after the document being read now
router.post("/:id/cancel", async (req, res) => {
  const job = await jobs.get(req.params.id);
  if (!job) return res.status(404).json({ error: "Scan not found" });
  if (job.status !== "running") return res.status(400).json({ error: "This scan has already finished" });
  jobs.requestCancel(job.id);
  res.json(await jobs.get(job.id));
});

module.exports = router;
