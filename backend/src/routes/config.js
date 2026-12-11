const express = require("express");
const { PrismaClient } = require("@prisma/client");

const router = express.Router();
const prisma = new PrismaClient();

async function getSettings() {
  return prisma.settings.upsert({
    where: { id: "singleton" },
    update: {},
    create: { id: "singleton" },
  });
}

// GET /config
router.get("/", async (req, res) => {
  const s = await getSettings();
  res.json({
    appName: s.appName,
    defaultCurrency: s.defaultCurrency,
    appPort: s.appPort ?? parseInt(process.env.PORT) ?? 3001,
    hasCustomJwtSecret: !!s.jwtSecret,
    oidcEnabled: s.oidcEnabled,
    oidcTenantId: s.oidcTenantId ?? "",
    oidcClientId: s.oidcClientId ?? "",
    hasOidcClientSecret: !!s.oidcClientSecret,
    googleOidcEnabled: s.googleOidcEnabled,
    googleClientId: s.googleClientId ?? "",
    hasGoogleClientSecret: !!s.googleClientSecret,
    aiTaggingEnabled: s.aiTaggingEnabled,
    aiProvider: s.aiProvider ?? "claude",
    aiModel: s.aiModel ?? "",
    hasAnthropicApiKey: !!(s.anthropicApiKey || process.env.ANTHROPIC_API_KEY),
    odysseusBaseUrl: s.odysseusBaseUrl ?? "",
    hasOdysseusApiKey: !!s.odysseusApiKey,
    mailEnabled: s.mailEnabled ?? false,
    mailProvider: s.mailProvider ?? "msgraph",
    mailAutoScan: s.mailAutoScan ?? true,
    mailScanIntervalMinutes: s.mailScanIntervalMinutes ?? 60,
    mailLookbackDays: s.mailLookbackDays ?? 30,
    mailFolder: s.mailFolder ?? "inbox",
    msGraphTenant: s.msGraphTenant ?? "",
    msGraphClientId: s.msGraphClientId ?? "",
    hasMsGraphClientSecret: !!s.msGraphClientSecret,
    msGraphRedirectUri: s.msGraphRedirectUri ?? "",
    mailConnected: !!s.msGraphRefreshToken,
    mailLastScanAt: s.mailLastScanAt ?? null,
    mailLastScanStatus: s.mailLastScanStatus ?? null,
  });
});

// PUT /config
router.put("/", async (req, res) => {
  const {
    appName, defaultCurrency, appPort, jwtSecret,
    oidcEnabled, oidcTenantId, oidcClientId, oidcClientSecret,
    googleOidcEnabled, googleClientId, googleClientSecret,
    aiTaggingEnabled, aiProvider, aiModel, anthropicApiKey, odysseusBaseUrl, odysseusApiKey,
    mailEnabled, mailProvider, mailAutoScan, mailScanIntervalMinutes, mailLookbackDays, mailFolder,
    msGraphTenant, msGraphClientId, msGraphClientSecret, msGraphRedirectUri,
  } = req.body;
  const data = {};
  if (appName !== undefined) data.appName = String(appName).trim() || "FinTrack";
  if (defaultCurrency !== undefined) data.defaultCurrency = String(defaultCurrency).trim().toUpperCase() || "EUR";
  if (appPort !== undefined) data.appPort = parseInt(appPort) || null;
  if (jwtSecret !== undefined) data.jwtSecret = jwtSecret || null;
  if (oidcEnabled !== undefined) data.oidcEnabled = Boolean(oidcEnabled);
  if (oidcTenantId !== undefined) data.oidcTenantId = oidcTenantId || null;
  if (oidcClientId !== undefined) data.oidcClientId = oidcClientId || null;
  if (oidcClientSecret !== undefined) data.oidcClientSecret = oidcClientSecret || null;
  if (googleOidcEnabled !== undefined) data.googleOidcEnabled = Boolean(googleOidcEnabled);
  if (googleClientId !== undefined) data.googleClientId = googleClientId || null;
  if (googleClientSecret !== undefined) data.googleClientSecret = googleClientSecret || null;
  if (aiTaggingEnabled !== undefined) data.aiTaggingEnabled = Boolean(aiTaggingEnabled);
  if (aiProvider !== undefined) data.aiProvider = ["claude", "odysseus"].includes(aiProvider) ? aiProvider : "claude";
  if (aiModel !== undefined) data.aiModel = aiModel || null;
  if (anthropicApiKey !== undefined) data.anthropicApiKey = anthropicApiKey || null;
  if (odysseusBaseUrl !== undefined) data.odysseusBaseUrl = odysseusBaseUrl || null;
  if (odysseusApiKey !== undefined) data.odysseusApiKey = odysseusApiKey || null;
  if (mailEnabled !== undefined) data.mailEnabled = Boolean(mailEnabled);
  if (mailProvider !== undefined) data.mailProvider = "msgraph"; // only provider supported today
  if (mailAutoScan !== undefined) data.mailAutoScan = Boolean(mailAutoScan);
  if (mailScanIntervalMinutes !== undefined) data.mailScanIntervalMinutes = Math.min(1440, Math.max(5, parseInt(mailScanIntervalMinutes) || 60));
  if (mailLookbackDays !== undefined) data.mailLookbackDays = Math.min(365, Math.max(1, parseInt(mailLookbackDays) || 30));
  if (mailFolder !== undefined) data.mailFolder = String(mailFolder).trim() || "inbox";
  if (msGraphTenant !== undefined) data.msGraphTenant = msGraphTenant || null;
  if (msGraphClientId !== undefined) data.msGraphClientId = msGraphClientId || null;
  if (msGraphClientSecret !== undefined) data.msGraphClientSecret = msGraphClientSecret || null;
  if (msGraphRedirectUri !== undefined) data.msGraphRedirectUri = msGraphRedirectUri ? String(msGraphRedirectUri).trim() : null;

  // Upsert so the first save works even if the singleton row does not exist yet.
  await prisma.settings.upsert({ where: { id: "singleton" }, update: data, create: { id: "singleton", ...data } });
  res.json({ ok: true, note: "Port and JWT secret changes take effect after restart" });
});

module.exports = router;
