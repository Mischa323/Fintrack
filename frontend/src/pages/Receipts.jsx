import { useState, useEffect, useRef } from "react";
import { receipts as receiptsApi, accounts as accountsApi, categories as catsApi, integrations as integrationsApi } from "../api/client";
import GlassCard from "../components/GlassCard";
import useScanJob, { formatDuration } from "../hooks/useScanJob";

const fmt = (n) => new Intl.NumberFormat("nl-NL", { style: "currency", currency: "EUR" }).format(n);
const fmtDate = (d) => (d ? new Date(d).toLocaleDateString() : "—");

const STATUS = {
  PENDING: { label: "Needs review", color: "#fbbf24", bg: "rgba(251,191,36,0.12)" },
  MATCHED: { label: "Linked", color: "#34d399", bg: "rgba(52,211,153,0.12)" },
  CREATED: { label: "Transaction created", color: "#34d399", bg: "rgba(52,211,153,0.12)" },
  UNMATCHED: { label: "No match", color: "rgba(255,255,255,0.4)", bg: "rgba(255,255,255,0.05)" },
};

// ── Review one receipt: link it, or record the transaction it proves ─────────
function ReviewModal({ receipt, matches: initialMatches, accounts, categories, onClose, onDone }) {
  const [matches, setMatches] = useState(initialMatches || []);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const [creating, setCreating] = useState(false);
  const [imageUrl, setImageUrl] = useState(null);
  const [query, setQuery] = useState("");
  const [searchResults, setSearchResults] = useState([]);
  const [searching, setSearching] = useState(false);

  // The object URL is revoked on close so the blob is not held for the session
  useEffect(() => {
    let url = null;
    receiptsApi.image(receipt.id).then((u) => { url = u; setImageUrl(u); }).catch(() => {});
    return () => { if (url) URL.revokeObjectURL(url); };
  }, [receipt.id]);

  // Debounced manual search; pre-seeded with the merchant so the common case is
  // one glance away.
  useEffect(() => { if (matches.length === 0 && receipt.merchant) setQuery(receipt.merchant); }, []);
  useEffect(() => {
    const q = query.trim();
    if (q.length < 2) { setSearchResults([]); return; }
    setSearching(true);
    const timer = setTimeout(() => {
      receiptsApi.searchTransactions(q)
        .then(setSearchResults)
        .catch(() => setSearchResults([]))
        .finally(() => setSearching(false));
    }, 300);
    return () => clearTimeout(timer);
  }, [query]);
  const [form, setForm] = useState({
    accountId: accounts[0]?.id || "",
    categoryId: "",
    description: receipt.merchant || "",
    amount: receipt.amount != null ? String(receipt.amount) : "",
    date: receipt.date ? new Date(receipt.date).toISOString().slice(0, 10) : new Date().toISOString().slice(0, 10),
    type: receipt.kind === "PAYSLIP" ? "INCOME" : "EXPENSE",
  });

  const run = async (fn) => {
    setBusy(true);
    setError(null);
    try {
      await fn();
      onDone();
    } catch (e) {
      setError(e.response?.data?.error || e.message);
      setBusy(false);
    }
  };

  const link = (m) => run(() => receiptsApi.link(receipt.id, m.id));
  const dismiss = () => run(() => receiptsApi.dismiss(receipt.id));
  const create = () => run(() => receiptsApi.createTransaction(receipt.id, {
    accountId: form.accountId,
    categoryId: form.categoryId || undefined,
    description: form.description,
    amount: Number(form.amount),
    date: form.date,
    type: form.type,
  }));

  const [rematching, setRematching] = useState(false);
  const [rematchNote, setRematchNote] = useState(null);

  const rematch = async () => {
    setRematching(true);
    setRematchNote(null);
    try {
      // A guaranteed brief spinner, so a fast query does not flash by invisibly
      const [r] = await Promise.all([
        receiptsApi.rematch(receipt.id),
        new Promise((res) => setTimeout(res, 400)),
      ]);
      setMatches(r.matches);
      setRematchNote(
        r.matches.length > 0
          ? `Found ${r.matches.length} possible match${r.matches.length === 1 ? "" : "es"}`
          : "Checked again — still no matching transaction"
      );
    } catch (e) {
      setRematchNote(e.response?.data?.error || e.message);
    } finally {
      setRematching(false);
    }
  };

  return (
    <div className="modal-overlay" onClick={(e) => e.target === e.currentTarget && onClose()}>
      <div className="glass-strong" style={{ width: 860, maxWidth: "96vw", maxHeight: "92vh", padding: 26, display: "flex", gap: 22 }}>
        {/* The image, so a misread value can be checked against the document */}
        <div style={{ flex: "0 0 300px", display: "flex", flexDirection: "column" }}>
          <div style={{ fontSize: 12, color: "rgba(255,255,255,0.4)", marginBottom: receipt.source === "email" ? 2 : 8 }}>{receipt.filename}</div>
          {receipt.source === "email" && (
            <div style={{ fontSize: 12, color: "rgba(255,255,255,0.4)", marginBottom: 8 }} title={receipt.emailSubject || ""}>
              📧 {receipt.emailFrom || "mail"}{receipt.emailSubject ? ` — ${receipt.emailSubject}` : ""}
            </div>
          )}
          <div style={{ flex: 1, overflow: "auto", borderRadius: 10, background: "rgba(0,0,0,0.25)", padding: 8 }}>
            {!imageUrl ? (
              <div style={{ padding: "40px 0", textAlign: "center", color: "rgba(255,255,255,0.3)", fontSize: 13 }}>Loading…</div>
            ) : receipt.mimeType === "application/pdf" ? (
              // A PDF cannot go in an <img>; the browser's viewer renders the blob
              <iframe src={imageUrl} title={receipt.filename} style={{ width: "100%", height: "100%", minHeight: 380, border: "none", borderRadius: 6, background: "#fff" }} />
            ) : (
              <img src={imageUrl} alt={receipt.filename} style={{ width: "100%", borderRadius: 6, display: "block" }} />
            )}
          </div>
        </div>

        <div style={{ flex: 1, minWidth: 0, display: "flex", flexDirection: "column" }}>
          <h2 style={{ margin: 0, fontSize: 18 }}>{receipt.merchant || "Unrecognised document"}</h2>
          <p style={{ margin: "4px 0 0", fontSize: 13, color: "rgba(255,255,255,0.45)" }}>
            Read from the image: {receipt.amount != null ? fmt(Number(receipt.amount)) : "no amount"} · {fmtDate(receipt.date)}
            {receipt.kind && receipt.kind !== "UNKNOWN" && ` · ${receipt.kind.toLowerCase()}`}
          </p>
          <p style={{ margin: "6px 0 0", fontSize: 12, color: "rgba(255,255,255,0.3)", lineHeight: 1.6 }}>
            Check these against the image before linking — a vision model can misread a smudged digit.
          </p>

          {error && <div style={{ marginTop: 12, fontSize: 13, color: "#f87171" }}>{error}</div>}

          <div style={{ flex: 1, overflowY: "auto", marginTop: 16 }}>
            {!creating && (
              <>
                <div style={{ fontSize: 13, color: "rgba(255,255,255,0.55)", marginBottom: 8 }}>
                  {matches.length > 0
                    ? `${matches.length} possible transaction${matches.length === 1 ? "" : "s"}`
                    : "No transaction found for this document"}
                </div>
                <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                  {matches.map((m) => (
                    <div key={m.id} style={{
                      display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12,
                      padding: "10px 13px", borderRadius: 10, fontSize: 13,
                      background: m.confident ? "rgba(52,211,153,0.1)" : "rgba(255,255,255,0.04)",
                      border: `1px solid ${m.confident ? "rgba(52,211,153,0.3)" : "transparent"}`,
                    }}>
                      <div style={{ minWidth: 0 }}>
                        <div style={{ fontWeight: 600, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                          {m.description}
                        </div>
                        <div style={{ color: "rgba(255,255,255,0.45)" }}>
                          {fmt(m.amount)} · {fmtDate(m.date)} · {m.account?.name}
                          {m.confident && <span style={{ color: "#6ee7b7" }}> · strong match</span>}
                        </div>
                      </div>
                      <button className="glass-btn glass-btn-primary" style={{ padding: "6px 14px", fontSize: 13, whiteSpace: "nowrap", opacity: busy ? 0.5 : 1 }} onClick={() => link(m)} disabled={busy}>
                        Link
                      </button>
                    </div>
                  ))}
                </div>

                {/* Manual search — for when the automatic match missed, so an
                    existing transaction can still be linked instead of creating
                    a duplicate. */}
                <div style={{ marginTop: 16, paddingTop: 14, borderTop: "1px solid rgba(255,255,255,0.06)" }}>
                  <div style={{ fontSize: 12, color: "rgba(255,255,255,0.45)", marginBottom: 6 }}>
                    Not here? Search for the transaction by name or amount
                  </div>
                  <input
                    className="glass-input"
                    style={{ padding: "8px 12px", width: "100%", fontSize: 13 }}
                    placeholder="e.g. Media Markt or 229"
                    value={query}
                    onChange={(e) => setQuery(e.target.value)}
                  />
                  {searching && <div style={{ fontSize: 12, color: "rgba(255,255,255,0.35)", marginTop: 6 }}>Searching…</div>}
                  <div style={{ display: "flex", flexDirection: "column", gap: 6, marginTop: 8 }}>
                    {searchResults.map((m) => (
                      <div key={m.id} style={{
                        display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12,
                        padding: "8px 12px", borderRadius: 9, background: "rgba(255,255,255,0.04)", fontSize: 13,
                      }}>
                        <div style={{ minWidth: 0 }}>
                          <div style={{ fontWeight: 600, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{m.description}</div>
                          <div style={{ color: "rgba(255,255,255,0.45)" }}>{fmt(m.amount)} · {fmtDate(m.date)} · {m.account?.name}</div>
                        </div>
                        <button className="glass-btn glass-btn-ghost" style={{ padding: "5px 12px", fontSize: 13, whiteSpace: "nowrap" }} onClick={() => link(m)} disabled={busy}>
                          Link
                        </button>
                      </div>
                    ))}
                    {query.trim().length >= 2 && !searching && searchResults.length === 0 && (
                      <div style={{ fontSize: 12, color: "rgba(255,255,255,0.3)" }}>Nothing found — it may not be imported yet.</div>
                    )}
                  </div>
                </div>
              </>
            )}

            {creating && (
              <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
                <div style={{ fontSize: 13, color: "rgba(255,255,255,0.55)" }}>
                  Record this document as a new transaction. Correct anything the model misread.
                </div>
                <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10 }}>
                  <label style={{ fontSize: 12, color: "rgba(255,255,255,0.5)" }}>
                    Account
                    <select className="glass-input" style={{ padding: "9px 12px", width: "100%", marginTop: 4 }} value={form.accountId} onChange={(e) => setForm({ ...form, accountId: e.target.value })}>
                      {accounts.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
                    </select>
                  </label>
                  <label style={{ fontSize: 12, color: "rgba(255,255,255,0.5)" }}>
                    Category
                    <select className="glass-input" style={{ padding: "9px 12px", width: "100%", marginTop: 4 }} value={form.categoryId} onChange={(e) => setForm({ ...form, categoryId: e.target.value })}>
                      <option value="">— none —</option>
                      {categories.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
                    </select>
                  </label>
                  <label style={{ fontSize: 12, color: "rgba(255,255,255,0.5)", gridColumn: "1 / -1" }}>
                    Description
                    <input className="glass-input" style={{ padding: "9px 12px", width: "100%", marginTop: 4 }} value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} />
                  </label>
                  <label style={{ fontSize: 12, color: "rgba(255,255,255,0.5)" }}>
                    Amount
                    <input className="glass-input" type="number" step="0.01" style={{ padding: "9px 12px", width: "100%", marginTop: 4 }} value={form.amount} onChange={(e) => setForm({ ...form, amount: e.target.value })} />
                  </label>
                  <label style={{ fontSize: 12, color: "rgba(255,255,255,0.5)" }}>
                    Date
                    <input className="glass-input" type="date" style={{ padding: "9px 12px", width: "100%", marginTop: 4 }} value={form.date} onChange={(e) => setForm({ ...form, date: e.target.value })} />
                  </label>
                  <label style={{ fontSize: 12, color: "rgba(255,255,255,0.5)" }}>
                    Type
                    <select className="glass-input" style={{ padding: "9px 12px", width: "100%", marginTop: 4 }} value={form.type} onChange={(e) => setForm({ ...form, type: e.target.value })}>
                      <option value="EXPENSE">Expense</option>
                      <option value="INCOME">Income</option>
                    </select>
                  </label>
                </div>
              </div>
            )}
          </div>

          {rematchNote && (
            <div style={{ marginTop: 10, fontSize: 13, color: matches.length > 0 ? "#34d399" : "rgba(255,255,255,0.5)" }}>
              {rematchNote}
            </div>
          )}

          <div style={{ display: "flex", gap: 10, marginTop: 14, paddingTop: 16, borderTop: "1px solid rgba(255,255,255,0.08)", flexWrap: "wrap", alignItems: "center" }}>
            <button className="glass-btn glass-btn-ghost" style={{ padding: "9px 16px" }} onClick={onClose} disabled={rematching}>Close</button>
            {!creating ? (
              <>
                <button
                  className="glass-btn glass-btn-ghost"
                  style={{ padding: "9px 16px", opacity: (busy || rematching) ? 0.6 : 1, display: "flex", alignItems: "center", gap: 8 }}
                  onClick={rematch}
                  disabled={busy || rematching}
                >
                  {rematching && (
                    <span style={{
                      width: 13, height: 13, borderRadius: "50%",
                      border: "2px solid rgba(255,255,255,0.25)", borderTopColor: "#c7d2fe",
                      display: "inline-block", animation: "spin 0.7s linear infinite",
                    }} />
                  )}
                  {rematching ? "Looking…" : "↻ Look again"}
                </button>
                <button className="glass-btn glass-btn-ghost" style={{ padding: "9px 16px", marginLeft: "auto" }} onClick={dismiss} disabled={busy}>
                  No match
                </button>
                <button className="glass-btn glass-btn-primary" style={{ padding: "9px 16px" }} onClick={() => setCreating(true)} disabled={busy}>
                  Create transaction
                </button>
              </>
            ) : (
              <>
                <button className="glass-btn glass-btn-ghost" style={{ padding: "9px 16px", marginLeft: "auto" }} onClick={() => setCreating(false)}>Back</button>
                <button className="glass-btn glass-btn-primary" style={{ padding: "9px 16px", opacity: (busy || !form.accountId || !form.amount) ? 0.5 : 1 }} onClick={create} disabled={busy || !form.accountId || !form.amount}>
                  {busy ? "Saving…" : "Save transaction"}
                </button>
              </>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

export default function Receipts() {
  const [items, setItems] = useState([]);
  const [accounts, setAccounts] = useState([]);
  const [categories, setCategories] = useState([]);
  const [uploading, setUploading] = useState(false);
  const [progress, setProgress] = useState(null);
  const [linking, setLinking] = useState(false);
  const [msg, setMsg] = useState(null);
  const [review, setReview] = useState(null);
  const [mail, setMail] = useState(null);
  const [mailJobId, setMailJobId] = useState(null);
  const [uploadJobId, setUploadJobId] = useState(null);
  const fileRef = useRef();

  const load = () => receiptsApi.list().then(setItems);
  const pendingCount = items.filter((r) => r.status === "PENDING").length;
  useEffect(() => {
    load();
    accountsApi.list().then(setAccounts);
    catsApi.list().then((c) => setCategories(c.flatMap((x) => [x, ...(x.children || [])])));
    integrationsApi.mailStatus().then(setMail).catch(() => setMail(null));
  }, []);

  // Both a mailbox scan and a batch upload run on the server; these follow the
  // job, refresh the list as documents land, and report when it ends.
  const jobSummary = (j) =>
    `${j.created} new document${j.created === 1 ? "" : "s"}`
    + (j.kind === "mail" ? `, ${j.linked} linked automatically` + (j.skipped ? `, ${j.skipped} already seen` : "") : "")
    + (j.failed ? ` — ${j.failed} could not be read${j.errors?.[0] ? ` (${j.errors[0].item ? j.errors[0].item + ": " : ""}${j.errors[0].message})` : ""}` : "");

  const mailJob = useScanJob(mailJobId, (j) => {
    setMailJobId(null);
    load();
    integrationsApi.mailStatus().then(setMail).catch(() => {});
    setMsg({
      error: j.status === "failed",
      text: j.status === "failed" ? `Mailbox scan failed: ${j.message}` : `Mailbox scanned: ${jobSummary(j)}`,
    });
  });
  const uploadJob = useScanJob(uploadJobId, (j) => {
    setUploadJobId(null);
    load();
    setMsg({ error: j.created === 0 && j.failed > 0, text: `Read ${j.created} of ${j.total}` + (j.failed ? ` — ${jobSummary(j).split(" — ")[1]}` : "") });
  });
  const scanning = !!mailJobId;

  // Refresh the list every few documents so they appear while the job runs
  const landed = (mailJob?.created || 0) + (uploadJob?.processed || 0);
  useEffect(() => { if (landed) load(); }, [landed]);

  // Pull new attachments from the connected mailbox now, rather than waiting
  // for the scheduled scan.
  const scanMail = async () => {
    setMsg(null);
    try {
      const r = await integrationsApi.mailScan();
      setMailJobId(r.jobId);
    } catch (e) {
      // Already running (e.g. the scheduled scan): follow that one instead
      if (e.response?.status === 409 && e.response.data?.jobId) setMailJobId(e.response.data.jobId);
      else setMsg({ error: true, text: e.response?.data?.error || e.message });
    }
  };

  const upload = async (files) => {
    if (!files?.length) return;
    setMsg(null);

    // Several files are read on the server in the background, so leaving the
    // page does not stop them; progress shows here and on Scan status.
    if (files.length > 1) {
      setUploading(true);
      setProgress({ uploading: true, total: files.length });
      try {
        const r = await receiptsApi.uploadBatch(files);
        setUploadJobId(r.jobId);
      } catch (e) {
        setMsg({ error: true, text: e.response?.data?.error || e.message });
      } finally {
        setUploading(false);
        setProgress(null);
      }
      return;
    }

    // A single document is read right away and goes straight to review
    const [file] = files;
    setUploading(true);
    setProgress({ current: 1, total: 1, name: file.name });
    try {
      const last = await receiptsApi.upload(file);
      await load();
      setMsg({ text: `Read ${file.name}` });
      setReview({ receipt: last.receipt, matches: last.matches });
    } catch (e) {
      setMsg({ error: true, text: `${file.name}: ${e.response?.data?.error || e.message}` });
    } finally {
      setUploading(false);
      setProgress(null);
    }
  };

  // Links everything whose best candidate is unambiguous and leaves the rest
  const autoLink = async () => {
    setLinking(true);
    setMsg(null);
    try {
      const r = await receiptsApi.autoLink();
      await load();
      setMsg({
        text: r.linked > 0
          ? `Linked ${r.linked} document${r.linked === 1 ? "" : "s"}`
            + (r.needsReview ? `, ${r.needsReview} still need${r.needsReview === 1 ? "s" : ""} review` : "")
          : `Nothing was linked — ${r.needsReview} document${r.needsReview === 1 ? "" : "s"} need review`,
      });
    } catch (e) {
      setMsg({ error: true, text: e.response?.data?.error || e.message });
    } finally {
      setLinking(false);
    }
  };

  const remove = async (r) => {
    if (!confirm(`Delete ${r.filename}? The linked transaction stays.`)) return;
    await receiptsApi.remove(r.id);
    load();
  };

  const openReview = async (r) => {
    const res = await receiptsApi.rematch(r.id);
    setReview({ receipt: r, matches: res.matches });
  };

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 20 }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: 12, flexWrap: "wrap" }}>
        <div>
          <h1 style={{ fontSize: 26, fontWeight: 700, margin: 0 }}>Receipts</h1>
          <p style={{ color: "rgba(255,255,255,0.45)", margin: "4px 0 0", fontSize: 14 }}>
            Upload receipts, invoices or payslips and they are matched to the transactions they belong to
          </p>
        </div>
        <div style={{ display: "flex", gap: 10, flexWrap: "wrap" }}>
        {mail?.connected && mail?.enabled ? (
          <button
            className="glass-btn glass-btn-ghost"
            style={{ padding: "10px 18px", opacity: scanning ? 0.5 : 1 }}
            onClick={scanMail}
            disabled={scanning}
            title={mail.lastScanAt ? `Last scan ${new Date(mail.lastScanAt).toLocaleString()}` : "Pull invoices and receipts from your mailbox"}
          >
            {scanning
              ? (mailJob?.total ? `Scanning mailbox… ${mailJob.processed}/${mailJob.total}` : "Scanning mailbox…")
              : "📧 Scan mailbox"}
          </button>
        ) : mail && (
          <a href="/settings?tab=mail" className="glass-btn glass-btn-ghost" style={{ padding: "10px 18px", textDecoration: "none" }}
             title="Connect a Microsoft 365 mailbox to pull invoices automatically">
            📧 Connect mailbox
          </a>
        )}
        {pendingCount > 0 && (
          <button
            className="glass-btn glass-btn-primary"
            style={{ padding: "10px 18px", opacity: linking ? 0.5 : 1 }}
            onClick={autoLink}
            disabled={linking}
            title="Link every document whose match is unambiguous; the rest stay for review"
          >
            {linking ? "Linking…" : `✓ Link ${pendingCount} strong match${pendingCount === 1 ? "" : "es"}`}
          </button>
        )}
        </div>
      </div>

      {review && (
        <ReviewModal
          receipt={review.receipt}
          matches={review.matches}
          accounts={accounts}
          categories={categories}
          onClose={() => setReview(null)}
          onDone={() => { setReview(null); load(); }}
        />
      )}

      <GlassCard style={{ padding: 22 }}>
        <div
          onClick={() => { if (!uploading && !uploadJobId) fileRef.current.click(); }}
          onDragOver={(e) => e.preventDefault()}
          onDrop={(e) => { e.preventDefault(); if (!uploading && !uploadJobId) upload([...e.dataTransfer.files]); }}
          style={{
            border: "2px dashed rgba(255,255,255,0.15)", borderRadius: 14,
            padding: "28px 20px", textAlign: "center", cursor: uploading || uploadJob ? "default" : "pointer",
          }}
        >
          <div style={{ fontSize: 28, marginBottom: 6 }}>🧾</div>
          <div style={{ fontWeight: 500 }}>
            {uploadJob
              ? `Reading ${Math.min(uploadJob.processed + 1, uploadJob.total)} of ${uploadJob.total}${uploadJob.current ? `: ${uploadJob.current}` : ""}`
              : uploading
                ? (progress?.uploading ? `Uploading ${progress.total} files…` : progress ? `Reading ${progress.name}` : "Reading…")
                : "Drop receipts, invoices or payslips here"}
          </div>
          <div style={{ fontSize: 13, color: "rgba(255,255,255,0.4)", marginTop: 4 }}>
            {uploadJob
              ? <>{uploadJob.remaining} to go{uploadJob.etaMs != null && ` · about ${formatDuration(uploadJob.etaMs)} left`}{uploadJob.failed ? ` · ${uploadJob.failed} failed` : ""} · you can leave this page — <a href="/scans" onClick={(e) => e.stopPropagation()} style={{ color: "#a5b4fc" }}>Scan status</a></>
              : uploading
                ? "PDFs take a second or two; photos up to a minute on a local model"
                : "or click to browse — images and PDFs, several at once"}
          </div>
        </div>
        <input ref={fileRef} type="file" accept="image/*,application/pdf" multiple style={{ display: "none" }} onChange={(e) => upload([...e.target.files])} />

        {mailJob && mailJob.status === "running" && (
          <div style={{ marginTop: 14, fontSize: 13, color: "rgba(255,255,255,0.6)" }}>
            📧 {mailJob.total ? `Reading ${mailJob.processed} of ${mailJob.total} documents from your mailbox (${mailJob.remaining} to go)` : mailJob.phase || "Scanning mailbox…"}
            {mailJob.failed ? <span style={{ color: "#f87171" }}> · {mailJob.failed} failed</span> : null}
            {" · "}<a href="/scans" style={{ color: "#a5b4fc" }}>Follow on Scan status</a>
          </div>
        )}
        {msg && (
          <div style={{ marginTop: 14, fontSize: 13, color: msg.error ? "#f87171" : "#34d399" }}>
            {msg.error ? "" : "✓ "}{msg.text}
          </div>
        )}
      </GlassCard>

      <GlassCard style={{ padding: 0, overflow: "hidden" }}>
        <table style={{ width: "100%", borderCollapse: "collapse" }}>
          <thead>
            <tr style={{ borderBottom: "1px solid rgba(255,255,255,0.08)" }}>
              {["Document", "Date", "Amount", "Status", "Linked to", ""].map((h) => (
                <th key={h} style={{ padding: "14px 16px", textAlign: h === "Amount" ? "right" : "left", fontSize: 12, color: "rgba(255,255,255,0.4)", fontWeight: 600, whiteSpace: "nowrap" }}>{h}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {items.map((r) => {
              const status = STATUS[r.status] || STATUS.PENDING;
              return (
                <tr key={r.id} style={{ borderBottom: "1px solid rgba(255,255,255,0.04)" }}>
                  <td style={{ padding: "12px 16px", fontSize: 14 }}>
                    <div style={{ fontWeight: 500 }}>
                      {r.source === "email" && (
                        <span title={`From ${r.emailFrom || "mail"}${r.emailSubject ? ` — ${r.emailSubject}` : ""}`} style={{ marginRight: 6 }}>📧</span>
                      )}
                      {r.merchant || r.filename}
                    </div>
                    {r.rawText && <div style={{ fontSize: 12, color: "rgba(255,255,255,0.35)" }}>{r.rawText.slice(0, 60)}</div>}
                  </td>
                  <td style={{ padding: "12px 16px", fontSize: 13, color: "rgba(255,255,255,0.5)", whiteSpace: "nowrap" }}>{fmtDate(r.date)}</td>
                  <td style={{ padding: "12px 16px", textAlign: "right", fontWeight: 600, fontSize: 14 }}>
                    {r.amount != null ? fmt(Number(r.amount)) : "—"}
                  </td>
                  <td style={{ padding: "12px 16px" }}>
                    <span style={{ fontSize: 12, padding: "3px 10px", borderRadius: 999, background: status.bg, color: status.color, whiteSpace: "nowrap" }}>
                      {status.label}
                    </span>
                  </td>
                  <td style={{ padding: "12px 16px", fontSize: 13, color: "rgba(255,255,255,0.5)", maxWidth: 200, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                    {r.transaction ? r.transaction.description : "—"}
                  </td>
                  <td style={{ padding: "12px 16px", textAlign: "right", whiteSpace: "nowrap" }}>
                    <button className="glass-btn glass-btn-ghost" style={{ padding: "4px 10px", fontSize: 12, marginRight: 6 }} onClick={() => openReview(r)}>
                      Review
                    </button>
                    <button className="glass-btn glass-btn-danger" style={{ padding: "4px 10px", fontSize: 12 }} onClick={() => remove(r)}>×</button>
                  </td>
                </tr>
              );
            })}
            {items.length === 0 && (
              <tr><td colSpan={6} style={{ padding: "60px 16px", textAlign: "center", color: "rgba(255,255,255,0.25)", fontSize: 14 }}>
                No receipts yet
              </td></tr>
            )}
          </tbody>
        </table>
      </GlassCard>
    </div>
  );
}
