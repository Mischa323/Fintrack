const express = require("express");
const crypto = require("crypto");
const { PrismaClient } = require("@prisma/client");
const msGraph = require("../services/msGraph");
const { startMailScan } = require("../services/mailScan");

const prisma = new PrismaClient();

// Two routers: the OAuth callback must be reachable without a JWT (the browser
// arrives straight from Microsoft), the rest is authed like everything else.
const publicRouter = express.Router();
const authedRouter = express.Router();

// Short-lived CSRF state for the OAuth round-trip. In-memory is fine: a single
// backend instance, and a login flow that completes in seconds.
const pendingStates = new Map(); // state -> expiry ms
const STATE_TTL_MS = 10 * 60 * 1000;

function freshState() {
  for (const [s, exp] of pendingStates) if (exp < Date.now()) pendingStates.delete(s);
  const state = crypto.randomBytes(16).toString("hex");
  pendingStates.set(state, Date.now() + STATE_TTL_MS);
  return state;
}
function consumeState(state) {
  const exp = pendingStates.get(state);
  if (!exp) return false;
  pendingStates.delete(state);
  return exp >= Date.now();
}

function frontendBase() {
  return (process.env.FRONTEND_URL || "").replace(/\/+$/, "");
}

// ---- status ---------------------------------------------------------------
authedRouter.get("/mail/status", async (req, res) => {
  const cfg = await msGraph.loadMailConfig({ requireEnabled: false });
  res.json({
    enabled: !!(cfg && cfg.enabled),
    configured: msGraph.isConfigured(cfg),
    connected: msGraph.isConnected(cfg),
    autoScan: !!(cfg && cfg.autoScan),
    intervalMinutes: cfg?.intervalMinutes || 60,
    lookbackDays: cfg?.lookbackDays || 30,
    folder: cfg?.folder || "inbox",
    lastScanAt: cfg?.lastScanAt || null,
  });
});

// ---- begin OAuth ----------------------------------------------------------
authedRouter.get("/mail/connect", async (req, res) => {
  const cfg = await msGraph.loadMailConfig({ requireEnabled: false });
  if (!msGraph.isConfigured(cfg)) {
    return res.status(400).json({ error: "Set the Microsoft 365 client ID, secret and redirect URI first" });
  }
  const url = msGraph.getAuthorizeUrl(cfg, freshState());
  res.json({ url });
});

// ---- OAuth callback (PUBLIC) ----------------------------------------------
publicRouter.get("/mail/callback", async (req, res) => {
  const base = frontendBase();
  const back = (status) => res.redirect(`${base}/settings?tab=mail&mail=${status}`);

  const { code, state, error, error_description } = req.query;
  if (error) return back(`error&msg=${encodeURIComponent(error_description || error)}`);
  if (!code || !state || !consumeState(String(state))) {
    return back(`error&msg=${encodeURIComponent("The sign-in link expired — try again")}`);
  }

  const cfg = await msGraph.loadMailConfig({ requireEnabled: false });
  if (!msGraph.isConfigured(cfg)) return back(`error&msg=${encodeURIComponent("Microsoft 365 is not configured")}`);

  try {
    const tokens = await msGraph.exchangeCode(cfg, String(code));
    if (!tokens.refresh_token) throw new Error("Microsoft did not return a refresh token");
    await prisma.settings.update({
      where: { id: "singleton" },
      data: { msGraphRefreshToken: tokens.refresh_token, mailEnabled: true },
    });
    return back("connected");
  } catch (err) {
    return back(`error&msg=${encodeURIComponent(err.message)}`);
  }
});

// ---- disconnect -----------------------------------------------------------
authedRouter.post("/mail/disconnect", async (req, res) => {
  await prisma.settings.update({
    where: { id: "singleton" },
    data: { msGraphRefreshToken: null },
  });
  res.json({ ok: true });
});

// ---- scan now -------------------------------------------------------------
// Starts the scan in the background and returns its job id at once; progress
// and errors are followed on GET /scan-jobs/:id (the Scan status page).
authedRouter.post("/mail/scan", async (req, res) => {
  try {
    const result = await startMailScan({ trigger: "manual" });
    if (result.busy) return res.status(409).json({ error: result.reason, jobId: result.jobId });
    if (!result.ok) return res.status(400).json({ error: result.reason });
    res.status(202).json({ jobId: result.jobId });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

module.exports = { publicRouter, authedRouter };
