import { useState, useEffect, useCallback } from "react";
import { useSearchParams } from "react-router-dom";
import {
  invoices as invoicesApi,
  integrations as integrationsApi,
  accounts as accountsApi,
  categories as catsApi,
} from "../api/client";
import GlassCard from "../components/GlassCard";
import Dialog from "../components/Dialog";
import { format } from "date-fns";

const fmtMoney = (n, cur = "EUR") => {
  if (n == null) return "—";
  try { return new Intl.NumberFormat("nl-NL", { style: "currency", currency: cur || "EUR" }).format(n); }
  catch { return `${n} ${cur || ""}`.trim(); }
};
const fmtDate = (d) => (d ? new Date(d).toLocaleDateString("nl-NL", { day: "numeric", month: "short", year: "numeric" }) : "—");

// Resolves a displayable object URL for a stored invoice file.
function useInvoiceUrl(id) {
  const [url, setUrl] = useState(null);
  useEffect(() => {
    let active = true, objectUrl = null;
    invoicesApi.blob(id).then((blob) => {
      if (!active) return;
      objectUrl = URL.createObjectURL(blob);
      setUrl(objectUrl);
    }).catch(() => {});
    return () => { active = false; if (objectUrl) URL.revokeObjectURL(objectUrl); };
  }, [id]);
  return url;
}

export default function Invoices() {
  const [list, setList] = useState([]);
  const [accounts, setAccounts] = useState([]);
  const [categories, setCategories] = useState([]);
  const [status, setStatus] = useState("pending");
  const [loading, setLoading] = useState(true);
  const [scanning, setScanning] = useState(false);
  const [msg, setMsg] = useState(null);
  const [mailStatus, setMailStatus] = useState(null);
  const [viewer, setViewer] = useState(null);
  const [expenseFor, setExpenseFor] = useState(null);
  const [searchParams] = useSearchParams();

  const load = useCallback(() => {
    setLoading(true);
    invoicesApi.list(status).then((d) => { setList(d); setLoading(false); });
  }, [status]);

  useEffect(() => { load(); }, [load]);
  useEffect(() => {
    accountsApi.list().then(setAccounts).catch(() => {});
    catsApi.list().then(setCategories).catch(() => {});
    integrationsApi.mailStatus().then(setMailStatus).catch(() => {});
  }, []);

  // If redirected back from a scan started elsewhere, allow ?scan=1 to trigger one.
  useEffect(() => { if (searchParams.get("scan") === "1") runScan(); /* eslint-disable-next-line */ }, []);

  const allCategories = categories.flatMap((c) => [c, ...(c.children || [])]);

  async function runScan() {
    setScanning(true); setMsg(null);
    try {
      const s = await invoicesApi.scan();
      if (s.skipped) setMsg({ type: "info", text: s.reason || "A scan is already running" });
      else setMsg({ type: "success", text: `Scan done — ${s.created} new invoice(s), ${s.autoLinked} auto-linked, ${s.pending} to review.` + (s.errors?.length ? ` ${s.errors.length} warning(s).` : "") });
      load();
    } catch (e) {
      setMsg({ type: "error", text: e.response?.data?.error || "Scan failed — check Settings → Mail." });
    } finally { setScanning(false); }
  }

  const pendingCount = list.filter((i) => i.status === "pending").length;
  const notConnected = mailStatus && !mailStatus.connected;

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 20 }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 12 }}>
        <div>
          <h1 style={{ fontSize: 26, fontWeight: 700, margin: 0 }}>Invoices</h1>
          <p style={{ color: "rgba(255,255,255,0.45)", margin: "4px 0 0", fontSize: 14 }}>
            Invoices pulled from your email, waiting to be matched to a payment.
          </p>
        </div>
        <div style={{ display: "flex", gap: 10, alignItems: "center" }}>
          <div style={{ display: "flex", gap: 2, background: "rgba(255,255,255,0.04)", borderRadius: 10, padding: 3 }}>
            {[{ id: "pending", label: "To review" }, { id: "all", label: "All" }].map((t) => (
              <button key={t.id} onClick={() => setStatus(t.id)}
                style={{ padding: "6px 14px", borderRadius: 8, fontSize: 13, fontWeight: status === t.id ? 600 : 400, cursor: "pointer", border: "none",
                  background: status === t.id ? "rgba(99,102,241,0.2)" : "transparent", color: status === t.id ? "#c7d2fe" : "rgba(255,255,255,0.5)" }}>
                {t.label}
              </button>
            ))}
          </div>
          <button className="glass-btn glass-btn-primary" style={{ padding: "10px 20px" }} onClick={runScan} disabled={scanning || notConnected}>
            {scanning ? "Scanning…" : "↻ Scan mailbox"}
          </button>
        </div>
      </div>

      {msg && (
        <div style={{ padding: "10px 14px", borderRadius: 10, fontSize: 13,
          background: msg.type === "error" ? "rgba(239,68,68,0.12)" : msg.type === "success" ? "rgba(34,197,94,0.12)" : "rgba(99,102,241,0.12)",
          border: `1px solid ${msg.type === "error" ? "rgba(239,68,68,0.3)" : msg.type === "success" ? "rgba(34,197,94,0.3)" : "rgba(99,102,241,0.3)"}`,
          color: msg.type === "error" ? "#fca5a5" : msg.type === "success" ? "#86efac" : "#c7d2fe" }}>
          {msg.text}
        </div>
      )}

      {notConnected && (
        <GlassCard style={{ padding: "16px 18px" }}>
          <div style={{ fontSize: 14, color: "rgba(255,255,255,0.75)", fontWeight: 600, marginBottom: 4 }}>📬 Connect your mailbox first</div>
          <p style={{ fontSize: 13, color: "rgba(255,255,255,0.5)", margin: 0, lineHeight: 1.6 }}>
            Go to <strong>Settings → Mail</strong> to connect your Microsoft 365 mailbox. Once connected, FinTrack scans for invoice
            attachments, reads them with your AI model, and lists them here for matching.
          </p>
        </GlassCard>
      )}

      {loading ? (
        <div style={{ padding: "48px 0", textAlign: "center", color: "rgba(255,255,255,0.35)", fontSize: 14 }}>Loading…</div>
      ) : list.length === 0 ? (
        <GlassCard style={{ padding: "48px 24px", textAlign: "center" }}>
          <div style={{ fontSize: 32, marginBottom: 10 }}>📭</div>
          <div style={{ fontSize: 15, color: "rgba(255,255,255,0.7)", fontWeight: 600 }}>
            {status === "pending" ? "Nothing to review" : "No invoices yet"}
          </div>
          <p style={{ fontSize: 13, color: "rgba(255,255,255,0.4)", margin: "6px 0 0" }}>
            {notConnected ? "Connect your mailbox to start." : "Run a scan to pull invoices from your email."}
          </p>
        </GlassCard>
      ) : (
        <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
          {status === "pending" && (
            <div style={{ fontSize: 12, color: "rgba(255,255,255,0.4)" }}>{pendingCount} to review</div>
          )}
          {list.map((inv) => (
            <InvoiceCard
              key={inv.id}
              invoice={inv}
              onView={() => setViewer(inv)}
              onLink={async (txnId) => { await invoicesApi.link(inv.id, txnId); load(); }}
              onExpense={() => setExpenseFor(inv)}
              onDismiss={async () => { if (confirm("Dismiss this invoice? It won't be recorded as an expense.")) { await invoicesApi.dismiss(inv.id); load(); } }}
            />
          ))}
        </div>
      )}

      {viewer && <InvoiceViewer invoice={viewer} onClose={() => setViewer(null)} />}
      {expenseFor && (
        <ExpenseFromInvoice
          invoice={expenseFor}
          accounts={accounts}
          categories={allCategories}
          onClose={() => setExpenseFor(null)}
          onSaved={() => { setExpenseFor(null); load(); }}
        />
      )}
    </div>
  );
}

function InvoiceCard({ invoice, onView, onLink, onExpense, onDismiss }) {
  const [matches, setMatches] = useState(null);
  const isPending = invoice.status === "pending";

  useEffect(() => {
    if (!isPending) return;
    invoicesApi.matches(invoice.id).then(setMatches).catch(() => setMatches({ candidates: [] }));
  }, [invoice.id, isPending]);

  const statusBadge = {
    pending: { label: "To review", color: "#fbbf24", bg: "rgba(251,191,36,0.12)" },
    linked: { label: "Linked", color: "#86efac", bg: "rgba(34,197,94,0.12)" },
    expense_created: { label: "Expense created", color: "#86efac", bg: "rgba(34,197,94,0.12)" },
    dismissed: { label: "Dismissed", color: "rgba(255,255,255,0.4)", bg: "rgba(255,255,255,0.06)" },
  }[invoice.status] || { label: invoice.status, color: "#94a3b8", bg: "rgba(148,163,184,0.12)" };

  return (
    <GlassCard style={{ padding: 16 }}>
      <div style={{ display: "flex", gap: 16 }}>
        <InvoiceThumb invoice={invoice} onClick={onView} />

        <div style={{ flex: 1, minWidth: 0 }}>
          <div style={{ display: "flex", justifyContent: "space-between", gap: 10, alignItems: "flex-start" }}>
            <div style={{ minWidth: 0 }}>
              <div style={{ fontSize: 15, fontWeight: 600, color: "#e2e8f0", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                {invoice.vendor || invoice.filename}
              </div>
              <div style={{ fontSize: 12, color: "rgba(255,255,255,0.4)", marginTop: 2 }}>
                {invoice.emailFrom ? `from ${invoice.emailFrom}` : invoice.filename}
                {invoice.emailDate ? ` · ${fmtDate(invoice.emailDate)}` : ""}
              </div>
            </div>
            <span style={{ flexShrink: 0, fontSize: 11, padding: "3px 9px", borderRadius: 999, background: statusBadge.bg, color: statusBadge.color, fontWeight: 600 }}>
              {statusBadge.label}
            </span>
          </div>

          {/* Extracted fields */}
          <div style={{ display: "flex", gap: 18, marginTop: 10, flexWrap: "wrap" }}>
            <Field label="Amount" value={fmtMoney(invoice.amount, invoice.currency)} strong />
            <Field label="Invoice date" value={fmtDate(invoice.invoiceDate)} />
            {invoice.invoiceNumber && <Field label="Invoice #" value={invoice.invoiceNumber} />}
          </div>

          {/* Matches + actions (pending only) */}
          {isPending && (
            <div style={{ marginTop: 14 }}>
              {matches === null ? (
                <div style={{ fontSize: 12, color: "rgba(255,255,255,0.35)" }}>Looking for matching payments…</div>
              ) : matches.candidates.length > 0 ? (
                <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                  <div style={{ fontSize: 11, color: "rgba(255,255,255,0.45)", textTransform: "uppercase", letterSpacing: "0.04em" }}>
                    Possible matches
                  </div>
                  {matches.candidates.map((c) => (
                    <div key={c.transactionId} style={{ display: "flex", alignItems: "center", gap: 10, padding: "8px 12px", borderRadius: 10, background: "rgba(255,255,255,0.04)", border: "1px solid rgba(255,255,255,0.07)" }}>
                      <div style={{ flex: 1, minWidth: 0 }}>
                        <div style={{ fontSize: 13, color: "#e2e8f0", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                          {c.description}
                          {c.amountExact && <span title="Exact amount match" style={{ marginLeft: 6, color: "#86efac" }}>✓</span>}
                        </div>
                        <div style={{ fontSize: 11, color: "rgba(255,255,255,0.4)", marginTop: 1 }}>
                          {fmtMoney(c.amount)} · {fmtDate(c.date)}{c.account ? ` · ${c.account}` : ""}
                          {c.dateDiff != null ? ` · ${c.dateDiff}d apart` : ""}
                        </div>
                      </div>
                      <button className="glass-btn glass-btn-primary" style={{ padding: "6px 14px", fontSize: 12 }} onClick={() => onLink(c.transactionId)}>
                        Link
                      </button>
                    </div>
                  ))}
                </div>
              ) : (
                <div style={{ fontSize: 12, color: "rgba(255,255,255,0.4)" }}>
                  No matching payment found — is this a new expense?
                </div>
              )}

              <div style={{ display: "flex", gap: 8, marginTop: 12, flexWrap: "wrap" }}>
                <button className="glass-btn glass-btn-primary" style={{ padding: "8px 16px", fontSize: 13 }} onClick={onExpense}>
                  + New expense
                </button>
                <button className="glass-btn glass-btn-ghost" style={{ padding: "8px 16px", fontSize: 13 }} onClick={onView}>
                  View file
                </button>
                <button className="glass-btn glass-btn-ghost" style={{ padding: "8px 16px", fontSize: 13, color: "rgba(255,255,255,0.4)" }} onClick={onDismiss}>
                  Dismiss
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    </GlassCard>
  );
}

function Field({ label, value, strong }) {
  return (
    <div>
      <div style={{ fontSize: 10, color: "rgba(255,255,255,0.35)", textTransform: "uppercase", letterSpacing: "0.04em" }}>{label}</div>
      <div style={{ fontSize: strong ? 15 : 13, fontWeight: strong ? 700 : 500, color: strong ? "#fff" : "rgba(255,255,255,0.75)", marginTop: 2 }}>{value}</div>
    </div>
  );
}

function InvoiceThumb({ invoice, onClick }) {
  const isImg = invoice.mimeType?.startsWith("image/");
  const url = useInvoiceUrl(invoice.id);
  return (
    <button type="button" onClick={onClick} title={invoice.filename}
      style={{ width: 72, height: 72, flexShrink: 0, borderRadius: 12, overflow: "hidden", border: "1px solid rgba(255,255,255,0.12)", background: "rgba(255,255,255,0.05)", cursor: "pointer", padding: 0, display: "flex", alignItems: "center", justifyContent: "center" }}>
      {isImg && url
        ? <img src={url} alt={invoice.filename} style={{ width: "100%", height: "100%", objectFit: "cover" }} />
        : <span style={{ fontSize: 26 }}>📄</span>}
    </button>
  );
}

function InvoiceViewer({ invoice, onClose }) {
  const url = useInvoiceUrl(invoice.id);
  const isImg = invoice.mimeType?.startsWith("image/");
  const isPdf = invoice.mimeType === "application/pdf";
  return (
    <div onClick={onClose} style={{ position: "fixed", inset: 0, zIndex: 200, background: "rgba(0,0,0,0.75)", backdropFilter: "blur(6px)", WebkitBackdropFilter: "blur(6px)", display: "flex", alignItems: "center", justifyContent: "center", padding: 30 }}>
      <div onClick={(e) => e.stopPropagation()} className="glass-strong" style={{ padding: 16, maxWidth: "80vw", maxHeight: "84vh", display: "flex", flexDirection: "column", gap: 12 }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 16 }}>
          <span style={{ fontSize: 13, fontWeight: 600, color: "#e2e8f0", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{invoice.filename}</span>
          <button onClick={onClose} aria-label="Close" style={{ background: "none", border: "none", color: "rgba(255,255,255,0.35)", fontSize: 22, cursor: "pointer", lineHeight: 1 }}>×</button>
        </div>
        {!url
          ? <div style={{ padding: 48, textAlign: "center", color: "rgba(255,255,255,0.5)" }}>Loading…</div>
          : isImg
            ? <img src={url} alt={invoice.filename} style={{ maxWidth: "100%", maxHeight: "72vh", objectFit: "contain", borderRadius: 12 }} />
            : isPdf
              ? <iframe title={invoice.filename} src={url} style={{ width: "70vw", height: "72vh", border: "none", borderRadius: 12, background: "#fff" }} />
              : <div style={{ padding: 48, textAlign: "center", color: "rgba(255,255,255,0.5)" }}>📄 Preview not available</div>}
      </div>
    </div>
  );
}

function ExpenseFromInvoice({ invoice, accounts, categories, onClose, onSaved }) {
  const [type, setType] = useState("EXPENSE");
  const [amount, setAmount] = useState(invoice.amount != null ? String(invoice.amount) : "");
  const [date, setDate] = useState(invoice.invoiceDate ? format(new Date(invoice.invoiceDate), "yyyy-MM-dd") : format(new Date(), "yyyy-MM-dd"));
  const [accountId, setAccountId] = useState(accounts[0]?.id || "");
  const [categoryId, setCategoryId] = useState("");
  const [description, setDescription] = useState(invoice.vendor || invoice.filename || "");
  const [err, setErr] = useState("");
  const [saving, setSaving] = useState(false);

  const fieldStyle = { padding: "10px 14px", width: "100%", boxSizing: "border-box", display: "block", marginTop: 6 };
  const labelStyle = { fontSize: 12, color: "rgba(255,255,255,0.5)", fontWeight: 500, display: "block" };

  async function save() {
    if (!description.trim()) { setErr("Add a description"); return; }
    const amt = Number(amount);
    if (!amt || amt <= 0) { setErr("Enter a valid amount"); return; }
    if (!accountId) { setErr("Select an account"); return; }
    setErr(""); setSaving(true);
    try {
      await invoicesApi.createExpense(invoice.id, {
        type, accountId, categoryId: categoryId || null,
        amount: amt, date, description: description.trim(),
      });
      onSaved();
    } catch (e) {
      setErr(e.response?.data?.error || "Failed to create expense");
      setSaving(false);
    }
  }

  return (
    <Dialog open onClose={onClose} title="New expense from invoice" width={440}>
      <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
        <div style={{ display: "flex", gap: 8 }}>
          {[{ id: "EXPENSE", label: "Expense", color: "#f87171" }, { id: "INCOME", label: "Income", color: "#34d399" }].map((ty) => {
            const active = type === ty.id;
            return (
              <button key={ty.id} type="button" onClick={() => setType(ty.id)}
                style={{ flex: 1, padding: 9, borderRadius: 12, fontSize: 13, fontWeight: 600, cursor: "pointer",
                  background: active ? `${ty.color}22` : "rgba(255,255,255,0.05)", color: active ? ty.color : "rgba(255,255,255,0.5)",
                  border: `1px solid ${active ? "currentColor" : "rgba(255,255,255,0.08)"}` }}>
                {ty.label}
              </button>
            );
          })}
        </div>

        <label style={labelStyle}>
          Description
          <input className="glass-input" style={fieldStyle} value={description} onChange={(e) => { setDescription(e.target.value); setErr(""); }} autoFocus />
        </label>

        <div style={{ display: "flex", gap: 12 }}>
          <label style={{ ...labelStyle, flex: 1 }}>
            Amount ({invoice.currency || "EUR"})
            <input className="glass-input" style={fieldStyle} type="number" min="0" step="0.01" value={amount} onChange={(e) => { setAmount(e.target.value); setErr(""); }} />
          </label>
          <label style={{ ...labelStyle, flex: 1 }}>
            Date
            <input className="glass-input" style={fieldStyle} type="date" value={date} onChange={(e) => setDate(e.target.value)} />
          </label>
        </div>

        <label style={labelStyle}>
          Account
          <select className="glass-input" style={fieldStyle} value={accountId} onChange={(e) => setAccountId(e.target.value)}>
            <option value="">Select account…</option>
            {accounts.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
          </select>
        </label>

        <label style={labelStyle}>
          Category
          <select className="glass-input" style={fieldStyle} value={categoryId} onChange={(e) => setCategoryId(e.target.value)}>
            <option value="">No category</option>
            {categories.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </select>
        </label>

        <p style={{ fontSize: 11, color: "rgba(255,255,255,0.35)", margin: 0 }}>
          The invoice file will be attached to this new transaction.
        </p>

        {err && <div style={{ fontSize: 12, color: "#fca5a5" }}>{err}</div>}

        <div style={{ display: "flex", gap: 10, marginTop: 4 }}>
          <button className="glass-btn glass-btn-ghost" style={{ flex: 1, padding: "10px 18px" }} onClick={onClose} disabled={saving}>Cancel</button>
          <button className="glass-btn glass-btn-primary" style={{ flex: 1, padding: "10px 18px", opacity: saving ? 0.7 : 1 }} onClick={save} disabled={saving}>
            {saving ? "Saving…" : "Create expense"}
          </button>
        </div>
      </div>
    </Dialog>
  );
}
