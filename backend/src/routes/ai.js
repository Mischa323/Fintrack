const express = require("express");
const {
  checkConnection, suggestForTransactions, applySuggestions, suggestCategoryMerges,
} = require("../services/ai");

const router = express.Router();
const jobs = require("../services/scanJobs");

// GET /ai/status — is the configured Ollama reachable, and which models does it have
router.get("/status", async (req, res) => {
  res.json(await checkConnection());
});

// POST /ai/suggest — propose a category and a cleaned description per transaction.
// Nothing is written; the caller decides what to keep.
router.post("/suggest", async (req, res) => {
  const ids = Array.isArray(req.body.ids) ? req.body.ids.filter(Boolean) : [];
  if (ids.length === 0) return res.status(400).json({ error: "No transactions selected" });
  if (ids.length > 500) {
    return res.status(400).json({ error: "Select at most 500 transactions at a time" });
  }

  // In the background: a large selection takes longer than the proxy waits
  // (nginx answered 504 on 50 transactions), so the request returns a job id at
  // once and the work is followed on GET /scan-jobs/:id; the suggestions are
  // fetched from GET /ai/suggest/:jobId when it is done.
  if (req.body.background) {
    const job = await jobs.start({ kind: "ai", total: ids.length, phase: "Asking the model" });
    res.status(202).json({ jobId: job.id, total: ids.length });
    try {
      const result = await suggestForTransactions(ids, {
        isCancelled: () => jobs.isCancelled(job.id),
        onBatch: async ({ start, size, total, suggested, failed, error }) => {
          await jobs.update(job.id, {
            total,
            current: `Transactions ${Math.min(start + size + 1, total)}–${Math.min(start + 2 * size, total)}`,
            inc: { processed: size, created: suggested },
          });
          // Failed counts transactions; addError already adds one
          if (error) await jobs.addError(job.id, `Transactions ${start + 1}–${start + size}`, error);
          const extra = error ? failed - 1 : failed;
          if (extra > 0) await jobs.update(job.id, { inc: { failed: extra } });
        },
      });
      keepResult(job.id, result);
      const allFailed = result.suggestions.length === 0 && result.failed > 0 && !jobs.isCancelled(job.id);
      await jobs.finish(job.id, {
        status: allFailed ? "failed" : undefined,
        message: allFailed
          ? result.failureReason || "The model gave no usable answers"
          : `${result.suggestions.length} suggestion${result.suggestions.length === 1 ? "" : "s"} for ${result.total} transaction${result.total === 1 ? "" : "s"}${result.failed ? `, ${result.failed} unanswered` : ""}`,
      });
    } catch (err) {
      await jobs.finish(job.id, { status: "failed", message: err.message });
    }
    return;
  }

  try {
    res.json(await suggestForTransactions(ids));
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

// Finished suggestions, kept in memory for a few hours so a minimised review can
// be opened later. A restart loses them; the job then reads "interrupted" or the
// review says to run it again.
const RESULT_TTL_MS = 6 * 3600 * 1000;
const results = new Map();
function keepResult(jobId, result) {
  const now = Date.now();
  for (const [id, r] of results) if (now - r.at > RESULT_TTL_MS) results.delete(id);
  results.set(jobId, { at: now, result });
}

// GET /ai/suggest/:jobId — the suggestions of a finished background run
router.get("/suggest/:jobId", async (req, res) => {
  const kept = results.get(req.params.jobId);
  if (kept) return res.json(kept.result);
  const job = await jobs.get(req.params.jobId);
  if (job?.status === "running") return res.status(409).json({ error: "Still working", job });
  res.status(404).json({ error: "These suggestions are no longer available (the server restarted or they expired). Run them again." });
});

// POST /ai/apply — write back exactly the changes that were confirmed
router.post("/apply", async (req, res) => {
  const changes = Array.isArray(req.body.changes) ? req.body.changes : [];
  if (changes.length === 0) return res.status(400).json({ error: "Nothing to apply" });
  res.json(await applySuggestions(changes));
});

// POST /ai/categories/suggest - which categories look like they belong together.
// Proposes only; merging still goes through POST /categories/merge.
router.post("/categories/suggest", async (req, res) => {
  try {
    res.json(await suggestCategoryMerges());
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

module.exports = router;
