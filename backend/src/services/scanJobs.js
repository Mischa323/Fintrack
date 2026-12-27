// Tracks long-running document scans (a mailbox scan, a batch of uploaded
// receipts) so the Scan status page can show how far one is, how many are left
// and what went wrong. Each job is a ScanJob row, updated as it goes, so the
// history survives a restart; cancellation is an in-memory flag the worker
// checks between documents.
const { PrismaClient } = require("@prisma/client");

const prisma = new PrismaClient();

const MAX_ERRORS = 200; // per job — a broken mailbox should not grow one row forever
const KEEP_JOBS = 100; // history kept; older finished jobs are pruned
const cancelRequested = new Set();

function serialise(job) {
  if (!job) return job;
  let errors = [];
  try { errors = JSON.parse(job.errors || "[]"); } catch {}
  const remaining = Math.max(0, job.total - job.processed);
  const end = job.finishedAt ? new Date(job.finishedAt) : new Date();
  const elapsedMs = end - new Date(job.startedAt);
  // Estimate from the average time per finished document; only once a couple
  // are done, since the first one includes the model loading.
  const etaMs = job.status === "running" && job.processed >= 2 && remaining > 0
    ? Math.round((elapsedMs / job.processed) * remaining)
    : null;
  return { ...job, errors, remaining, elapsedMs, etaMs, cancelRequested: cancelRequested.has(job.id) };
}

async function start({ kind, trigger = "manual", total = 0, phase = null }) {
  const job = await prisma.scanJob.create({ data: { kind, trigger, total, phase } });
  prune().catch(() => {});
  return job;
}

// Partial update; numeric fields in `inc` are added to the stored value.
async function update(id, { inc, ...data } = {}) {
  const increments = {};
  for (const [k, v] of Object.entries(inc || {})) increments[k] = { increment: v };
  return prisma.scanJob.update({ where: { id }, data: { ...data, ...increments } }).catch(() => null);
}

async function addError(id, item, message) {
  const job = await prisma.scanJob.findUnique({ where: { id } });
  if (!job) return;
  let errors = [];
  try { errors = JSON.parse(job.errors || "[]"); } catch {}
  if (errors.length < MAX_ERRORS) errors.push({ item: item || null, message: String(message), at: new Date().toISOString() });
  await prisma.scanJob.update({
    where: { id },
    data: { errors: JSON.stringify(errors), failed: { increment: 1 } },
  }).catch(() => {});
}

async function finish(id, { status, message } = {}) {
  const wasCancelled = cancelRequested.delete(id);
  return prisma.scanJob.update({
    where: { id },
    data: {
      status: status || (wasCancelled ? "cancelled" : "done"),
      message: message ?? null,
      current: null,
      phase: null,
      finishedAt: new Date(),
    },
  }).catch(() => null);
}

function requestCancel(id) { cancelRequested.add(id); }
function isCancelled(id) { return cancelRequested.has(id); }

async function get(id) {
  return serialise(await prisma.scanJob.findUnique({ where: { id } }));
}

async function list({ limit = 30 } = {}) {
  const jobs = await prisma.scanJob.findMany({ orderBy: { startedAt: "desc" }, take: limit });
  return jobs.map(serialise);
}

async function running(kind) {
  const job = await prisma.scanJob.findFirst({ where: { kind, status: "running" }, orderBy: { startedAt: "desc" } });
  return serialise(job);
}

// A job still "running" at startup was cut off by a restart or redeploy.
async function markInterrupted() {
  await prisma.scanJob.updateMany({
    where: { status: "running" },
    data: { status: "interrupted", finishedAt: new Date(), current: null, phase: null, message: "The server restarted before this scan finished" },
  }).catch(() => {});
}

async function clearFinished() {
  const { count } = await prisma.scanJob.deleteMany({ where: { status: { not: "running" } } });
  return count;
}

async function prune() {
  const old = await prisma.scanJob.findMany({
    where: { status: { not: "running" } },
    orderBy: { startedAt: "desc" },
    skip: KEEP_JOBS,
    select: { id: true },
  });
  if (old.length) await prisma.scanJob.deleteMany({ where: { id: { in: old.map((j) => j.id) } } });
}

module.exports = { start, update, addError, finish, requestCancel, isCancelled, get, list, running, markInterrupted, clearFinished, serialise };
