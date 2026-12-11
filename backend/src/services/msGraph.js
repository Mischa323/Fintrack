// Microsoft Graph integration for pulling invoice attachments from a mailbox.
// Uses the OAuth 2.0 authorization-code flow with a stored refresh token (delegated access).
const { PrismaClient } = require("@prisma/client");

const prisma = new PrismaClient();

const GRAPH = "https://graph.microsoft.com/v1.0";
const SCOPE = "offline_access Mail.Read";

function authBase(tenant) {
  return `https://login.microsoftonline.com/${encodeURIComponent(tenant || "common")}/oauth2/v2.0`;
}

// Load the mail configuration from the Settings singleton. Returns null when mail is not usable.
async function loadMailConfig({ requireEnabled = true } = {}) {
  const s = await prisma.settings.findUnique({ where: { id: "singleton" } });
  if (!s) return null;
  if (requireEnabled && !s.mailEnabled) return null;
  return {
    enabled: !!s.mailEnabled,
    provider: s.mailProvider || "msgraph",
    autoScan: !!s.mailAutoScan,
    intervalMinutes: s.mailScanIntervalMinutes || 60,
    lookbackDays: s.mailLookbackDays || 30,
    folder: s.mailFolder || "inbox",
    tenant: s.msGraphTenant || "common",
    clientId: s.msGraphClientId || null,
    clientSecret: s.msGraphClientSecret || null,
    redirectUri: s.msGraphRedirectUri || null,
    refreshToken: s.msGraphRefreshToken || null,
    lastScanAt: s.mailLastScanAt || null,
  };
}

function isConfigured(cfg) {
  return !!(cfg && cfg.clientId && cfg.clientSecret && cfg.redirectUri);
}
function isConnected(cfg) {
  return !!(cfg && cfg.refreshToken);
}

// The URL the user's browser is sent to in order to grant mailbox access.
function getAuthorizeUrl(cfg, state) {
  const params = new URLSearchParams({
    client_id: cfg.clientId,
    response_type: "code",
    redirect_uri: cfg.redirectUri,
    response_mode: "query",
    scope: SCOPE,
    state,
  });
  return `${authBase(cfg.tenant)}/authorize?${params.toString()}`;
}

async function postToken(cfg, body) {
  const res = await fetch(`${authBase(cfg.tenant)}/token`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(body).toString(),
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(json.error_description || json.error || `Token request failed (${res.status})`);
  }
  return json;
}

// Exchange an authorization code for tokens (called from the OAuth callback).
async function exchangeCode(cfg, code) {
  return postToken(cfg, {
    client_id: cfg.clientId,
    client_secret: cfg.clientSecret,
    scope: SCOPE,
    code,
    redirect_uri: cfg.redirectUri,
    grant_type: "authorization_code",
  });
}

// Get a fresh access token from the stored refresh token. Persists a rotated refresh token.
async function getAccessToken(cfg) {
  if (!cfg.refreshToken) throw new Error("Mailbox is not connected");
  const json = await postToken(cfg, {
    client_id: cfg.clientId,
    client_secret: cfg.clientSecret,
    scope: SCOPE,
    refresh_token: cfg.refreshToken,
    grant_type: "refresh_token",
  });
  if (json.refresh_token && json.refresh_token !== cfg.refreshToken) {
    await prisma.settings.update({ where: { id: "singleton" }, data: { msGraphRefreshToken: json.refresh_token } }).catch(() => {});
    cfg.refreshToken = json.refresh_token;
  }
  return json.access_token;
}

async function graphGet(accessToken, url) {
  const res = await fetch(url.startsWith("http") ? url : `${GRAPH}${url}`, {
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(json.error?.message || `Graph request failed (${res.status})`);
  }
  return json;
}

// List recent messages that have attachments, received on/after `since`.
async function listCandidateMessages(accessToken, { since, folder = "inbox", top = 25 }) {
  const sinceIso = new Date(since).toISOString();
  const params = new URLSearchParams({
    $filter: `hasAttachments eq true and receivedDateTime ge ${sinceIso}`,
    $orderby: "receivedDateTime desc",
    $top: String(top),
    $select: "id,subject,from,receivedDateTime,hasAttachments",
  });
  const json = await graphGet(accessToken, `/me/mailFolders/${encodeURIComponent(folder)}/messages?${params.toString()}`);
  return json.value || [];
}

const INVOICE_MIME = new Set(["application/pdf", "image/png", "image/jpeg", "image/jpg", "image/webp", "image/gif"]);

// Fetch the file attachments of a message that look like invoices/receipts (PDF, or a non-trivial image).
async function listInvoiceAttachments(accessToken, messageId) {
  const json = await graphGet(
    accessToken,
    `/me/messages/${encodeURIComponent(messageId)}/attachments?$select=id,name,contentType,size,isInline,contentBytes`
  );
  const out = [];
  for (const a of json.value || []) {
    if (a["@odata.type"] !== "#microsoft.graph.fileAttachment") continue;
    if (!a.contentBytes) continue;
    const mime = (a.contentType || "").toLowerCase().split(";")[0].trim();
    const isPdf = mime === "application/pdf" || /\.pdf$/i.test(a.name || "");
    const isImage = mime.startsWith("image/") || /\.(png|jpe?g|webp|gif)$/i.test(a.name || "");
    if (!isPdf && !isImage) continue;
    // Skip tiny inline images (logos, signatures) that are not real invoices.
    if (a.isInline && !isPdf && (a.size || 0) < 20 * 1024) continue;
    out.push({
      id: a.id,
      name: a.name || "attachment",
      mimeType: INVOICE_MIME.has(mime) ? mime : (isPdf ? "application/pdf" : "image/png"),
      size: a.size || 0,
      buffer: Buffer.from(a.contentBytes, "base64"),
    });
  }
  return out;
}

module.exports = {
  loadMailConfig,
  isConfigured,
  isConnected,
  getAuthorizeUrl,
  exchangeCode,
  getAccessToken,
  listCandidateMessages,
  listInvoiceAttachments,
};
