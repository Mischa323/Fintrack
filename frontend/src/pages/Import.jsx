import { useState, useEffect, useRef } from "react";
import { importApi, backup as backupApi, accounts as accountsApi, config as configApi } from "../api/client";
import GlassCard from "../components/GlassCard";

const STEPS_MAYBE = ["Source", "Accounts", "Transactions"];
const STEPS_FINTRACK = ["Source", "Restore"];
const STEPS_ABN = ["Source", "Statement"];

// Where a new import starts: the previous import's choices (remembered after
// every import) or the user's own defaults (Settings → Import). Transfer
// handling falls back to the server-wide default. A Maybe account mapping is
// always remembered, since it is matching data rather than a preference.
function startingChoices(cfg) {
  const p = cfg?.importPrefs || { useLast: true, last: {}, defaults: {} };
  const src = (p.useLast ? p.last : p.defaults) || {};
  return {
    useLast: p.useLast !== false,
    abnAccountId: src.abnAccountId || null,
    transferMode: (p.useLast && p.last?.transferMode) || cfg?.transferDetection || "confirm",
    maybeMapping: p.last?.maybeMapping || {},
  };
}

function StepIndicator({ steps, current }) {
  return (
    <div style={{ display: "flex", alignItems: "center", gap: 0, marginBottom: 32 }}>
      {steps.map((label, i) => {
        const done = i < current;
        const active = i === current;
        return (
          <div key={label} style={{ display: "flex", alignItems: "center", flex: i < steps.length - 1 ? 1 : undefined }}>
            <div style={{ display: "flex", flexDirection: "column", alignItems: "center", gap: 6 }}>
              <div style={{
                width: 32, height: 32, borderRadius: "50%", display: "flex", alignItems: "center", justifyContent: "center",
                fontSize: 13, fontWeight: 700,
                background: done ? "#34d399" : active ? "#818cf8" : "rgba(255,255,255,0.08)",
                color: done || active ? "#0f172a" : "rgba(255,255,255,0.35)",
                border: active ? "2px solid #818cf8" : "none",
                transition: "all 0.2s",
              }}>
                {done ? "✓" : i + 1}
              </div>
              <div style={{ fontSize: 11, color: active ? "#c7d2fe" : done ? "#6ee7b7" : "rgba(255,255,255,0.3)", whiteSpace: "nowrap" }}>
                {label}
              </div>
            </div>
            {i < steps.length - 1 && (
              <div style={{ flex: 1, height: 2, background: done ? "#34d399" : "rgba(255,255,255,0.08)", marginBottom: 18, transition: "background 0.3s" }} />
            )}
          </div>
        );
      })}
    </div>
  );
}

function FileDropzone({ fileRef, file, onFile, accept = ".csv", label = "Drop your file here" }) {
  return (
    <div>
      <div
        onClick={() => fileRef.current.click()}
        onDragOver={(e) => e.preventDefault()}
        onDrop={(e) => { e.preventDefault(); const f = e.dataTransfer.files[0]; if (f) onFile(f); }}
        style={{
          border: `2px dashed ${file ? "rgba(129,140,248,0.5)" : "rgba(255,255,255,0.15)"}`,
          borderRadius: 14, padding: "28px 20px", textAlign: "center", cursor: "pointer",
          background: file ? "rgba(99,102,241,0.07)" : undefined,
          transition: "all 0.2s",
        }}
      >
        {file ? (
          <div>
            <div style={{ fontSize: 28, marginBottom: 6 }}>📄</div>
            <div style={{ fontWeight: 600, fontSize: 14 }}>{file.name}</div>
            <div style={{ fontSize: 12, color: "rgba(255,255,255,0.4)", marginTop: 2 }}>{(file.size / 1024).toFixed(1)} KB — click to change</div>
          </div>
        ) : (
          <div>
            <div style={{ fontSize: 28, marginBottom: 6 }}>⇪</div>
            <div style={{ fontWeight: 500 }}>{label}</div>
            <div style={{ fontSize: 13, color: "rgba(255,255,255,0.4)", marginTop: 4 }}>or click to browse</div>
          </div>
        )}
      </div>
      <input ref={fileRef} type="file" accept={accept} style={{ display: "none" }} onChange={(e) => onFile(e.target.files[0])} />
    </div>
  );
}

// Multi-file variant: ABN AMRO exports one file per day, so statements arrive
// in batches of dozens.
function MultiFileDropzone({ fileRef, files, onFiles, accept = ".xml", label = "Drop your files here" }) {
  const total = files.reduce((sum, f) => sum + f.size, 0);
  return (
    <div>
      <div
        onClick={() => fileRef.current.click()}
        onDragOver={(e) => e.preventDefault()}
        onDrop={(e) => { e.preventDefault(); const f = [...e.dataTransfer.files]; if (f.length) onFiles(f); }}
        style={{
          border: `2px dashed ${files.length ? "rgba(129,140,248,0.5)" : "rgba(255,255,255,0.15)"}`,
          borderRadius: 14, padding: "24px 20px", textAlign: "center", cursor: "pointer",
          background: files.length ? "rgba(99,102,241,0.07)" : undefined,
          transition: "all 0.2s",
        }}
      >
        {files.length ? (
          <div>
            <div style={{ fontSize: 28, marginBottom: 6 }}>🗂</div>
            <div style={{ fontWeight: 600, fontSize: 14 }}>
              {files.length} file{files.length !== 1 ? "s" : ""} selected
            </div>
            <div style={{ fontSize: 12, color: "rgba(255,255,255,0.4)", marginTop: 2 }}>
              {(total / 1024).toFixed(0)} KB total — click to change
            </div>
          </div>
        ) : (
          <div>
            <div style={{ fontSize: 28, marginBottom: 6 }}>⇪</div>
            <div style={{ fontWeight: 500 }}>{label}</div>
            <div style={{ fontSize: 13, color: "rgba(255,255,255,0.4)", marginTop: 4 }}>
              or click to browse — you can select many at once
            </div>
          </div>
        )}
      </div>
      <input
        ref={fileRef} type="file" accept={accept} multiple style={{ display: "none" }}
        onChange={(e) => onFiles([...e.target.files])}
      />
    </div>
  );
}

function ResultBanner({ result, onDismiss }) {
  if (!result) return null;
  const isError = result.error;
  return (
    <div style={{
      borderRadius: 12, padding: "14px 18px", fontSize: 14,
      background: isError ? "rgba(239,68,68,0.12)" : "rgba(52,211,153,0.12)",
      border: `1px solid ${isError ? "rgba(239,68,68,0.3)" : "rgba(52,211,153,0.3)"}`,
      display: "flex", alignItems: "flex-start", justifyContent: "space-between", gap: 12,
    }}>
      <div style={{ color: isError ? "#f87171" : "#34d399" }}>{result.message}</div>
      {onDismiss && <button onClick={onDismiss} style={{ background: "none", border: "none", color: "rgba(255,255,255,0.3)", cursor: "pointer", padding: 0, fontSize: 16 }}>×</button>}
    </div>
  );
}

// ── Step 1: choose source ────────────────────────────────────────────────────
function StepSource({ onChoose, done, onDismissDone }) {
  const [accounts, setAccounts] = useState([]);
  const [accountId, setAccountId] = useState("");
  const [clearing, setClearing] = useState(false);
  const [clearResult, setClearResult] = useState(null);
  const [showClear, setShowClear] = useState(false);
  const [clearSource, setClearSource] = useState("");

  useEffect(() => {
    accountsApi.list().then((a) => { setAccounts(a); if (a[0]) setAccountId(a[0].id); });
  }, []);

  const handleClear = async () => {
    if (!accountId) return;
    if (!window.confirm("Delete all imported transactions for this account?")) return;
    setClearing(true);
    setClearResult(null);
    try {
      const res = await importApi.clear(accountId, clearSource || undefined);
      setClearResult(`✓ ${res.deleted} imported transactions removed`);
    } catch (e) {
      setClearResult("Error: " + (e.response?.data?.error || e.message));
    } finally {
      setClearing(false);
    }
  };

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 20 }}>
      {done && (
        <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
          <ResultBanner result={done} onDismiss={onDismissDone} />
          {done.perAccount?.length > 0 && (
            <div style={{ fontSize: 13, color: "rgba(255,255,255,0.5)", display: "flex", flexDirection: "column", gap: 4 }}>
              {done.perAccount.map((p) => (
                <div key={p.name || "unnamed"}>{p.name || "unnamed"}: {p.imported} imported{p.skipped ? `, ${p.skipped} skipped` : ""}</div>
              ))}
            </div>
          )}
          {done.candidates?.length > 0 && <TransferCandidates candidates={done.candidates} />}
          <UnlinkedIbans items={done.unlinked} />
        </div>
      )}
      <div style={{ fontSize: 15, color: "rgba(255,255,255,0.55)" }}>{done ? "Import something else:" : "Choose where you want to import data from."}</div>
      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 14 }}>
        {[
          {
            id: "maybe",
            icon: "◈",
            title: "Maybe Finance",
            desc: "Import from a Maybe Finance export ZIP. Brings in your accounts, balances and full transaction history.",
            badge: "CSV",
          },
          {
            id: "abn",
            icon: "🏦",
            title: "ABN AMRO",
            desc: "Import a CAMT.053 statement downloaded from ABN AMRO internet banking. Keeps counterparty details and skips duplicates.",
            badge: "CAMT.053",
          },
          {
            id: "fintrack",
            icon: "🗄",
            title: "FinTrack Backup",
            desc: "Restore a full database backup made by FinTrack. Replaces all current data with the backup.",
            badge: ".db",
            warn: true,
          },
        ].map((s) => (
          <GlassCard
            key={s.id}
            onClick={() => onChoose(s.id)}
            style={{ cursor: "pointer", transition: "border-color 0.15s" }}
          >
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", marginBottom: 12 }}>
              <div style={{ fontSize: 28 }}>{s.icon}</div>
              <span style={{
                fontSize: 11, padding: "2px 8px", borderRadius: 20, fontWeight: 600,
                background: s.warn ? "rgba(248,113,113,0.15)" : "rgba(99,102,241,0.2)",
                color: s.warn ? "#f87171" : "#818cf8",
              }}>{s.badge}</span>
            </div>
            <div style={{ fontWeight: 700, fontSize: 15, marginBottom: 6 }}>{s.title}</div>
            <div style={{ fontSize: 13, color: "rgba(255,255,255,0.45)", lineHeight: 1.6 }}>{s.desc}</div>
          </GlassCard>
        ))}
      </div>

      {/* Clear imported data */}
      <div style={{ borderTop: "1px solid rgba(255,255,255,0.07)", paddingTop: 16 }}>
        <button
          onClick={() => { setShowClear((v) => !v); setClearResult(null); }}
          style={{ background: "none", border: "none", color: "rgba(248,113,113,0.7)", fontSize: 13, cursor: "pointer", padding: 0, display: "flex", alignItems: "center", gap: 6 }}
        >
          <span style={{ fontSize: 16 }}>⚠</span> Clear imported data {showClear ? "▲" : "▼"}
        </button>
        {showClear && (
          <div style={{ marginTop: 12, display: "flex", flexDirection: "column", gap: 10 }}>
            <div style={{ fontSize: 13, color: "rgba(255,255,255,0.4)" }}>
              Deletes imported transactions for the selected account, and recalculates its balance.
              Manually entered transactions are never touched.
            </div>
            <div style={{ display: "flex", gap: 10, flexWrap: "wrap" }}>
              <select
                className="glass-input"
                style={{ flex: "1 1 160px", padding: "9px 12px" }}
                value={accountId}
                onChange={(e) => setAccountId(e.target.value)}
              >
                {accounts.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
              </select>
              <select
                className="glass-input"
                style={{ flex: "0 1 170px", padding: "9px 12px" }}
                value={clearSource}
                onChange={(e) => setClearSource(e.target.value)}
              >
                <option value="">Every import</option>
                <option value="maybe">Maybe Finance only</option>
                <option value="camt053">ABN AMRO only</option>
                <option value="generic">Generic CSV only</option>
              </select>
              <button
                className="glass-btn"
                style={{ padding: "9px 16px", color: "#f87171", borderColor: "rgba(248,113,113,0.3)", opacity: (!accountId || clearing) ? 0.5 : 1 }}
                onClick={handleClear}
                disabled={!accountId || clearing}
              >
                {clearing ? "Clearing…" : "Clear Import"}
              </button>
            </div>
            {clearResult && (
              <div style={{ fontSize: 13, color: clearResult.startsWith("Error") ? "#f87171" : "#34d399" }}>{clearResult}</div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

// ── Maybe step 2: accounts.csv ───────────────────────────────────────────────
function StepMaybeAccounts({ onDone, onBack }) {
  const [file, setFile] = useState(null);
  const [loading, setLoading] = useState(false);
  const [result, setResult] = useState(null);
  const fileRef = useRef();

  const handle = async () => {
    if (!file) return;
    setLoading(true);
    setResult(null);
    try {
      const res = await importApi.maybeAccounts(file);
      const names = res.accounts.map((a) => `${a.name} (€${Number(a.balance).toFixed(2)})`).join(", ");
      setResult({ message: `✓ ${res.accounts.length} account${res.accounts.length !== 1 ? "s" : ""} synced: ${names}` });
    } catch (e) {
      setResult({ error: true, message: e.response?.data?.error || e.message });
    } finally {
      setLoading(false);
    }
  };

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 20 }}>
      <div>
        <div style={{ fontWeight: 700, fontSize: 17, marginBottom: 6 }}>Import accounts.csv</div>
        <div style={{ fontSize: 14, color: "rgba(255,255,255,0.5)", lineHeight: 1.7 }}>
          Upload the <code>accounts.csv</code> from your Maybe Finance export ZIP. This creates your accounts in FinTrack and sets their correct current balances.
        </div>
      </div>

      <FileDropzone fileRef={fileRef} file={file} onFile={setFile} label="Drop accounts.csv here" />
      <ResultBanner result={result} onDismiss={() => setResult(null)} />

      <div style={{ display: "flex", gap: 10 }}>
        <button className="glass-btn" style={{ padding: "11px 20px" }} onClick={onBack}>← Back</button>
        <button
          className="glass-btn glass-btn-primary"
          style={{ flex: 1, padding: "11px 20px", opacity: (!file || loading) ? 0.5 : 1 }}
          onClick={handle}
          disabled={!file || loading}
        >
          {loading ? "Importing…" : "Import Accounts"}
        </button>
        <button
          className="glass-btn"
          style={{ padding: "11px 20px", opacity: !result || result.error ? 0.5 : 1 }}
          onClick={onDone}
          disabled={!result || result.error}
        >
          Next →
        </button>
      </div>
      {!result && (
        <button onClick={onDone} style={{ background: "none", border: "none", color: "rgba(255,255,255,0.3)", fontSize: 13, cursor: "pointer", padding: 0, textAlign: "left" }}>
          Skip this step (accounts already set up)
        </button>
      )}
    </div>
  );
}

// ── Maybe step 3: transactions.csv ───────────────────────────────────────────
// A Maybe export contains every account in one file, so the file is inspected
// first and each account it names is mapped to a FinTrack account.
function StepMaybeTransactions({ onBack, cfg, onImported }) {
  const [accounts, setAccounts] = useState([]);
  const [file, setFile] = useState(null);
  const [preview, setPreview] = useState(null);
  const [mapping, setMapping] = useState({});
  const [inspecting, setInspecting] = useState(false);
  const [loading, setLoading] = useState(false);
  const [clearing, setClearing] = useState(false);
  const [result, setResult] = useState(null);
  const [remembered, setRemembered] = useState({});
  const fileRef = useRef();

  useEffect(() => { accountsApi.list().then(setAccounts); }, []);

  const handleFile = async (f) => {
    setFile(f);
    setPreview(null);
    setMapping({});
    setResult(null);
    if (!f) return;
    setInspecting(true);
    try {
      const info = await importApi.maybeInspect(f);
      setPreview(info);
      // Pre-fill with the mapping remembered from an earlier import, then with
      // whatever matched by name; the rest is left for the user
      const saved = startingChoices(cfg).maybeMapping;
      const known = new Set(accounts.map((a) => a.id));
      const initial = {};
      const fromMemory = {};
      for (const g of info.groups) {
        const key = g.name || "__fallback__";
        if (saved[key] && known.has(saved[key])) { initial[key] = saved[key]; fromMemory[key] = true; }
        else if (g.name && g.matchedAccount) initial[g.name] = g.matchedAccount.id;
      }
      setMapping(initial);
      setRemembered(fromMemory);
    } catch (e) {
      setResult({ error: true, message: e.response?.data?.error || e.message });
    } finally {
      setInspecting(false);
    }
  };

  const named = (preview?.groups || []).filter((g) => g.name);
  const unnamed = (preview?.groups || []).find((g) => !g.name);
  const unmapped = named.filter((g) => !mapping[g.name]);

  const handleImport = async () => {
    if (!file) return;
    setLoading(true);
    setResult(null);
    try {
      // Rows without an account name fall back to the account chosen for them
      const res = await importApi.maybe(mapping.__fallback__ || null, file, mapping);
      const lines = [`✓ Maybe Finance: ${res.imported} transactions imported`];
      if (res.skipped) lines.push(`${res.skipped} skipped`);
      // Remember which FinTrack account each Maybe account went to
      configApi.importPrefs({ last: { maybeMapping: mapping } }).catch(() => {});
      onImported({ message: lines.join(", "), perAccount: res.perAccount, errors: res.errors });
    } catch (e) {
      setResult({ error: true, message: e.response?.data?.error || e.message });
    } finally {
      setLoading(false);
    }
  };

  const handleClear = async () => {
    const target = mapping.__fallback__ || Object.values(mapping)[0];
    if (!target) return;
    if (!window.confirm("Delete all Maybe Finance imported transactions for that account?")) return;
    setClearing(true);
    setResult(null);
    try {
      const res = await importApi.clear(target, "maybe");
      setResult({ message: `✓ ${res.deleted} imported transactions cleared` });
    } catch (e) {
      setResult({ error: true, message: e.response?.data?.error || e.message });
    } finally {
      setClearing(false);
    }
  };

  const accountPicker = (value, onChange, placeholder) => (
    <select
      className="glass-input"
      style={{ padding: "7px 10px", fontSize: 13, minWidth: 190 }}
      value={value || ""}
      onChange={(e) => onChange(e.target.value)}
    >
      <option value="">{placeholder}</option>
      {accounts.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
    </select>
  );

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 20 }}>
      <div>
        <div style={{ fontWeight: 700, fontSize: 17, marginBottom: 6 }}>Import transactions.csv</div>
        <div style={{ fontSize: 14, color: "rgba(255,255,255,0.5)", lineHeight: 1.7 }}>
          Upload the <code>transactions.csv</code> from your Maybe Finance export. The file covers
          all your accounts at once, so each one is matched to a FinTrack account below.
        </div>
      </div>

      <FileDropzone fileRef={fileRef} file={file} onFile={handleFile} label="Drop transactions.csv here" />

      {inspecting && <div style={{ fontSize: 13, color: "rgba(255,255,255,0.4)" }}>Reading file…</div>}

      {preview && (
        <div style={{
          borderRadius: 12, padding: "14px 18px",
          background: "rgba(99,102,241,0.08)", border: "1px solid rgba(129,140,248,0.25)",
        }}>
          <div style={{ fontWeight: 600, color: "#c7d2fe", marginBottom: 2 }}>
            {preview.total} transactions across {named.length} account{named.length !== 1 ? "s" : ""}
          </div>
          <div style={{ fontSize: 13, color: "rgba(255,255,255,0.5)", marginBottom: 12, lineHeight: 1.6 }}>
            Accounts matched by name are filled in already. Leave one blank to skip those rows.
          </div>

          <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
            {named.map((g) => (
              <div key={g.name} style={{
                display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12,
                padding: "8px 12px", borderRadius: 9, background: "rgba(255,255,255,0.04)", fontSize: 13,
              }}>
                <div style={{ minWidth: 0 }}>
                  <div style={{ fontWeight: 600, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{g.name}</div>
                  <div style={{ color: "rgba(255,255,255,0.4)" }}>
                    {g.count} transaction{g.count !== 1 ? "s" : ""}
                    {remembered[g.name]
                      ? <span style={{ color: "#6ee7b7" }}> · as last time</span>
                      : g.matchedAccount && <span style={{ color: "#6ee7b7" }}> · matched by name</span>}
                  </div>
                </div>
                {accountPicker(
                  mapping[g.name],
                  (v) => setMapping((m) => ({ ...m, [g.name]: v })),
                  "Skip these"
                )}
              </div>
            ))}

            {unnamed && (
              <div style={{
                display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12,
                padding: "8px 12px", borderRadius: 9, background: "rgba(255,255,255,0.04)", fontSize: 13,
              }}>
                <div>
                  <div style={{ fontWeight: 600 }}>No account named</div>
                  <div style={{ color: "rgba(255,255,255,0.4)" }}>{unnamed.count} transaction{unnamed.count !== 1 ? "s" : ""}</div>
                </div>
                {accountPicker(
                  mapping.__fallback__,
                  (v) => setMapping((m) => ({ ...m, __fallback__: v })),
                  "Skip these"
                )}
              </div>
            )}
          </div>

          {unmapped.length > 0 && (
            <div style={{ marginTop: 10, fontSize: 13, color: "#fbbf24" }}>
              {unmapped.length} account{unmapped.length !== 1 ? "s" : ""} not mapped — those transactions will be skipped.
            </div>
          )}
        </div>
      )}

      <ResultBanner result={result} onDismiss={() => setResult(null)} />

      {result?.perAccount?.length > 0 && (
        <div style={{ fontSize: 13, color: "rgba(255,255,255,0.5)", display: "flex", flexDirection: "column", gap: 4 }}>
          {result.perAccount.map((p) => (
            <div key={p.name || "unnamed"}>
              {p.name || "unnamed"}: {p.imported} imported{p.skipped ? `, ${p.skipped} skipped` : ""}
            </div>
          ))}
        </div>
      )}

      <div style={{ display: "flex", gap: 10 }}>
        <button className="glass-btn" style={{ padding: "11px 20px" }} onClick={onBack}>← Back</button>
        <button
          className="glass-btn glass-btn-primary"
          style={{ flex: 1, padding: "11px 20px", opacity: (!file || loading || inspecting) ? 0.5 : 1 }}
          onClick={handleImport}
          disabled={!file || loading || inspecting}
        >
          {loading ? "Importing…" : "Import Transactions"}
        </button>
        <button
          className="glass-btn"
          style={{ padding: "11px 20px", opacity: clearing ? 0.5 : 1, color: "#f87171", borderColor: "rgba(248,113,113,0.25)" }}
          onClick={handleClear}
          disabled={clearing}
          title="Remove previously imported Maybe Finance transactions"
        >
          {clearing ? "Clearing…" : "Clear"}
        </button>
      </div>
    </div>
  );
}

// ── ABN AMRO CAMT.053 statements ─────────────────────────────────────────────

const TRANSFER_MODES = [
  { id: "confirm", label: "Ask me",     desc: "Import normally, then show transfers I can confirm" },
  { id: "auto",    label: "Automatic",  desc: "Link them into transfers during import" },
  { id: "off",     label: "Off",        desc: "Treat every line as income or expense" },
];

function TransferCandidates({ candidates, onMerged }) {
  const [busy, setBusy] = useState(null);
  const [done, setDone] = useState([]);

  const keyOf = (c) => (c.kind === "single" ? c.id : c.outgoingId);

  const merge = async (c) => {
    const key = keyOf(c);
    setBusy(key);
    try {
      // A pair collapses two rows into one; a single row already describes the
      // whole transfer and only needs its type and destination set.
      if (c.kind === "single") await importApi.convertTransfer(c.id);
      else await importApi.mergeTransfer(c.outgoingId, c.incomingId);
      setDone((d) => [...d, key]);
      onMerged?.();
    } finally {
      setBusy(null);
    }
  };

  const pending = candidates.filter((c) => !done.includes(keyOf(c)));
  if (pending.length === 0) return null;

  const fmt = (n) => new Intl.NumberFormat("nl-NL", { style: "currency", currency: "EUR" }).format(n);

  return (
    <div style={{
      borderRadius: 12, padding: "14px 18px",
      background: "rgba(251,191,36,0.07)", border: "1px solid rgba(251,191,36,0.25)",
    }}>
      <div style={{ fontWeight: 600, color: "#fbbf24", marginBottom: 4 }}>
        {pending.length} possible transfer{pending.length !== 1 ? "s" : ""} between your own accounts
      </div>
      <div style={{ fontSize: 13, color: "rgba(255,255,255,0.5)", marginBottom: 12, lineHeight: 1.6 }}>
        These look like money moved between two accounts you own. Merging turns each pair into a
        single transfer, so it stops counting as both income and expense.
      </div>
      <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
        {pending.map((c) => {
          const key = keyOf(c);
          return (
            <div key={key} style={{
              display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12,
              padding: "9px 12px", borderRadius: 9, background: "rgba(255,255,255,0.04)", fontSize: 13,
            }}>
              <div style={{ minWidth: 0 }}>
                <div style={{ fontWeight: 600 }}>{fmt(c.amount)}</div>
                <div style={{ color: "rgba(255,255,255,0.45)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                  {c.from.name} → {c.to.name} · {new Date(c.date).toLocaleDateString()}
                  {c.kind === "single" && (
                    <span style={{ color: "rgba(255,255,255,0.3)" }}> · only one side imported</span>
                  )}
                </div>
              </div>
              <button
                className="glass-btn"
                style={{ padding: "6px 14px", fontSize: 13, whiteSpace: "nowrap", opacity: busy === key ? 0.5 : 1 }}
                onClick={() => merge(c)}
                disabled={busy === key}
              >
                {busy === key ? "Working…" : c.kind === "single" ? "Make transfer" : "Merge"}
              </button>
            </div>
          );
        })}
      </div>
    </div>
  );
}

// Transfer detection can only match a counterparty IBAN against an account that
// actually has that IBAN filled in. When it does not, say so explicitly rather
// than silently detecting nothing.
function UnlinkedIbans({ items }) {
  if (!items || items.length === 0) return null;
  return (
    <div style={{
      borderRadius: 12, padding: "14px 18px",
      background: "rgba(99,102,241,0.07)", border: "1px solid rgba(129,140,248,0.25)",
    }}>
      <div style={{ fontWeight: 600, color: "#c7d2fe", marginBottom: 4 }}>
        Counterparty accounts FinTrack does not know
      </div>
      <div style={{ fontSize: 13, color: "rgba(255,255,255,0.5)", marginBottom: 10, lineHeight: 1.6 }}>
        If one of these is your own account, open it under <strong>Accounts</strong> and fill in its
        IBAN. Transfers to it are then detected automatically — including for transactions
        already imported.
      </div>
      <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
        {items.slice(0, 6).map((i) => (
          <div key={i.iban} style={{
            display: "flex", justifyContent: "space-between", gap: 12,
            padding: "7px 11px", borderRadius: 8, background: "rgba(255,255,255,0.04)", fontSize: 13,
          }}>
            <span style={{ minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
              <span style={{ fontFamily: "monospace" }}>{i.iban}</span>
              {i.name && <span style={{ color: "rgba(255,255,255,0.45)" }}> · {i.name}</span>}
            </span>
            <span style={{ color: "rgba(255,255,255,0.35)", whiteSpace: "nowrap" }}>{i.count}×</span>
          </div>
        ))}
      </div>
    </div>
  );
}

function StepAbnCamt({ onBack, cfg, onImported }) {
  const [accounts, setAccounts] = useState([]);
  const [accountId, setAccountId] = useState("");
  const [files, setFiles] = useState([]);
  const [preview, setPreview] = useState(null);
  const [inspecting, setInspecting] = useState(false);
  const [loading, setLoading] = useState(false);
  const [result, setResult] = useState(null);
  const [mode, setMode] = useState(null); // null until the default loads
  const [defaultsNote, setDefaultsNote] = useState(null);
  const fileRef = useRef();
  const started = useRef(false);
  const start = startingChoices(cfg);

  useEffect(() => { accountsApi.list().then(setAccounts); }, []);

  // Start from the last import's choices or the saved defaults, once both the
  // accounts and the preferences are in. An IBAN match on the files still wins.
  useEffect(() => {
    if (started.current || !cfg || !accounts.length) return;
    started.current = true;
    if (!accountId) setAccountId(accounts.some((a) => a.id === start.abnAccountId) ? start.abnAccountId : accounts[0].id);
    setMode(start.transferMode);
  }, [cfg, accounts]);

  const saveAsDefaults = async () => {
    setDefaultsNote(null);
    try {
      await configApi.importPrefs({ useLast: false, defaults: { abnAccountId: accountId } });
      await configApi.update({ transferDetection: mode });
      setDefaultsNote("✓ Saved — every import now starts from these. Change them in Settings → Import.");
    } catch (e) {
      setDefaultsNote("Could not save: " + (e.response?.data?.error || e.message));
    }
  };

  // Inspect as soon as files are picked, so the contents can be confirmed and
  // the account matching the statement IBAN preselected.
  const handleFiles = async (list) => {
    setFiles(list);
    setPreview(null);
    setResult(null);
    if (!list.length) return;
    setInspecting(true);
    try {
      const info = await importApi.camtInspect(list);
      setPreview(info);
      if (info.matchedAccount) setAccountId(info.matchedAccount.id);
    } catch (e) {
      setResult({ error: true, message: e.response?.data?.error || e.message });
    } finally {
      setInspecting(false);
    }
  };

  const handleImport = async () => {
    if (!files.length || !accountId) return;
    setLoading(true);
    setResult(null);
    try {
      const res = await importApi.camt(accountId, files, mode);
      const target = accounts.find((a) => a.id === accountId);
      const bits = [`✓ ABN AMRO${target ? ` → ${target.name}` : ""}: ${res.imported} transaction${res.imported !== 1 ? "s" : ""} imported`];
      if (res.fileCount > 1) bits.push(`from ${res.fileCount} files`);
      if (res.skipped) bits.push(`${res.skipped} skipped as duplicates`);
      if (res.transfersLinked) bits.push(`${res.transfersLinked} linked as transfers`);
      // Remembered so the next import starts from the same choices
      configApi.importPrefs({ last: { abnAccountId: accountId, transferMode: mode } }).catch(() => {});
      const found = res.transferCandidates > 0 ? await importApi.transferCandidates().catch(() => []) : [];
      // Counterparty accounts we could not resolve are the usual reason a
      // transfer to your own savings account goes undetected.
      const missing = await importApi.unlinkedIbans().catch(() => []);
      // Back to the start screen, which shows what was imported
      onImported({ message: bits.join(", "), candidates: found, unlinked: missing });
    } catch (e) {
      setResult({ error: true, message: e.response?.data?.error || e.message });
    } finally {
      setLoading(false);
    }
  };

  const fmtDate = (d) => (d ? new Date(d).toLocaleDateString() : "?");

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 20 }}>
      <div>
        <div style={{ fontWeight: 700, fontSize: 17, marginBottom: 8 }}>Import ABN AMRO statements</div>
        <div style={{ fontSize: 14, color: "rgba(255,255,255,0.5)", lineHeight: 1.7 }}>
          In ABN AMRO internet banking (Mijn ABN AMRO → <strong>Zelf regelen</strong>):
        </div>
        <ol style={{ fontSize: 14, color: "rgba(255,255,255,0.5)", lineHeight: 1.9, margin: "8px 0 0", paddingLeft: 20 }}>
          <li>Go to <strong>Overzichten en afschriften</strong></li>
          <li>Choose <strong>Bij- en afschrijvingen downloaden</strong></li>
          <li>Pick your account and period</li>
          <li>Choose file type <strong>CAMT.053 (XML)</strong> and download</li>
        </ol>
        <div style={{ fontSize: 13, color: "rgba(255,255,255,0.4)", marginTop: 10, lineHeight: 1.7 }}>
          ABN gives you one file per day, so select them all at once below. Re-importing the same
          period is safe — duplicates are skipped automatically.
        </div>
      </div>

      <MultiFileDropzone
        fileRef={fileRef} files={files} onFiles={handleFiles}
        accept=".xml" label="Drop your CAMT.053 .xml files here"
      />

      {inspecting && (
        <div style={{ fontSize: 13, color: "rgba(255,255,255,0.4)" }}>Reading statements…</div>
      )}

      {preview && (
        <div style={{
          borderRadius: 12, padding: "14px 18px", fontSize: 13, lineHeight: 1.8,
          background: "rgba(99,102,241,0.08)", border: "1px solid rgba(129,140,248,0.25)",
        }}>
          <div style={{ fontWeight: 600, color: "#c7d2fe", marginBottom: 4 }}>
            {preview.fileCount} file{preview.fileCount !== 1 ? "s" : ""} read
          </div>
          <div style={{ color: "rgba(255,255,255,0.6)" }}>
            <div>{preview.count} transaction{preview.count !== 1 ? "s" : ""} · {fmtDate(preview.from)} → {fmtDate(preview.to)}</div>
            {preview.iban && <div>Account: {preview.iban}{preview.currency ? ` (${preview.currency})` : ""}</div>}
            {preview.multipleAccounts && (
              <div style={{ color: "#f87171" }}>
                These files cover different accounts ({preview.ibans.join(", ")}) — import one account at a time.
              </div>
            )}
            {!preview.multipleAccounts && (preview.matchedAccount
              ? <div style={{ color: "#6ee7b7" }}>Matched to “{preview.matchedAccount.name}” by IBAN</div>
              : preview.iban && <div style={{ color: "#fbbf24" }}>No account has this IBAN — pick the target below</div>)}
            {preview.errors?.length > 0 && (
              <div style={{ color: "#fbbf24" }}>{preview.errors.length} file(s) could not be read: {preview.errors[0]}</div>
            )}
          </div>
        </div>
      )}

      <div>
        <div style={{ fontSize: 13, color: "rgba(255,255,255,0.5)", marginBottom: 6 }}>Target Account</div>
        <select className="glass-input" style={{ padding: "10px 14px", width: "100%" }} value={accountId} onChange={(e) => setAccountId(e.target.value)}>
          {accounts.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
        </select>
        <div style={{ fontSize: 12, color: "rgba(255,255,255,0.35)", marginTop: 6 }}>
          Tip: set this account's IBAN to {preview?.iban || "the statement IBAN"} and it will be matched automatically next time.
        </div>
      </div>

      <div>
        <div style={{ fontSize: 13, color: "rgba(255,255,255,0.5)", marginBottom: 6 }}>
          Transfers between your own accounts
        </div>
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
          {TRANSFER_MODES.map((m) => {
            const active = m.id === mode;
            return (
              <button
                key={m.id}
                onClick={() => setMode(m.id)}
                title={m.desc}
                style={{
                  flex: "1 1 120px", padding: "9px 12px", borderRadius: 10, cursor: "pointer",
                  textAlign: "left", fontSize: 13,
                  border: `1px solid ${active ? "rgba(129,140,248,0.6)" : "rgba(255,255,255,0.1)"}`,
                  background: active ? "rgba(99,102,241,0.18)" : "rgba(255,255,255,0.03)",
                  color: active ? "#c7d2fe" : "rgba(255,255,255,0.55)",
                  transition: "all 0.15s",
                }}
              >
                <div style={{ fontWeight: 600 }}>{m.label}</div>
                <div style={{ fontSize: 11, opacity: 0.75, marginTop: 2, lineHeight: 1.4 }}>{m.desc}</div>
              </button>
            );
          })}
        </div>
      </div>

      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 10, flexWrap: "wrap", fontSize: 12, color: "rgba(255,255,255,0.4)", marginTop: -8 }}>
        <span>
          {start.useLast ? "Filled in from your last import" : "Filled in from your defaults"} ·{" "}
          <a href="/settings?tab=import" style={{ color: "#a5b4fc" }}>Settings → Import</a>
        </span>
        <button type="button" onClick={saveAsDefaults} disabled={!accountId || !mode}
          style={{ background: "none", border: "1px solid rgba(255,255,255,0.15)", borderRadius: 8, color: "rgba(255,255,255,0.7)", padding: "5px 10px", cursor: "pointer", fontSize: 12 }}
          title="Start every import with this account and transfer setting">
          ☆ Make these my defaults
        </button>
      </div>
      {defaultsNote && (
        <div style={{ fontSize: 12, color: defaultsNote.startsWith("✓") ? "#34d399" : "#f87171", marginTop: -8 }}>{defaultsNote}</div>
      )}

      <ResultBanner result={result} onDismiss={() => setResult(null)} />

      <div style={{ display: "flex", gap: 10 }}>
        <button className="glass-btn" style={{ padding: "11px 20px" }} onClick={onBack}>← Back</button>
        <button
          className="glass-btn glass-btn-primary"
          style={{ flex: 1, padding: "11px 20px", opacity: (!files.length || !accountId || loading || inspecting || preview?.multipleAccounts) ? 0.5 : 1 }}
          onClick={handleImport}
          disabled={!files.length || !accountId || loading || inspecting || preview?.multipleAccounts}
        >
          {loading ? "Importing…" : files.length > 1 ? `Import ${files.length} Statements` : "Import Statement"}
        </button>
      </div>
    </div>
  );
}

// ── FinTrack backup restore ──────────────────────────────────────────────────
function StepRestore({ onBack }) {
  const [file, setFile] = useState(null);
  const [loading, setLoading] = useState(false);
  const [done, setDone] = useState(false);
  const [error, setError] = useState(null);
  const fileRef = useRef();

  const handleRestore = async () => {
    if (!file) return;
    if (!window.confirm("This will replace ALL current data with the backup. This cannot be undone. Continue?")) return;
    setLoading(true);
    setError(null);
    try {
      await backupApi.restore(file);
      setDone(true);
    } catch (e) {
      setError(e.response?.data?.error || e.message);
    } finally {
      setLoading(false);
    }
  };

  if (done) {
    return (
      <div style={{ display: "flex", flexDirection: "column", gap: 20, textAlign: "center", padding: "20px 0" }}>
        <div style={{ fontSize: 48 }}>✓</div>
        <div style={{ fontWeight: 700, fontSize: 18, color: "#34d399" }}>Database restored</div>
        <div style={{ fontSize: 14, color: "rgba(255,255,255,0.5)" }}>Your data has been restored from the backup. Reload the page to see your data.</div>
        <button className="glass-btn glass-btn-primary" style={{ padding: "12px 24px" }} onClick={() => window.location.reload()}>
          Reload Page
        </button>
      </div>
    );
  }

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 20 }}>
      <div>
        <div style={{ fontWeight: 700, fontSize: 17, marginBottom: 6 }}>Restore FinTrack Backup</div>
        <div style={{ fontSize: 14, color: "rgba(255,255,255,0.5)", lineHeight: 1.7 }}>
          Upload a <code>.db</code> backup file exported from FinTrack. All current data will be replaced with the backup contents.
        </div>
      </div>

      <div style={{ display: "flex", alignItems: "flex-start", gap: 10, padding: "12px 14px", borderRadius: 10, background: "rgba(251,191,36,0.08)", border: "1px solid rgba(251,191,36,0.2)" }}>
        <span style={{ fontSize: 16 }}>⚠</span>
        <div style={{ fontSize: 13, color: "rgba(251,191,36,0.85)", lineHeight: 1.6 }}>
          This is a destructive operation. All accounts, transactions, categories and settings will be overwritten. Make sure you have a recent backup of your current data before restoring.
        </div>
      </div>

      <div style={{ display: "flex", gap: 10, alignItems: "center" }}>
        <div style={{ fontSize: 13, color: "rgba(255,255,255,0.4)" }}>Download your current data first:</div>
        <a
          href={backupApi.downloadUrl()}
          download
          style={{ fontSize: 13, color: "#818cf8", textDecoration: "none", padding: "6px 12px", borderRadius: 8, border: "1px solid rgba(129,140,248,0.3)" }}
        >
          Download backup
        </a>
      </div>

      <FileDropzone fileRef={fileRef} file={file} onFile={setFile} accept=".db" label="Drop .db backup file here" />

      {error && (
        <div style={{ fontSize: 13, color: "#f87171", padding: "10px 14px", borderRadius: 10, background: "rgba(239,68,68,0.1)", border: "1px solid rgba(239,68,68,0.25)" }}>
          {error}
        </div>
      )}

      <div style={{ display: "flex", gap: 10 }}>
        <button className="glass-btn" style={{ padding: "11px 20px" }} onClick={onBack}>← Back</button>
        <button
          className="glass-btn"
          style={{ flex: 1, padding: "11px 20px", opacity: (!file || loading) ? 0.5 : 1, color: "#f87171", borderColor: "rgba(248,113,113,0.3)", background: "rgba(239,68,68,0.08)" }}
          onClick={handleRestore}
          disabled={!file || loading}
        >
          {loading ? "Restoring…" : "Restore Database"}
        </button>
      </div>
    </div>
  );
}

// ── Main wizard ──────────────────────────────────────────────────────────────
export default function Import() {
  const [source, setSource] = useState(null); // "maybe" | "fintrack"
  const [step, setStep] = useState(0);
  const [cfg, setCfg] = useState(null); // includes the import preferences
  const [done, setDone] = useState(null); // what the import just finished did

  const loadCfg = () => configApi.get().then(setCfg).catch(() => setCfg({}));
  useEffect(() => { loadCfg(); }, []);

  // After a successful import, go back to the start screen and show the result
  const finished = (result) => {
    setDone(result);
    setSource(null);
    setStep(0);
    loadCfg();
    window.scrollTo({ top: 0, behavior: "smooth" });
  };

  const steps = source === "fintrack" ? STEPS_FINTRACK
    : source === "abn" ? STEPS_ABN
    : source === "maybe" ? STEPS_MAYBE
    : ["Source"];

  const chooseSource = (s) => { setDone(null); setSource(s); setStep(1); };
  const back = () => { if (step === 1) { setSource(null); setStep(0); } else setStep((s) => s - 1); };

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 0, maxWidth: 620 }}>
      <div style={{ marginBottom: 28 }}>
        <h1 style={{ fontSize: 26, fontWeight: 700, margin: 0 }}>Import Data</h1>
        <p style={{ color: "rgba(255,255,255,0.45)", margin: "4px 0 0", fontSize: 14 }}>Bring your financial data into FinTrack</p>
      </div>

      <StepIndicator steps={steps} current={step} />

      <GlassCard style={{ padding: "28px 28px" }}>
        {step === 0 && <StepSource onChoose={chooseSource} done={done} onDismissDone={() => setDone(null)} />}
        {source === "maybe" && step === 1 && <StepMaybeAccounts onDone={() => setStep(2)} onBack={back} />}
        {source === "maybe" && step === 2 && <StepMaybeTransactions onBack={back} cfg={cfg} onImported={finished} />}
        {source === "abn" && step === 1 && <StepAbnCamt onBack={back} cfg={cfg} onImported={finished} />}
        {source === "fintrack" && step === 1 && <StepRestore onBack={back} />}
      </GlassCard>
    </div>
  );
}
