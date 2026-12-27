const crypto = require("crypto");
const express = require("express");
const { PrismaClient } = require("@prisma/client");
const { clearAll } = require("../services/loginGuard");

const router = express.Router();
const prisma = new PrismaClient();

async function getSettings() {
  return prisma.settings.upsert({
    where: { id: "singleton" },
    update: {},
    create: { id: "singleton" },
  });
}

// ── Import wizard preferences ───────────────────────────────────────────────
// { useLast, last, defaults }. `last` is written after every import so the next
// one starts from the same choices; `defaults` are the user's own, used instead
// when useLast is false. The default transfer handling stays transferDetection.
const TRANSFER_MODES = ["off", "auto", "confirm"];

function parseImportPrefs(raw) {
  let p = {};
  try { p = JSON.parse(raw || "{}") || {}; } catch {}
  return {
    useLast: p.useLast !== false,
    last: p.last && typeof p.last === "object" ? p.last : {},
    defaults: p.defaults && typeof p.defaults === "object" ? p.defaults : {},
  };
}

// Keep only known fields with sane values; anything else is dropped.
function cleanPrefSection(input) {
  const out = {};
  if (!input || typeof input !== "object") return out;
  if ("abnAccountId" in input) out.abnAccountId = typeof input.abnAccountId === "string" && input.abnAccountId ? input.abnAccountId : null;
  if ("transferMode" in input) out.transferMode = TRANSFER_MODES.includes(input.transferMode) ? input.transferMode : null;
  if ("maybeMapping" in input) {
    const map = {};
    if (input.maybeMapping && typeof input.maybeMapping === "object") {
      for (const [k, v] of Object.entries(input.maybeMapping).slice(0, 300)) {
        if (typeof k === "string" && k.length <= 200 && typeof v === "string" && v) map[k] = v;
      }
    }
    out.maybeMapping = map;
  }
  return out;
}

// PATCH /config/import-prefs — merge { useLast?, last?, defaults? }. A section
// given as null is reset; a field given as null is cleared.
router.patch("/import-prefs", async (req, res) => {
  const s = await getSettings();
  const prefs = parseImportPrefs(s.importPrefs);
  const { useLast, last, defaults } = req.body || {};
  if (typeof useLast === "boolean") prefs.useLast = useLast;
  for (const [key, value] of [["last", last], ["defaults", defaults]]) {
    if (value === null) prefs[key] = {};
    else if (value !== undefined) {
      prefs[key] = { ...prefs[key], ...cleanPrefSection(value) };
      // A merged-in Maybe mapping adds to what was remembered for other files
      if (value.maybeMapping && prefs[key].maybeMapping) {
        prefs[key].maybeMapping = { ...(parseImportPrefs(s.importPrefs)[key].maybeMapping || {}), ...prefs[key].maybeMapping };
      }
    }
  }
  await prisma.settings.update({ where: { id: "singleton" }, data: { importPrefs: JSON.stringify(prefs) } });
  res.json(prefs);
});


// GET /config
router.get("/", async (req, res) => {
  const s = await getSettings();
  res.json({
    appName: s.appName,
    defaultCurrency: s.defaultCurrency,
    appPort: s.appPort ?? parseInt(process.env.PORT) ?? 3001,
    hasCustomJwtSecret: !!s.jwtSecret,
    transferDetection: s.transferDetection || "confirm",
    importPrefs: parseImportPrefs(s.importPrefs),
    loginBlockEnabled: s.loginBlockEnabled !== false,
    loginMaxAttempts: s.loginMaxAttempts ?? 5,
    loginBlockMinutes: s.loginBlockMinutes ?? 15,
    // Only whether a diagnostics key is live and until when — never the key
    diagnosticsKeyExpiresAt: s.diagnosticsKeyHash && s.diagnosticsKeyExpiresAt && new Date(s.diagnosticsKeyExpiresAt) > new Date()
      ? s.diagnosticsKeyExpiresAt : null,
    aiUrl: s.aiUrl ?? "",
    aiModel: s.aiModel ?? "",
    aiVisionModel: s.aiVisionModel ?? "",
    aiLanguage: s.aiLanguage ?? "",
    aiProvider: s.aiProvider === "openai" ? "openai" : "ollama",
    aiOpenaiUrl: s.aiOpenaiUrl ?? "",
    // Never the key itself
    hasAiApiKey: !!s.aiApiKey,
    oidcEnabled: s.oidcEnabled,
    oidcTenantId: s.oidcTenantId ?? "",
    oidcClientId: s.oidcClientId ?? "",
    hasOidcClientSecret: !!s.oidcClientSecret,
    googleOidcEnabled: s.googleOidcEnabled,
    googleClientId: s.googleClientId ?? "",
    hasGoogleClientSecret: !!s.googleClientSecret,
    // Mailbox → receipts (Microsoft 365). Secrets and the refresh token are
    // never returned — only whether they are set.
    mailEnabled: s.mailEnabled === true,
    mailProvider: s.mailProvider || "msgraph",
    mailAutoScan: s.mailAutoScan !== false,
    mailScanIntervalMinutes: s.mailScanIntervalMinutes ?? 60,
    mailLookbackDays: s.mailLookbackDays ?? 30,
    mailFolder: s.mailFolder || "inbox",
    msGraphTenant: s.msGraphTenant ?? "",
    msGraphClientId: s.msGraphClientId ?? "",
    msGraphRedirectUri: s.msGraphRedirectUri ?? "",
    hasMsGraphClientSecret: !!s.msGraphClientSecret,
    mailConnected: !!s.msGraphRefreshToken,
    mailLastScanAt: s.mailLastScanAt || null,
    mailLastScanStatus: s.mailLastScanStatus || null,
  });
});

// PUT /config
router.put("/", async (req, res) => {
  const {
    appName, defaultCurrency, appPort, jwtSecret, transferDetection, aiUrl, aiModel, aiVisionModel, aiLanguage,
    aiProvider, aiOpenaiUrl, aiApiKey,
    oidcEnabled, oidcTenantId, oidcClientId, oidcClientSecret,
    googleOidcEnabled, googleClientId, googleClientSecret,
    loginBlockEnabled, loginMaxAttempts, loginBlockMinutes,
    mailEnabled, mailAutoScan, mailScanIntervalMinutes, mailLookbackDays, mailFolder,
    msGraphTenant, msGraphClientId, msGraphClientSecret, msGraphRedirectUri,
  } = req.body;
  const data = {};
  if (loginBlockEnabled !== undefined) data.loginBlockEnabled = Boolean(loginBlockEnabled);
  if (loginMaxAttempts !== undefined) data.loginMaxAttempts = Math.min(100, Math.max(1, parseInt(loginMaxAttempts) || 5));
  if (loginBlockMinutes !== undefined) data.loginBlockMinutes = Math.min(1440, Math.max(1, parseInt(loginBlockMinutes) || 15));
  if (appName !== undefined) data.appName = String(appName).trim() || "FinTrack";
  if (defaultCurrency !== undefined) data.defaultCurrency = String(defaultCurrency).trim().toUpperCase() || "EUR";
  if (appPort !== undefined) data.appPort = parseInt(appPort) || null;
  if (jwtSecret !== undefined) data.jwtSecret = jwtSecret || null;
  if (aiUrl !== undefined) data.aiUrl = aiUrl || null;
  if (aiModel !== undefined) data.aiModel = aiModel || null;
  if (aiVisionModel !== undefined) data.aiVisionModel = aiVisionModel || null;
  if (aiLanguage !== undefined) data.aiLanguage = aiLanguage || null;
  if (aiProvider !== undefined && ["ollama", "openai"].includes(aiProvider)) data.aiProvider = aiProvider;
  if (aiOpenaiUrl !== undefined) data.aiOpenaiUrl = aiOpenaiUrl || null;
  // A blank key keeps the stored one; null clears it explicitly.
  if (aiApiKey === null) data.aiApiKey = null;
  else if (aiApiKey !== undefined && aiApiKey !== "") data.aiApiKey = String(aiApiKey).trim();
  if (transferDetection !== undefined && ["off","auto","confirm"].includes(transferDetection)) data.transferDetection = transferDetection;
  if (oidcEnabled !== undefined) data.oidcEnabled = Boolean(oidcEnabled);
  if (oidcTenantId !== undefined) data.oidcTenantId = oidcTenantId || null;
  if (oidcClientId !== undefined) data.oidcClientId = oidcClientId || null;
  if (oidcClientSecret !== undefined) data.oidcClientSecret = oidcClientSecret || null;
  if (googleOidcEnabled !== undefined) data.googleOidcEnabled = Boolean(googleOidcEnabled);
  if (googleClientId !== undefined) data.googleClientId = googleClientId || null;
  if (googleClientSecret !== undefined) data.googleClientSecret = googleClientSecret || null;
  if (mailEnabled !== undefined) data.mailEnabled = Boolean(mailEnabled);
  if (mailAutoScan !== undefined) data.mailAutoScan = Boolean(mailAutoScan);
  if (mailScanIntervalMinutes !== undefined) data.mailScanIntervalMinutes = Math.min(1440, Math.max(5, parseInt(mailScanIntervalMinutes) || 60));
  if (mailLookbackDays !== undefined) data.mailLookbackDays = Math.min(365, Math.max(1, parseInt(mailLookbackDays) || 30));
  if (mailFolder !== undefined) data.mailFolder = String(mailFolder).trim() || "inbox";
  if (msGraphTenant !== undefined) data.msGraphTenant = msGraphTenant || null;
  if (msGraphClientId !== undefined) data.msGraphClientId = msGraphClientId || null;
  if (msGraphRedirectUri !== undefined) data.msGraphRedirectUri = msGraphRedirectUri || null;
  // Only overwrite the stored secret when a non-empty value is sent, so a blank
  // field in the form does not wipe it.
  if (msGraphClientSecret !== undefined && msGraphClientSecret !== "") data.msGraphClientSecret = msGraphClientSecret;

  await prisma.settings.update({ where: { id: "singleton" }, data });
  res.json({ ok: true, note: "Port and JWT secret changes take effect after restart" });
});

// POST /config/login-blocks/clear — lift every IP block/counter (recovery if you
// locked yourself out and are still signed in elsewhere).
router.post("/login-blocks/clear", async (req, res) => {
  const cleared = await clearAll();
  res.json({ cleared });
});

// POST /config/diagnostics-key { hours } — create a temporary read-only key for
// /diagnostics. The plaintext is returned once; only its SHA-256 is stored.
// Creating a new key replaces the previous one.
router.post("/diagnostics-key", async (req, res) => {
  const hours = Math.min(168, Math.max(1, parseInt(req.body?.hours) || 24));
  const key = `ftd_${crypto.randomBytes(24).toString("base64url")}`;
  const expiresAt = new Date(Date.now() + hours * 60 * 60 * 1000);
  await prisma.settings.update({
    where: { id: "singleton" },
    data: { diagnosticsKeyHash: crypto.createHash("sha256").update(key).digest("hex"), diagnosticsKeyExpiresAt: expiresAt },
  });
  res.json({ key, expiresAt });
});

// DELETE /config/diagnostics-key — revoke it immediately
router.delete("/diagnostics-key", async (req, res) => {
  await prisma.settings.update({ where: { id: "singleton" }, data: { diagnosticsKeyHash: null, diagnosticsKeyExpiresAt: null } });
  res.json({ revoked: true });
});

module.exports = router;
