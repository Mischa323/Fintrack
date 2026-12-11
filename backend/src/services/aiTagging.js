const fs = require("fs");
const path = require("path");
const Anthropic = require("@anthropic-ai/sdk");
const { PrismaClient } = require("@prisma/client");

const prisma = new PrismaClient();

const UPLOAD_DIR = path.join(__dirname, "../../uploads/attachments");

// Image mime types Claude's vision accepts. Anything else (incl. PDF) is handled separately.
const CLAUDE_IMAGE_TYPES = new Set(["image/png", "image/jpeg", "image/jpg", "image/gif", "image/webp"]);

const TAG_PROMPT =
  "You are a finance assistant tagging a receipt or invoice so the user can search for it later. " +
  "Read the document and produce 3 to 8 short, lowercase search tags: the merchant or store name, " +
  "the spending category (e.g. groceries, fuel, software, restaurant), and a few notable line items or keywords. " +
  'Respond with ONLY a JSON array of strings and nothing else, e.g. ["albert heijn","groceries","coffee"].';

const INVOICE_PROMPT =
  "You are a finance assistant reading an invoice or receipt. Extract these fields and respond with ONLY a " +
  "single JSON object, no prose:\n" +
  '{"vendor": string, "amount": number, "currency": string (ISO code like EUR/USD), ' +
  '"date": string (YYYY-MM-DD, the invoice/receipt date), "invoiceNumber": string}.\n' +
  "amount must be the grand total incl. tax as a plain number (no currency symbol, use a dot for decimals). " +
  "Use null for any field you cannot determine. Do not guess.";

// Load and normalize AI config from the Settings singleton (env var is a fallback for the Anthropic key).
// By default requires AI tagging to be enabled; pass { requireEnabled: false } for features (invoice
// extraction) that only need a configured provider, independent of the tagging toggle.
async function loadAiConfig(opts = {}) {
  const { requireEnabled = true } = opts;
  const s = await prisma.settings.findUnique({ where: { id: "singleton" } });
  if (!s) return null;
  if (requireEnabled && !s.aiTaggingEnabled) return null;
  return {
    enabled: !!s.aiTaggingEnabled,
    provider: s.aiProvider || "claude",
    model: s.aiModel || null,
    anthropicApiKey: s.anthropicApiKey || process.env.ANTHROPIC_API_KEY || null,
    odysseusBaseUrl: (s.odysseusBaseUrl || "http://localhost:7000").replace(/\/+$/, ""),
    odysseusApiKey: s.odysseusApiKey || null,
  };
}

// True when the config has the credentials its provider needs to make a real call.
function isProviderReady(cfg) {
  if (!cfg) return false;
  return cfg.provider === "odysseus" ? !!cfg.odysseusApiKey : !!cfg.anthropicApiKey;
}

// ── Raw model calls (return plain text) ──────────────────────────────

function documentBlock(buffer, mimeType) {
  const data = buffer.toString("base64");
  if (CLAUDE_IMAGE_TYPES.has(mimeType)) {
    return { type: "image", source: { type: "base64", media_type: mimeType === "image/jpg" ? "image/jpeg" : mimeType, data } };
  }
  if (mimeType === "application/pdf") {
    return { type: "document", source: { type: "base64", media_type: "application/pdf", data } };
  }
  return null; // unsupported type for vision
}

async function runClaude(buffer, mimeType, cfg, prompt, maxTokens) {
  if (!cfg.anthropicApiKey) throw new Error("Anthropic API key is not configured");
  const block = documentBlock(buffer, mimeType);
  if (!block) return "";
  const client = new Anthropic({ apiKey: cfg.anthropicApiKey });
  const response = await client.messages.create({
    model: cfg.model || "claude-haiku-4-5",
    max_tokens: maxTokens,
    messages: [{ role: "user", content: [block, { type: "text", text: prompt }] }],
  });
  return (response.content || []).filter((b) => b.type === "text").map((b) => b.text).join("\n");
}

async function runOdysseus(buffer, mimeType, filename, cfg, prompt) {
  if (!cfg.odysseusApiKey) throw new Error("Odysseus API token is not configured");
  const auth = { Authorization: `Bearer ${cfg.odysseusApiKey}` };

  // 1. Upload the file → get an attachment id
  const form = new FormData();
  form.append("files", new Blob([buffer], { type: mimeType }), filename);
  const upRes = await fetch(`${cfg.odysseusBaseUrl}/api/upload`, { method: "POST", headers: auth, body: form });
  if (!upRes.ok) throw new Error(`Odysseus upload failed (${upRes.status})`);
  const upJson = await upRes.json();
  const fileId = upJson?.files?.[0]?.id;
  if (!fileId) throw new Error("Odysseus upload returned no file id");

  // 2. Create a chat session
  const sessForm = new FormData();
  sessForm.append("name", "FinTrack");
  if (cfg.model) sessForm.append("model", cfg.model);
  const sessRes = await fetch(`${cfg.odysseusBaseUrl}/api/session`, { method: "POST", headers: auth, body: sessForm });
  if (!sessRes.ok) throw new Error(`Odysseus session failed (${sessRes.status})`);
  const sessJson = await sessRes.json();
  const sessionId = sessJson?.id;
  if (!sessionId) throw new Error("Odysseus session returned no id");

  // 3. Ask with the file attached
  const chatRes = await fetch(`${cfg.odysseusBaseUrl}/api/chat`, {
    method: "POST",
    headers: { ...auth, "Content-Type": "application/json" },
    body: JSON.stringify({ message: prompt, session: sessionId, attachments: [fileId] }),
  });
  if (!chatRes.ok) throw new Error(`Odysseus chat failed (${chatRes.status})`);
  const chatJson = await chatRes.json();
  return chatJson?.response || "";
}

// Dispatch a document + prompt to the configured provider and return the raw text response.
async function askDocument({ buffer, mimeType, filename }, cfg, prompt, maxTokens = 400) {
  if (cfg.provider === "odysseus") return runOdysseus(buffer, mimeType, filename, cfg, prompt);
  return runClaude(buffer, mimeType, cfg, prompt, maxTokens);
}

// ── Tagging ──────────────────────────────────────────────────────────

// Turn arbitrary model output into a clean, deduped tag list.
function parseTags(text) {
  if (!text) return [];
  let raw = [];
  const match = text.match(/\[[\s\S]*\]/);
  if (match) {
    try { raw = JSON.parse(match[0]); } catch { /* fall through */ }
  }
  if (!Array.isArray(raw) || raw.length === 0) {
    raw = text.split(/[\n,]+/);
  }
  const seen = new Set();
  const tags = [];
  for (const item of raw) {
    const t = String(item).trim().replace(/^["'\-•*\d.\s]+/, "").replace(/["']+$/, "").toLowerCase().trim();
    if (t && t.length <= 40 && !seen.has(t)) {
      seen.add(t);
      tags.push(t);
    }
    if (tags.length >= 10) break;
  }
  return tags;
}

// Generate tags for a single file buffer. Returns string[] (possibly empty).
async function generateTags({ buffer, mimeType, filename }, config) {
  const cfg = config || (await loadAiConfig());
  if (!cfg) return [];
  const text = await askDocument({ buffer, mimeType, filename }, cfg, TAG_PROMPT, 300);
  return parseTags(text);
}

// Best-effort tagging for a stored attachment row; writes tags back to the DB. Returns the tags written.
async function tagStoredAttachment(attachment, config) {
  const filePath = path.join(UPLOAD_DIR, attachment.storagePath);
  if (!fs.existsSync(filePath)) return [];
  const buffer = fs.readFileSync(filePath);
  const tags = await generateTags({ buffer, mimeType: attachment.mimeType, filename: attachment.filename }, config);
  await prisma.attachment.update({ where: { id: attachment.id }, data: { tags: JSON.stringify(tags) } });
  return tags;
}

// ── Invoice field extraction ─────────────────────────────────────────

// Turn model output into { vendor, amount, currency, invoiceDate, invoiceNumber, raw }.
function parseInvoice(text) {
  const empty = { vendor: null, amount: null, currency: null, invoiceDate: null, invoiceNumber: null, raw: text || "" };
  if (!text) return empty;
  const match = text.match(/\{[\s\S]*\}/);
  if (!match) return empty;
  let obj;
  try { obj = JSON.parse(match[0]); } catch { return empty; }

  const str = (v) => {
    if (v === null || v === undefined) return null;
    const s = String(v).trim();
    return s && s.toLowerCase() !== "null" ? s : null;
  };

  let amount = null;
  if (obj.amount !== null && obj.amount !== undefined && obj.amount !== "") {
    // Accept "1.234,56", "1,234.56", "€ 12.00", 12 …
    let a = String(obj.amount).replace(/[^\d.,-]/g, "");
    if (a.includes(",") && a.includes(".")) {
      a = a.lastIndexOf(",") > a.lastIndexOf(".") ? a.replace(/\./g, "").replace(",", ".") : a.replace(/,/g, "");
    } else if (a.includes(",")) {
      a = a.replace(",", ".");
    }
    const n = parseFloat(a);
    if (Number.isFinite(n)) amount = n;
  }

  let currency = str(obj.currency);
  if (currency) currency = currency.toUpperCase().slice(0, 8);

  let invoiceDate = null;
  const d = str(obj.date) || str(obj.invoiceDate);
  if (d) {
    const parsed = new Date(d);
    if (!isNaN(parsed.getTime())) invoiceDate = parsed;
  }

  return {
    vendor: str(obj.vendor) ? str(obj.vendor).slice(0, 120) : null,
    amount,
    currency,
    invoiceDate,
    invoiceNumber: str(obj.invoiceNumber) ? str(obj.invoiceNumber).slice(0, 80) : null,
    raw: match[0],
  };
}

// Extract invoice fields from a file buffer using the configured provider.
async function extractInvoice({ buffer, mimeType, filename }, config) {
  const cfg = config || (await loadAiConfig({ requireEnabled: false }));
  if (!isProviderReady(cfg)) return parseInvoice("");
  const text = await askDocument({ buffer, mimeType, filename }, cfg, INVOICE_PROMPT, 500);
  return parseInvoice(text);
}

module.exports = {
  loadAiConfig,
  isProviderReady,
  generateTags,
  tagStoredAttachment,
  parseTags,
  extractInvoice,
  parseInvoice,
};
