const express = require("express");
const crypto = require("crypto");
const { PrismaClient } = require("@prisma/client");
const {
  loadMailConfig, isConfigured, isConnected, getAuthorizeUrl, exchangeCode,
} = require("../services/msGraph");

const prisma = new PrismaClient();

// Short-lived OAuth state tokens (CSRF protection for the public callback). Single-instance in-memory.
const pendingStates = new Map();
const STATE_TTL_MS = 10 * 60 * 1000;
function newState() {
  const s = crypto.randomBytes(24).toString("hex");
  pendingStates.set(s, Date.now() + STATE_TTL_MS);
  return s;
}
function consumeState(s) {
  const exp = pendingStates.get(s);
  pendingStates.delete(s);
  return exp && exp > Date.now();
}

function frontendUrl() {
  return (process.env.FRONTEND_URL || "http://localhost:5173").replace(/\/+$/, "");
}

// ── Authenticated router (mounted behind auth middleware) ──────────────
const router = express.Router();

// GET /integrations/mail/status
router.get("/mail/status", async (_req, res) => {
  const cfg = await loadMailConfig({ requireEnabled: false });
  res.json({
    provider: "msgraph",
    enabled: cfg?.enabled ?? false,
    configured: isConfigured(cfg),
    connected: isConnected(cfg),
    autoScan: cfg?.autoScan ?? true,
    intervalMinutes: cfg?.intervalMinutes ?? 60,
    lookbackDays: cfg?.lookbackDays ?? 30,
    folder: cfg?.folder ?? "inbox",
    tenant: cfg?.tenant ?? "common",
    redirectUri: cfg?.redirectUri ?? "",
    lastScanAt: cfg?.lastScanAt ?? null,
  });
});

// GET /integrations/mail/connect — returns the Microsoft sign-in URL to redirect the browser to
router.get("/mail/connect", async (_req, res) => {
  const cfg = await loadMailConfig({ requireEnabled: false });
  if (!isConfigured(cfg)) {
    return res.status(400).json({ error: "Set the Client ID, secret and redirect URI first, then save." });
  }
  const state = newState();
  res.json({ authorizeUrl: getAuthorizeUrl(cfg, state) });
});

// POST /integrations/mail/disconnect — forget the stored refresh token
router.post("/mail/disconnect", async (_req, res) => {
  await prisma.settings.update({ where: { id: "singleton" }, data: { msGraphRefreshToken: null } });
  res.json({ ok: true });
});

// ── Public router (OAuth redirect target — no JWT on a top-level browser redirect) ──
const publicRouter = express.Router();

// GET /integrations/mail/callback?code&state
publicRouter.get("/mail/callback", async (req, res) => {
  const { code, state, error, error_description: errorDescription } = req.query;
  const back = (status) => res.redirect(`${frontendUrl()}/settings?tab=mail&mail=${status}`);

  if (error) {
    console.error("Mail OAuth error:", error, errorDescription);
    return back("error");
  }
  if (!code || !state || !consumeState(String(state))) {
    return back("error");
  }
  try {
    const cfg = await loadMailConfig({ requireEnabled: false });
    if (!isConfigured(cfg)) return back("error");
    const tokens = await exchangeCode(cfg, String(code));
    if (!tokens.refresh_token) throw new Error("No refresh token returned (is offline_access granted?)");
    await prisma.settings.update({ where: { id: "singleton" }, data: { msGraphRefreshToken: tokens.refresh_token } });
    return back("connected");
  } catch (e) {
    console.error("Mail OAuth callback failed:", e.message);
    return back("error");
  }
});

module.exports = { router, publicRouter };
