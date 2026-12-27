import { useState, useEffect, useCallback } from "react";
import { useSearchParams } from "react-router-dom";
import { transactions as txApi, accounts as accountsApi, categories as catsApi, ai as aiApi, recurring as recurringApi, scanJobs as jobsApi } from "../api/client";
import useScanJob, { formatDuration } from "../hooks/useScanJob";
import { setAiJob } from "../hooks/aiJob";
import GlassCard from "../components/GlassCard";
import { format } from "date-fns";

const fmt = (n) => new Intl.NumberFormat("nl-NL", { style: "currency", currency: "EUR" }).format(n);

const emptyForm = {
  accountId: "", toAccountId: "", categoryId: "",
  amount: "", description: "",
  date: format(new Date(), "yyyy-MM-dd"),
  type: "EXPENSE", notes: "",
  recurring: false, frequency: "MONTHLY",
};

// Frequencies the recurring processor understands, with readable labels.
const FREQUENCIES = [
  ["WEEKLY", "Weekly"],
  ["BIWEEKLY", "Every 2 weeks"],
  ["MONTHLY", "Monthly"],
  ["QUARTERLY", "Quarterly"],
  ["YEARLY", "Yearly"],
];

// Mirrors addPeriod() in backend recurringService, so the first scheduled charge
// is the NEXT period — this transaction covers the current one.
function nextPeriod(dateStr, frequency) {
  const d = new Date(dateStr);
  if (frequency === "WEEKLY") d.setDate(d.getDate() + 7);
  else if (frequency === "BIWEEKLY") d.setDate(d.getDate() + 14);
  else if (frequency === "MONTHLY") d.setMonth(d.getMonth() + 1);
  else if (frequency === "QUARTERLY") d.setMonth(d.getMonth() + 3);
  else if (frequency === "YEARLY") d.setFullYear(d.getFullYear() + 1);
  else d.setDate(d.getDate() + 1);
  return format(d, "yyyy-MM-dd");
}

const fieldStyle = { padding: "10px 14px", width: "100%", boxSizing: "border-box", display: "block" };
const labelStyle = { fontSize: 12, color: "rgba(255,255,255,0.5)", fontWeight: 500, display: "block", marginBottom: 16 };

// ── AI suggestions ───────────────────────────────────────────────────────────
// A small local model is good at tidying merchant names but only roughly right
// about categories, and it does occasionally invent a word. So every suggestion
// is shown next to the original and nothing is written until it is confirmed.
//
// The model runs on the server as a job (a large selection outlasts the proxy's
// timeout), so the modal can be minimised: the run keeps going, a pill in the
// corner shows its progress, and clicking it reopens the review here.
function AiReviewModal({ ids, jobId: resumeId, categories, onClose, onApplied }) {
  const [jobId, setJobId] = useState(resumeId || null);
  const [state, setState] = useState({ phase: "loading" });
  const [rows, setRows] = useState([]);
  const [applying, setApplying] = useState(false);

  // A new selection starts a run; reopening a minimised one just follows it
  useEffect(() => {
    if (resumeId || !ids) return;
    let cancelled = false;
    aiApi.suggestInBackground(ids)
      .then((r) => {
        if (cancelled) return;
        setJobId(r.jobId);
        setAiJob({ id: r.jobId, count: ids.length });
      })
      .catch((e) => { if (!cancelled) setState({ phase: "error", error: e.response?.data?.error || e.message }); });
    return () => { cancelled = true; };
  }, []);

  const job = useScanJob(state.phase === "loading" ? jobId : null, async (j) => {
    if (j.status === "failed" || j.status === "interrupted") {
      setState({ phase: "error", error: j.message || "The model run failed" });
      return;
    }
    try {
      const r = await aiApi.suggestResult(j.id);
      setRows(r.suggestions.map((s) => ({ ...s, keepName: true, keepCategory: !!s.categoryId })));
      setState({ phase: "review", failed: r.failed, model: r.model, stopped: j.status === "cancelled" });
    } catch (e) {
      setState({ phase: "error", error: e.response?.data?.error || e.message });
    }
  });

  // Minimise: close the modal, keep the run (and the corner pill) going
  const minimise = () => onClose();
  // Done with this run: forget it so the pill goes away
  const finish = () => { setAiJob(null); onClose(); };
  const stop = () => jobId && jobsApi.cancel(jobId).catch(() => {});

  const toggle = (id, field) =>
    setRows((rs) => rs.map((r) => (r.id === id ? { ...r, [field]: !r[field] } : r)));

  const setCategory = (id, categoryId) =>
    setRows((rs) => rs.map((r) => (r.id === id
      ? { ...r, categoryId: categoryId || null, keepCategory: !!categoryId }
      : r)));

  const setName = (id, description) =>
    setRows((rs) => rs.map((r) => (r.id === id ? { ...r, description } : r)));

  const changes = rows
    .map((r) => ({
      id: r.id,
      description: r.keepName && r.description !== r.current.description ? r.description : undefined,
      categoryId: r.keepCategory && r.categoryId ? r.categoryId : undefined,
    }))
    .filter((c) => c.description || c.categoryId);

  const apply = async () => {
    setApplying(true);
    try {
      const r = await aiApi.apply(changes);
      setAiJob(null);
      onApplied(`${r.updated} transaction${r.updated === 1 ? "" : "s"} updated`);
    } catch (e) {
      setState({ phase: "error", error: e.response?.data?.error || e.message });
      setApplying(false);
    }
  };

  return (
    <div className="modal-overlay" onClick={(e) => e.target === e.currentTarget && (state.phase === "loading" ? minimise() : null)}>
      <div className="glass-strong" style={{ width: 940, maxWidth: "96vw", maxHeight: "90vh", padding: 28, display: "flex", flexDirection: "column" }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 12 }}>
          <h2 style={{ margin: 0, fontSize: 18 }}>Suggested categories and names</h2>
          {state.phase === "loading" && (
            <button className="glass-btn glass-btn-ghost" style={{ padding: "5px 12px", fontSize: 13 }} onClick={minimise}
              title="Keep it running in the background; a pill in the corner shows when it is done">
              — Minimise
            </button>
          )}
        </div>
        <p style={{ margin: "4px 0 0", fontSize: 13, color: "rgba(255,255,255,0.45)", lineHeight: 1.6 }}>
          Generated by your AI model (Settings → AI). Check them before applying:
          small models get most names right but are only roughly right about categories, and can
          occasionally invent a word.
        </p>

        {state.phase === "loading" && (() => {
          const total = job?.total || ids?.length || 0;
          const done = job?.processed || 0;
          const pct = total ? Math.round((done / total) * 100) : 0;
          return (
            <div style={{ padding: "32px 0 12px", textAlign: "center", color: "rgba(255,255,255,0.55)", fontSize: 14 }}>
              {job?.cancelRequested ? "Stopping after this group…" : `Asking the model about ${total || "the"} transaction${total === 1 ? "" : "s"}…`}
              <div style={{ maxWidth: 420, margin: "14px auto 6px", height: 8, borderRadius: 5, background: "rgba(255,255,255,0.08)", overflow: "hidden" }}>
                <div className={done ? undefined : "scan-indeterminate"} style={{ height: "100%", width: done ? `${pct}%` : "35%", borderRadius: 5, background: "linear-gradient(90deg,#6366f1,#22d3ee)", transition: "width .4s" }} />
              </div>
              <div style={{ fontSize: 12, color: "rgba(255,255,255,0.4)" }}>
                {done ? `${done} of ${total} done · ${job.created} suggestion${job.created === 1 ? "" : "s"} so far` : "In groups of 20"}
                {job?.etaMs != null && ` · about ${formatDuration(job.etaMs)} left`}
                {job?.failed ? <span style={{ color: "#fbbf24" }}> · {job.failed} unanswered</span> : null}
              </div>
              <div style={{ fontSize: 12, marginTop: 10, color: "rgba(255,255,255,0.3)" }}>
                You can minimise this and carry on — it keeps running, and a pill in the corner tells you when it is ready.
              </div>
            </div>
          );
        })()}

        {state.phase === "error" && (
          <div style={{ marginTop: 18, padding: "14px 16px", borderRadius: 10, background: "rgba(239,68,68,0.1)", border: "1px solid rgba(248,113,113,0.35)", fontSize: 13, color: "#f87171", lineHeight: 1.6 }}>
            {state.error}
          </div>
        )}

        {state.phase === "review" && (
          <>
            {state.stopped && (
              <div style={{ marginTop: 12, fontSize: 13, color: "#fbbf24" }}>Stopped early — these are the suggestions made before it stopped.</div>
            )}
            {state.failed > 0 && (
              <div style={{ marginTop: 12, fontSize: 13, color: "#fbbf24" }}>
                The model did not answer for {state.failed} transaction{state.failed === 1 ? "" : "s"}; those are left alone.
              </div>
            )}

            <div style={{ flex: 1, overflowY: "auto", overflowX: "auto", marginTop: 14, minHeight: 120 }}>
              <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 13 }}>
                <thead>
                  <tr style={{ borderBottom: "1px solid rgba(255,255,255,0.08)" }}>
                    {["", "Original", "Suggested name", "", "Category"].map((h, i) => (
                      <th key={i} style={{ padding: "8px 10px", textAlign: "left", color: "rgba(255,255,255,0.4)", fontWeight: 600, whiteSpace: "nowrap" }}>{h}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {rows.map((r) => (
                    <tr key={r.id} style={{ borderBottom: "1px solid rgba(255,255,255,0.04)" }}>
                      <td style={{ padding: "8px 10px" }}>
                        <input
                          type="checkbox"
                          checked={r.keepName}
                          onChange={() => toggle(r.id, "keepName")}
                          title="Use the suggested name"
                          style={{ cursor: "pointer" }}
                        />
                      </td>
                      <td style={{ padding: "8px 10px", color: "rgba(255,255,255,0.4)", maxWidth: 240, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                        {r.current.description}
                      </td>
                      <td style={{ padding: "8px 10px" }}>
                        <input
                          className="glass-input"
                          style={{ padding: "5px 9px", width: "100%", fontSize: 13, opacity: r.keepName ? 1 : 0.4 }}
                          value={r.description}
                          onChange={(e) => setName(r.id, e.target.value)}
                          disabled={!r.keepName}
                        />
                      </td>
                      <td style={{ padding: "8px 10px" }}>
                        <input
                          type="checkbox"
                          checked={r.keepCategory}
                          onChange={() => toggle(r.id, "keepCategory")}
                          title="Use the suggested category"
                          disabled={!r.categoryId}
                          style={{ cursor: r.categoryId ? "pointer" : "not-allowed" }}
                        />
                      </td>
                      <td style={{ padding: "8px 10px" }}>
                        <select
                          className="glass-input"
                          style={{ padding: "5px 9px", fontSize: 13, minWidth: 150, opacity: r.keepCategory ? 1 : 0.4 }}
                          value={r.categoryId || ""}
                          onChange={(e) => setCategory(r.id, e.target.value)}
                        >
                          <option value="">— none —</option>
                          {categories.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
                        </select>
                        {r.rejectedCategory && (
                          <div style={{ fontSize: 11, color: "#fbbf24", marginTop: 2 }}>
                            suggested "{r.rejectedCategory}", which does not exist
                          </div>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 12, marginTop: 18, paddingTop: 16, borderTop: "1px solid rgba(255,255,255,0.08)" }}>
              <div style={{ fontSize: 13, color: "rgba(255,255,255,0.45)" }}>
                {changes.length} of {rows.length} will be changed
              </div>
              <div style={{ display: "flex", gap: 10 }}>
                <button className="glass-btn glass-btn-ghost" style={{ padding: "9px 18px" }} onClick={finish}>Cancel</button>
                <button
                  className="glass-btn glass-btn-primary"
                  style={{ padding: "9px 20px", opacity: (!changes.length || applying) ? 0.5 : 1 }}
                  onClick={apply}
                  disabled={!changes.length || applying}
                >
                  {applying ? "Applying…" : `Apply ${changes.length}`}
                </button>
              </div>
            </div>
          </>
        )}

        {state.phase === "loading" && (
          <div style={{ display: "flex", justifyContent: "flex-end", gap: 10, marginTop: 18 }}>
            {jobId && !job?.cancelRequested && (
              <button className="glass-btn glass-btn-ghost" style={{ padding: "9px 18px" }} onClick={stop} title="Stop after the current group and review what is done">Stop</button>
            )}
            <button className="glass-btn glass-btn-primary" style={{ padding: "9px 18px" }} onClick={minimise}>Minimise</button>
          </div>
        )}
        {state.phase === "error" && (
          <div style={{ display: "flex", justifyContent: "flex-end", marginTop: 18 }}>
            <button className="glass-btn glass-btn-ghost" style={{ padding: "9px 18px" }} onClick={finish}>Close</button>
          </div>
        )}
      </div>
    </div>
  );
}

export default function Transactions() {
  const [data, setData] = useState({ transactions: [], total: 0 });
  const [accounts, setAccounts] = useState([]);
  const [categories, setCategories] = useState([]);
  const [modal, setModal] = useState(false);
  const [step, setStep] = useState(0);
  const [form, setForm] = useState(emptyForm);
  const [editing, setEditing] = useState(null);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState("");
  const [selected, setSelected] = useState([]);
  const [bulkBusy, setBulkBusy] = useState(false);
  const [bulkMsg, setBulkMsg] = useState(null);
  const [aiFor, setAiFor] = useState(null);
  // A minimised AI run reopened from the corner pill (/transactions?aiReview=<job>)
  const [aiResume, setAiResume] = useState(null);
  const [searchParams, setSearchParams] = useSearchParams();
  const aiReviewParam = searchParams.get("aiReview");
  useEffect(() => {
    if (!aiReviewParam) return;
    setAiFor(null);
    setAiResume(aiReviewParam);
    // Drop the parameter so a reload does not reopen it
    const next = new URLSearchParams(searchParams);
    next.delete("aiReview");
    setSearchParams(next, { replace: true });
  }, [aiReviewParam]);
  const [filters, setFilters] = useState({
    search: "",
    accountId: searchParams.get("accountId") || "",
    // Deep-linked from the dashboard widgets (category pie, monthly bars, stats…).
    categoryId: searchParams.get("categoryId") || "",
    type: searchParams.get("type") || "",
    from: searchParams.get("from") || "",
    to: searchParams.get("to") || "",
    page: 1,
  });

  const load = useCallback(() => {
    txApi.list({ ...filters, limit: 50 }).then(setData);
  }, [filters]);

  useEffect(() => { load(); }, [load]);
  useEffect(() => {
    accountsApi.list().then(setAccounts);
    catsApi.list().then(setCategories);
  }, []);

  const open = (item = null) => {
    setEditing(item?.id || null);
    setSaveError("");
    setForm(item ? {
      accountId: item.accountId,
      toAccountId: item.toAccountId || "",
      categoryId: item.categoryId || "",
      amount: item.amount,
      description: item.description,
      date: format(new Date(item.date), "yyyy-MM-dd"),
      type: item.type,
      notes: item.notes || "",
    } : {
      ...emptyForm,
      // Remember the account you're viewing: opening "Add" while filtered to one
      // account defaults to it (the "from" account for a transfer too), so you
      // don't reselect it every time.
      accountId: filters.accountId || accounts[0]?.id || "",
    });
    setStep(0);
    setModal(true);
  };

  const save = async () => {
    if (!form.description.trim()) { setSaveError("Description is required"); return; }
    if (!form.amount || Number(form.amount) <= 0) { setSaveError("Enter a valid amount"); return; }
    if (!form.accountId) { setSaveError("Select an account"); return; }
    if (form.type !== "TRANSFER" && accounts.find((a) => a.id === form.accountId)?.type === "INVESTMENT") {
      setSaveError("Investment accounts only take transfers. Record buys and sells under Holdings.");
      return;
    }
    if (form.type === "TRANSFER" && !form.toAccountId) { setSaveError("Select a destination account"); return; }
    if (form.type === "TRANSFER" && form.toAccountId === form.accountId) { setSaveError("From and To accounts must be different"); return; }

    setSaveError("");
    setSaving(true);
    try {
      const payload = { ...form, amount: Number(form.amount), categoryId: form.categoryId || null };
      if (editing) {
        await txApi.update(editing, payload);
      } else {
        await txApi.create(payload);
        // Set up the subscription alongside this payment: the recorded one covers
        // now, the recurring entry schedules the next charge onward.
        if (form.recurring && form.type !== "TRANSFER") {
          await recurringApi.create({
            accountId: form.accountId,
            categoryId: form.categoryId || null,
            amount: Number(form.amount),
            description: form.description,
            type: form.type,
            frequency: form.frequency,
            startDate: nextPeriod(form.date, form.frequency),
            endDate: null,
          });
        }
      }
      setModal(false);
      load();
    } catch (err) {
      setSaveError(err.response?.data?.error || err.message || "Failed to save");
    } finally {
      setSaving(false);
    }
  };

  const remove = async (id) => {
    if (!confirm("Delete this transaction?")) return;
    await txApi.remove(id);
    load();
  };

  // Create a category without leaving the form, so a missing one doesn't send you
  // to the Categories page mid-entry. The new one is selected straight away.
  const NEW_CAT_COLORS = ["#6366f1", "#8b5cf6", "#10b981", "#f59e0b", "#3b82f6", "#ec4899", "#ef4444", "#14b8a6"];
  const addCategory = async () => {
    const name = window.prompt("New category name")?.trim();
    if (!name) return;
    try {
      const created = await catsApi.create({ name, color: NEW_CAT_COLORS[Math.floor(Math.random() * NEW_CAT_COLORS.length)] });
      setCategories(await catsApi.list());
      setForm((f) => ({ ...f, categoryId: created.id }));
    } catch (e) {
      setSaveError(e.response?.data?.error || e.message || "Could not create the category");
    }
  };

  // ── Bulk selection ────────────────────────────────────────────
  // Selection is cleared whenever the visible rows change, so a hidden
  // selection can never be acted on by mistake.
  useEffect(() => { setSelected([]); setBulkMsg(null); }, [data.transactions]);

  const visibleIds = data.transactions.map((t) => t.id);
  const allSelected = visibleIds.length > 0 && visibleIds.every((id) => selected.includes(id));
  const toggleRow = (id) =>
    setSelected((s) => (s.includes(id) ? s.filter((x) => x !== id) : [...s, id]));
  const toggleAll = () => setSelected(allSelected ? [] : visibleIds);

  const runBulk = async (fn, describe) => {
    setBulkBusy(true);
    setBulkMsg(null);
    try {
      const res = await fn();
      setBulkMsg({ text: describe(res) });
      setSelected([]);
      load();
      accountsApi.list().then(setAccounts); // balances changed
    } catch (err) {
      setBulkMsg({ error: true, text: err.response?.data?.error || err.message });
    } finally {
      setBulkBusy(false);
    }
  };

  const bulkDelete = () => {
    if (!confirm(`Delete ${selected.length} transaction${selected.length === 1 ? "" : "s"}? Account balances are corrected. This cannot be undone.`)) return;
    runBulk(
      () => txApi.bulkRemove(selected),
      (r) => `${r.deleted} transaction${r.deleted === 1 ? "" : "s"} deleted`
    );
  };

  const bulkCategory = (categoryId) =>
    runBulk(
      () => txApi.bulkUpdate(selected, { categoryId: categoryId || null }),
      (r) => categoryId
        ? `${r.updated} transaction${r.updated === 1 ? "" : "s"} recategorized`
        : `Category cleared on ${r.updated} transaction${r.updated === 1 ? "" : "s"}`
    );

  const bulkType = (type) =>
    runBulk(
      () => txApi.bulkUpdate(selected, { type }),
      (r) => `${r.updated} changed to ${type.toLowerCase()}`
        + (r.skippedTransfers ? ` — ${r.skippedTransfers} transfer${r.skippedTransfers === 1 ? "" : "s"} left unchanged` : "")
    );

  const allCategories = categories.flatMap((c) => [c, ...(c.children || [])]);
  const isTransfer = form.type === "TRANSFER";
  // An investment account's balance is the value of its holdings, so income and
  // expense on it are meaningless — only transfers in and out, and buys/sells
  // recorded under Holdings. The picked account decides whether the form is
  // blocked; transfers are always fine.
  const selectedAccount = accounts.find((a) => a.id === form.accountId);
  const investmentBlocked = !isTransfer && selectedAccount?.type === "INVESTMENT";

  // ── Add/Edit wizard: one thing per step, so it's clear on a phone what goes
  // where. 0 Type · 1 Amount & date · 2 Account(s) · 3 Details.
  const STEP_TITLES = ["Type", "Amount & date", isTransfer ? "Accounts" : "Account", "Details"];
  const stepValid = (s) => {
    if (s === 1) return form.amount && Number(form.amount) > 0 && !!form.date;
    if (s === 2) {
      if (!form.accountId || investmentBlocked) return false;
      if (isTransfer) return form.toAccountId && form.toAccountId !== form.accountId;
      return true;
    }
    if (s === 3) return !!form.description.trim();
    return true;
  };
  const stepMsg = (s) => {
    if (s === 1) return "Enter an amount above zero and a date";
    if (s === 2) {
      if (!form.accountId) return isTransfer ? "Pick the account the money leaves" : "Pick an account";
      if (investmentBlocked) return "Investment accounts only take transfers — switch above";
      if (isTransfer && !form.toAccountId) return "Pick the account the money goes to";
      if (isTransfer && form.toAccountId === form.accountId) return "From and To must be different accounts";
    }
    if (s === 3) return "Add a short description";
    return "";
  };
  const goNext = () => {
    if (!stepValid(step)) { setSaveError(stepMsg(step)); return; }
    setSaveError("");
    setStep((s) => Math.min(3, s + 1));
  };
  const goBack = () => { setSaveError(""); setStep((s) => Math.max(0, s - 1)); };

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 20 }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
        <div>
          <h1 style={{ fontSize: 26, fontWeight: 700, margin: 0 }}>Transactions</h1>
          <p style={{ color: "rgba(255,255,255,0.45)", margin: "4px 0 0", fontSize: 14 }}>{data.total} transactions</p>
        </div>
        <button className="glass-btn glass-btn-primary" style={{ padding: "10px 20px" }} onClick={() => open()}>+ Add</button>
      </div>

      {/* Filters */}
      <GlassCard style={{ padding: "16px 20px" }}>
        <div style={{ display: "flex", gap: 10, flexWrap: "wrap" }}>
          <input className="glass-input" style={{ padding: "8px 12px", flex: "1 1 180px" }} placeholder="Search…" value={filters.search} onChange={(e) => setFilters({ ...filters, search: e.target.value, page: 1 })} />
          <select className="glass-input" style={{ padding: "8px 12px" }} value={filters.accountId} onChange={(e) => setFilters({ ...filters, accountId: e.target.value, page: 1 })}>
            <option value="">All accounts</option>
            {accounts.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
          </select>
          <select className="glass-input" style={{ padding: "8px 12px" }} value={filters.type} onChange={(e) => setFilters({ ...filters, type: e.target.value, page: 1 })}>
            <option value="">All types</option>
            <option value="INCOME">Income</option>
            <option value="EXPENSE">Expense</option>
            <option value="TRANSFER">Transfer</option>
          </select>
          <select className="glass-input" style={{ padding: "8px 12px" }} value={filters.categoryId} onChange={(e) => setFilters({ ...filters, categoryId: e.target.value, page: 1 })}>
            <option value="">All categories</option>
            <option value="none">Uncategorized</option>
            {allCategories.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </select>
        </div>
        {(filters.from || filters.to) && (
          <div style={{ display: "flex", alignItems: "center", gap: 10, marginTop: 12, fontSize: 13, color: "#c7d2fe" }}>
            <span style={{ background: "rgba(129,140,248,0.18)", border: "1px solid rgba(129,140,248,0.35)", borderRadius: 999, padding: "4px 12px" }}>
              📅 {filters.from ? format(new Date(filters.from), "dd MMM yyyy") : "…"} – {filters.to ? format(new Date(filters.to), "dd MMM yyyy") : "…"}
            </span>
            <button className="glass-btn glass-btn-ghost" style={{ padding: "4px 12px", fontSize: 12 }} onClick={() => setFilters({ ...filters, from: "", to: "", page: 1 })}>
              Clear dates
            </button>
          </div>
        )}
      </GlassCard>

      {/* Bulk action bar */}
      {(selected.length > 0 || bulkMsg) && (
        <GlassCard style={{ padding: "12px 16px" }}>
          {bulkMsg && (
            <div style={{ fontSize: 13, marginBottom: selected.length ? 10 : 0, color: bulkMsg.error ? "#f87171" : "#34d399" }}>
              {bulkMsg.error ? "" : "✓ "}{bulkMsg.text}
            </div>
          )}
          {selected.length > 0 && (
            <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
              <span style={{ fontSize: 14, fontWeight: 600, whiteSpace: "nowrap" }}>
                {selected.length} selected
              </span>
              <button className="glass-btn glass-btn-ghost" style={{ padding: "6px 12px", fontSize: 13 }} onClick={() => setSelected([])} disabled={bulkBusy}>
                Clear
              </button>

              <span style={{ width: 1, height: 22, background: "rgba(255,255,255,0.1)" }} />

              <select
                className="glass-input"
                style={{ padding: "6px 10px", fontSize: 13 }}
                value=""
                disabled={bulkBusy}
                onChange={(e) => { if (e.target.value !== "") bulkCategory(e.target.value === "__none__" ? "" : e.target.value); }}
              >
                <option value="">Set category…</option>
                <option value="__none__">— No category —</option>
                {allCategories.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
              </select>

              <select
                className="glass-input"
                style={{ padding: "6px 10px", fontSize: 13 }}
                value=""
                disabled={bulkBusy}
                onChange={(e) => { if (e.target.value) bulkType(e.target.value); }}
              >
                <option value="">Set type…</option>
                <option value="EXPENSE">Expense</option>
                <option value="INCOME">Income</option>
              </select>

              <button
                className="glass-btn glass-btn-ghost"
                style={{ padding: "6px 14px", fontSize: 13 }}
                onClick={() => setAiFor(selected)}
                disabled={bulkBusy}
                title="Suggest categories and cleaner names using your AI model"
              >
                ✨ Suggest
              </button>

              <button
                className="glass-btn glass-btn-danger"
                style={{ padding: "6px 14px", fontSize: 13, marginLeft: "auto" }}
                onClick={bulkDelete}
                disabled={bulkBusy}
              >
                {bulkBusy ? "Working…" : `Delete ${selected.length}`}
              </button>
            </div>
          )}
        </GlassCard>
      )}

      {(aiFor || aiResume) && (
        <AiReviewModal
          key={aiResume || "new"}
          ids={aiResume ? null : aiFor}
          jobId={aiResume}
          categories={allCategories}
          onClose={() => { setAiFor(null); setAiResume(null); }}
          onApplied={(text) => { setAiFor(null); setAiResume(null); setBulkMsg({ text }); setSelected([]); load(); }}
        />
      )}

      {/* Table */}
      <GlassCard style={{ padding: 0, overflow: "hidden" }}>
        <div className="scroll-x">
        <table style={{ width: "100%", borderCollapse: "collapse", minWidth: 620 }}>
          <thead>
            <tr style={{ borderBottom: "1px solid rgba(255,255,255,0.08)" }}>
              <th style={{ padding: "14px 8px 14px 16px", width: 32 }}>
                <input
                  type="checkbox"
                  checked={allSelected}
                  onChange={toggleAll}
                  title={allSelected ? "Deselect all" : "Select all on this page"}
                  style={{ cursor: "pointer" }}
                />
              </th>
              {["Date", "Description", "Account", "Category", "Type", "Amount", ""].map((h) => (
                <th key={h} style={{ padding: "14px 16px", textAlign: h === "Amount" ? "right" : "left", fontSize: 12, color: "rgba(255,255,255,0.4)", fontWeight: 600, whiteSpace: "nowrap" }}>{h}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {data.transactions.map((t) => (
              <tr
                key={t.id}
                style={{
                  borderBottom: "1px solid rgba(255,255,255,0.04)",
                  background: selected.includes(t.id) ? "rgba(99,102,241,0.12)" : undefined,
                }}
              >
                <td style={{ padding: "12px 8px 12px 16px" }}>
                  <input
                    type="checkbox"
                    checked={selected.includes(t.id)}
                    onChange={() => toggleRow(t.id)}
                    style={{ cursor: "pointer" }}
                  />
                </td>
                <td style={{ padding: "12px 16px", fontSize: 13, color: "rgba(255,255,255,0.5)", whiteSpace: "nowrap" }}>{format(new Date(t.date), "dd MMM yyyy")}</td>
                <td style={{ padding: "12px 16px", fontSize: 14, fontWeight: 500, maxWidth: 200, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{t.description}</td>
                <td style={{ padding: "12px 16px", fontSize: 13, color: "rgba(255,255,255,0.5)" }}>
                  {t.type === "TRANSFER" && t.toAccount
                    ? <span>{t.account?.name} <span style={{ color: "rgba(255,255,255,0.3)" }}>→</span> {t.toAccount.name}</span>
                    : t.account?.name}
                </td>
                <td style={{ padding: "12px 16px" }}>
                  {t.category && (
                    <span style={{ background: `${t.category.color}22`, color: t.category.color, border: `1px solid ${t.category.color}44`, padding: "2px 10px", borderRadius: 999, fontSize: 12, fontWeight: 500 }}>
                      {t.category.name}
                    </span>
                  )}
                </td>
                <td style={{ padding: "12px 16px" }}>
                  <span className={`badge badge-${t.type.toLowerCase()}`}>{t.type}</span>
                </td>
                <td style={{ padding: "12px 16px", textAlign: "right", fontWeight: 700, fontSize: 15 }} className={t.type === "INCOME" ? "amount-income" : t.type === "EXPENSE" ? "amount-expense" : "amount-neutral"}>
                  {t.type === "EXPENSE" ? "-" : t.type === "INCOME" ? "+" : ""}{fmt(Number(t.amount))}
                </td>
                <td style={{ padding: "12px 16px", whiteSpace: "nowrap" }}>
                  <button className="glass-btn glass-btn-ghost" style={{ padding: "4px 10px", fontSize: 12, marginRight: 6 }} onClick={() => open(t)}>Edit</button>
                  <button className="glass-btn glass-btn-danger" style={{ padding: "4px 10px", fontSize: 12 }} onClick={() => remove(t.id)}>Del</button>
                </td>
              </tr>
            ))}
            {data.transactions.length === 0 && (
              <tr><td colSpan={8} style={{ padding: "60px 16px", textAlign: "center", color: "rgba(255,255,255,0.25)", fontSize: 14 }}>No transactions found</td></tr>
            )}
            {/* Opening balance set via "Set balance". With a checkpoint date it
                is a dated anchor (transactions before it are already included);
                without one it is the legacy pre-history opening amount. Shown as
                the oldest entry when viewing one account's last page. */}
            {data.openingBalance != null && filters.accountId && filters.page * 50 >= data.total && (
              <tr style={{ borderTop: "1px solid rgba(255,255,255,0.1)", background: "rgba(129,140,248,0.06)" }}>
                <td style={{ padding: "12px 16px" }} />
                <td style={{ padding: "12px 16px", fontSize: 13, color: "rgba(255,255,255,0.5)", whiteSpace: "nowrap" }}>
                  {data.openingBalanceDate ? format(new Date(data.openingBalanceDate), "dd MMM yyyy") : "—"}
                </td>
                <td style={{ padding: "12px 16px", fontSize: 14, color: "#c7d2fe" }} colSpan={4}>
                  {data.openingBalanceDate ? "Balance set" : "Opening balance"}
                  <span style={{ color: "rgba(255,255,255,0.35)" }}>
                    {data.openingBalanceDate
                      ? " · earlier transactions are already included in this"
                      : " · before recorded history"}
                  </span>
                </td>
                <td style={{ padding: "12px 16px", textAlign: "right", fontWeight: 700, fontSize: 15 }} className={data.openingBalance >= 0 ? "amount-income" : "amount-expense"}>
                  {data.openingBalance >= 0 ? "+" : "-"}{fmt(Math.abs(data.openingBalance))}
                </td>
                <td style={{ padding: "12px 16px" }} />
              </tr>
            )}
          </tbody>
        </table>
        </div>
      </GlassCard>

      {/* Pagination */}
      {data.total > 50 && (
        <div style={{ display: "flex", gap: 8, justifyContent: "center" }}>
          <button className="glass-btn glass-btn-ghost" style={{ padding: "8px 16px" }} disabled={filters.page === 1} onClick={() => setFilters({ ...filters, page: filters.page - 1 })}>← Prev</button>
          <span style={{ padding: "8px 16px", color: "rgba(255,255,255,0.5)", fontSize: 13 }}>Page {filters.page}</span>
          <button className="glass-btn glass-btn-ghost" style={{ padding: "8px 16px" }} disabled={filters.page * 50 >= data.total} onClick={() => setFilters({ ...filters, page: filters.page + 1 })}>Next →</button>
        </div>
      )}

      {/* Modal */}
      {modal && (
        <div className="modal-overlay" onClick={(e) => e.target === e.currentTarget && setModal(false)}>
          <div className="tx-wizard glass-strong">
            {/* Header: title, progress, close */}
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12, marginBottom: 6 }}>
              <div>
                <div style={{ fontSize: 12, color: "rgba(255,255,255,0.4)", fontWeight: 600 }}>
                  {editing ? "Edit" : "Add"} transaction · step {step + 1} of 4
                </div>
                <h2 style={{ margin: "2px 0 0", fontSize: 19, fontWeight: 700 }}>{STEP_TITLES[step]}</h2>
              </div>
              <button onClick={() => setModal(false)} aria-label="Close" style={{ background: "none", border: "none", color: "rgba(255,255,255,0.4)", fontSize: 24, cursor: "pointer", lineHeight: 1, padding: 4 }}>×</button>
            </div>

            {/* Progress dots */}
            <div style={{ display: "flex", gap: 6, marginBottom: 20 }}>
              {[0, 1, 2, 3].map((i) => (
                <div key={i} onClick={() => i < step && setStep(i)}
                  style={{ flex: 1, height: 4, borderRadius: 4, cursor: i < step ? "pointer" : "default",
                    background: i <= step ? "linear-gradient(90deg, rgba(129,140,248,0.9), rgba(167,139,250,0.9))" : "rgba(255,255,255,0.1)" }} />
              ))}
            </div>

            {/* Step body */}
            <div className="tx-wizard-body">
              {/* Step 0 — Type */}
              {step === 0 && (
                <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
                  {[
                    ["EXPENSE", "Expense", "Money going out", "#f87171", "rgba(248,113,113,0.15)"],
                    ["INCOME", "Income", "Money coming in", "#34d399", "rgba(52,211,153,0.12)"],
                    ["TRANSFER", "Transfer", "Between your own accounts", "#94a3b8", "rgba(148,163,184,0.15)"],
                  ].map(([t, label, desc, color, bg]) => {
                    const active = form.type === t;
                    return (
                      <button key={t} type="button" onClick={() => setForm({ ...form, type: t, toAccountId: "" })}
                        style={{ textAlign: "left", padding: "16px 18px", borderRadius: 14, cursor: "pointer",
                          border: `1px solid ${active ? color : "rgba(255,255,255,0.1)"}`,
                          background: active ? bg : "rgba(255,255,255,0.03)" }}>
                        <div style={{ fontSize: 16, fontWeight: 700, color: active ? color : "#e2e8f0" }}>{label}</div>
                        <div style={{ fontSize: 13, color: "rgba(255,255,255,0.45)", marginTop: 2 }}>{desc}</div>
                      </button>
                    );
                  })}
                </div>
              )}

              {/* Step 1 — Amount & date */}
              {step === 1 && (
                <div style={{ display: "flex", flexDirection: "column", gap: 18 }}>
                  <label style={labelStyle}>
                    Amount
                    <input className="glass-input" autoFocus type="number" inputMode="decimal" min="0" step="0.01" placeholder="0.00"
                      style={{ ...fieldStyle, marginTop: 6, fontSize: 30, fontWeight: 700, padding: "14px 16px", textAlign: "center" }}
                      value={form.amount} onChange={(e) => setForm({ ...form, amount: e.target.value })}
                      onKeyDown={(e) => { if (e.key === "Enter") goNext(); }} />
                  </label>
                  <label style={labelStyle}>
                    Date
                    <input className="glass-input" type="date" style={{ ...fieldStyle, marginTop: 6 }}
                      value={form.date} onChange={(e) => setForm({ ...form, date: e.target.value })} />
                  </label>
                </div>
              )}

              {/* Step 2 — Account(s) */}
              {step === 2 && (
                <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
                  {isTransfer ? (
                    <>
                      <label style={labelStyle}>
                        From account <span style={{ color: "rgba(255,255,255,0.35)", fontWeight: 400 }}>— money leaves here</span>
                        <select className="glass-input" style={{ ...fieldStyle, marginTop: 6 }} value={form.accountId} onChange={(e) => setForm({ ...form, accountId: e.target.value })}>
                          <option value="">Select…</option>
                          {accounts.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
                        </select>
                      </label>
                      <div style={{ textAlign: "center", color: "rgba(255,255,255,0.3)", fontSize: 20 }}>↓</div>
                      <label style={labelStyle}>
                        To account <span style={{ color: "rgba(255,255,255,0.35)", fontWeight: 400 }}>— money arrives here</span>
                        <select className="glass-input" style={{ ...fieldStyle, marginTop: 6 }} value={form.toAccountId} onChange={(e) => setForm({ ...form, toAccountId: e.target.value })}>
                          <option value="">Select…</option>
                          {accounts.filter((a) => a.id !== form.accountId).map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
                        </select>
                      </label>
                    </>
                  ) : (
                    <label style={labelStyle}>
                      Account
                      <select className="glass-input" style={{ ...fieldStyle, marginTop: 6 }} value={form.accountId} onChange={(e) => setForm({ ...form, accountId: e.target.value })}>
                        <option value="">Select account…</option>
                        {accounts.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
                      </select>
                    </label>
                  )}

                  {investmentBlocked && (
                    <div style={{ padding: "12px 14px", borderRadius: 10, background: "rgba(129,140,248,0.1)", border: "1px solid rgba(129,140,248,0.3)", fontSize: 13, color: "#c7d2fe", lineHeight: 1.5 }}>
                      <strong>{selectedAccount.name}</strong> is an investment account — it only records transfers in and out. Buy and sell under <strong>Holdings</strong>.
                      <button type="button" className="glass-btn glass-btn-ghost" style={{ padding: "5px 12px", fontSize: 12, marginTop: 8, display: "block" }}
                        onClick={() => setForm({ ...form, type: "TRANSFER", toAccountId: "" })}>
                        Switch to transfer
                      </button>
                    </div>
                  )}
                </div>
              )}

              {/* Step 3 — Details */}
              {step === 3 && (
                <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
                  <label style={labelStyle}>
                    Description
                    <input className="glass-input" autoFocus style={{ ...fieldStyle, marginTop: 6 }} placeholder="What was this for?"
                      value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} />
                  </label>

                  {!isTransfer && (
                    <label style={labelStyle}>
                      Category
                      <div style={{ display: "flex", gap: 8, marginTop: 6 }}>
                        <select className="glass-input" style={{ ...fieldStyle, marginTop: 0, flex: 1 }} value={form.categoryId} onChange={(e) => setForm({ ...form, categoryId: e.target.value })}>
                          <option value="">No category</option>
                          {allCategories.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
                        </select>
                        <button type="button" className="glass-btn glass-btn-ghost" style={{ padding: "0 14px", whiteSpace: "nowrap" }} onClick={addCategory} title="Create a new category">
                          + New
                        </button>
                      </div>
                    </label>
                  )}

                  {!isTransfer && !editing && (
                    <div style={{ padding: "12px 14px", borderRadius: 10, background: "rgba(255,255,255,0.03)", border: "1px solid rgba(255,255,255,0.08)" }}>
                      <label style={{ display: "flex", alignItems: "center", gap: 10, cursor: "pointer", fontSize: 14 }}>
                        <input type="checkbox" checked={form.recurring} onChange={(e) => setForm({ ...form, recurring: e.target.checked })} style={{ cursor: "pointer", width: 16, height: 16 }} />
                        <span>Make this a subscription <span style={{ color: "rgba(255,255,255,0.4)" }}>— repeats automatically</span></span>
                      </label>
                      {form.recurring && (
                        <div style={{ marginTop: 12 }}>
                          <label style={{ ...labelStyle, marginBottom: 0 }}>
                            Repeats
                            <select className="glass-input" style={{ ...fieldStyle, marginTop: 6 }} value={form.frequency} onChange={(e) => setForm({ ...form, frequency: e.target.value })}>
                              {FREQUENCIES.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
                            </select>
                          </label>
                          <div style={{ fontSize: 11, color: "rgba(255,255,255,0.4)", marginTop: 6, lineHeight: 1.5 }}>
                            Recorded now; the next is scheduled for {format(new Date(nextPeriod(form.date, form.frequency)), "dd MMM yyyy")}. Manage it under Recurring.
                          </div>
                        </div>
                      )}
                    </div>
                  )}

                  <label style={labelStyle}>
                    Notes <span style={{ color: "rgba(255,255,255,0.3)", fontWeight: 400 }}>(optional)</span>
                    <textarea className="glass-input" style={{ ...fieldStyle, marginTop: 6, resize: "vertical", minHeight: 56 }} placeholder="Any extra details…" value={form.notes} onChange={(e) => setForm({ ...form, notes: e.target.value })} />
                  </label>
                </div>
              )}
            </div>

            {saveError && (
              <div style={{ marginTop: 14, padding: "10px 14px", borderRadius: 8, background: "rgba(239,68,68,0.15)", border: "1px solid rgba(239,68,68,0.3)", color: "#fca5a5", fontSize: 13 }}>
                {saveError}
              </div>
            )}

            {/* Footer nav */}
            <div style={{ display: "flex", gap: 10, marginTop: 18, alignItems: "center" }}>
              <button className="glass-btn glass-btn-ghost" style={{ padding: "12px 20px" }}
                onClick={() => (step === 0 ? setModal(false) : goBack())}>
                {step === 0 ? "Cancel" : "← Back"}
              </button>
              <div style={{ flex: 1 }} />
              {step < 3 ? (
                <button className="glass-btn glass-btn-primary" style={{ padding: "12px 26px", opacity: stepValid(step) ? 1 : 0.5 }} onClick={goNext}>
                  Next →
                </button>
              ) : (
                <button className="glass-btn glass-btn-primary" style={{ padding: "12px 26px", opacity: (saving || !stepValid(3)) ? 0.6 : 1 }} onClick={save} disabled={saving || !stepValid(3)}>
                  {saving ? "Saving…" : editing ? "Save changes" : "Add transaction"}
                </button>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
