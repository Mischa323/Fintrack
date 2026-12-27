// Microsoft Graph integration for pulling invoice/receipt attachments from a mailbox.
// Delegated OAuth 2.0 authorization-code flow with a stored refresh token (Mail.Read).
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
  if (!res.ok) throw new Error(json.error_description || json.error || `Token request failed (${res.status})`);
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
    const err = new Error(json.error?.message || `Graph request failed (${res.status})`);
    err.code = json.error?.code;
    if (err.code && !err.message.includes(err.code)) err.message += ` (${err.code})`;
    throw err;
  }
  return json;
}

// List recent messages that have attachments, received on/after `since`.
// Follows Graph's paging so a busy inbox is not cut off at the first page;
// `max` keeps a very long look-back bounded.
//
// Graph only sorts a filtered list when the $orderby property comes FIRST in
// $filter; otherwise it refuses with "The restriction or sort order is too
// complex for this operation" (InefficientFilter). So receivedDateTime leads.
// The order is not needed (every message is read), so should a mailbox still
// refuse, the listing is retried without $orderby.
async function listCandidateMessages(accessToken, { since, folder = "inbox", top = 50, max = 1000 }) {
  const sinceIso = new Date(since).toISOString();
  const query = (sorted) => {
    const params = new URLSearchParams({
      $filter: `receivedDateTime ge ${sinceIso} and hasAttachments eq true`,
      $top: String(top),
      $select: "id,subject,from,receivedDateTime,hasAttachments",
    });
    if (sorted) params.set("$orderby", "receivedDateTime desc");
    return `/me/mailFolders/${encodeURIComponent(folder)}/messages?${params.toString()}`;
  };

  let url = query(true);
  const out = [];
  while (url && out.length < max) {
    let json;
    try {
      json = await graphGet(accessToken, url);
    } catch (err) {
      if (out.length === 0 && url.includes("orderby") && /too complex|InefficientFilter/i.test(err.message)) {
        url = query(false);
        continue;
      }
      throw err;
    }
    out.push(...(json.value || []));
    url = json["@odata.nextLink"] || null;
  }
  return out.slice(0, max);
}

// Decide whether an attachment looks like an invoice/receipt: a PDF, or an image
// that is not a tiny inline logo or signature. Returns its normalised mime type,
// or null to skip it.
function documentMime(a) {
  if (a["@odata.type"] && a["@odata.type"] !== "#microsoft.graph.fileAttachment") return null;
  const mime = (a.contentType || "").toLowerCase().split(";")[0].trim();
  const isPdf = mime === "application/pdf" || /\.pdf$/i.test(a.name || "");
  const isImage = mime.startsWith("image/") || /\.(png|jpe?g|webp|gif)$/i.test(a.name || "");
  if (!isPdf && !isImage) return null;
  if (a.isInline && !isPdf && (a.size || 0) < 20 * 1024) return null;
  return isPdf ? "application/pdf" : (mime.startsWith("image/") ? mime : "image/png");
}

// A message's document attachments — names and sizes only, no content, so the
// whole scan can be counted up front before anything is downloaded.
async function listInvoiceAttachments(accessToken, messageId) {
  const json = await graphGet(
    accessToken,
    `/me/messages/${encodeURIComponent(messageId)}/attachments?$select=id,name,contentType,size,isInline`
  );
  const out = [];
  for (const a of json.value || []) {
    const mimeType = documentMime(a);
    if (!mimeType) continue;
    out.push({ id: a.id, name: a.name || "attachment", mimeType, size: a.size || 0 });
  }
  return out;
}

// Download one attachment's bytes.
async function getAttachmentContent(accessToken, messageId, attachmentId) {
  const a = await graphGet(
    accessToken,
    `/me/messages/${encodeURIComponent(messageId)}/attachments/${encodeURIComponent(attachmentId)}`
  );
  if (!a.contentBytes) throw new Error("The attachment has no downloadable content");
  return Buffer.from(a.contentBytes, "base64");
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
  getAttachmentContent,
};
