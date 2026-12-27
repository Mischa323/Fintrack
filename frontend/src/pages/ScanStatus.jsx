import { useEffect, useState } from "react";
import { scanJobs as jobsApi } from "../api/client";
import GlassCard from "../components/GlassCard";
import { formatDuration } from "../hooks/useScanJob";

// Progress, counts and errors of mailbox scans and receipt uploads — the ones
// running now (live) and the ones that finished, newest first.

const KIND = {
  mail: { icon: "📧", label: "Mailbox scan" },
  upload: { icon: "🧾", label: "Receipt upload" },
  ai: { icon: "✨", label: "AI suggestions" },
};

function statusBadge(job) {
  if (job.status === "running") return job.cancelRequested
    ? { label: "Stopping…", color: "#fbbf24", bg: "rgba(251,191,36,0.12)" }
    : { label: "Running", color: "#93c5fd", bg: "rgba(147,197,253,0.14)" };
  if (job.status === "failed") return { label: "Failed", color: "#f87171", bg: "rgba(248,113,113,0.12)" };
  if (job.status === "cancelled") return { label: "Stopped", color: "#fbbf24", bg: "rgba(251,191,36,0.12)" };
  if (job.status === "interrupted") return { label: "Interrupted", color: "#fbbf24", bg: "rgba(251,191,36,0.12)" };
  if (job.failed > 0) return { label: "Done with errors", color: "#fbbf24", bg: "rgba(251,191,36,0.12)" };
  return { label: "Done", color: "#34d399", bg: "rgba(52,211,153,0.12)" };
}

const Badge = ({ job }) => {
  const b = statusBadge(job);
  return (
    <span style={{ fontSize: 12, fontWeight: 600, color: b.color, background: b.bg, padding: "3px 10px", borderRadius: 20, whiteSpace: "nowrap" }}>
      {b.label}
    </span>
  );
};

function Counts({ job }) {
  const items = [
    [job.kind === "ai" ? "Suggestions" : "New", job.created, "#34d399"],
    ...(job.kind === "mail" ? [["Linked", job.linked, "#a5b4fc"], ["Already seen", job.skipped, "rgba(255,255,255,0.55)"]] : []),
    [job.kind === "ai" ? "Unanswered" : "Failed", job.failed, job.failed ? "#f87171" : "rgba(255,255,255,0.55)"],
  ];
  return (
    <div style={{ display: "flex", gap: 18, flexWrap: "wrap", fontSize: 13 }}>
      {items.map(([label, value, color]) => (
        <span key={label} style={{ color: "rgba(255,255,255,0.5)" }}>
          {label} <strong style={{ color, fontSize: 15 }}>{value}</strong>
        </span>
      ))}
    </div>
  );
}

function ErrorList({ errors, max }) {
  const shown = max ? errors.slice(-max) : errors;
  return (
    <ul style={{ margin: 0, padding: "10px 14px 10px 30px", background: "rgba(248,113,113,0.07)", border: "1px solid rgba(248,113,113,0.2)", borderRadius: 10, fontSize: 13, lineHeight: 1.6 }}>
      {max && errors.length > max && <li style={{ listStyle: "none", marginLeft: -16, color: "rgba(255,255,255,0.4)" }}>…{errors.length - max} earlier</li>}
      {shown.map((e, i) => (
        <li key={i} style={{ color: "#fca5a5" }}>
          {e.item && <strong style={{ color: "rgba(255,255,255,0.8)" }}>{e.item}: </strong>}
          {e.message}
        </li>
      ))}
    </ul>
  );
}

function RunningJob({ job, onCancel }) {
  const counted = job.total > 0;
  const pct = counted ? Math.round((job.processed / job.total) * 100) : 0;
  const k = KIND[job.kind] || { icon: "•", label: job.kind };
  return (
    <GlassCard style={{ padding: 22, display: "flex", flexDirection: "column", gap: 14 }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 12, flexWrap: "wrap" }}>
        <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
          <span style={{ fontSize: 22 }}>{k.icon}</span>
          <div>
            <div style={{ fontWeight: 600 }}>{k.label}{job.trigger === "scheduled" && <span style={{ color: "rgba(255,255,255,0.4)", fontWeight: 400 }}> · scheduled</span>}</div>
            <div style={{ fontSize: 12, color: "rgba(255,255,255,0.45)" }}>Started {new Date(job.startedAt).toLocaleTimeString()} · running {formatDuration(job.elapsedMs)}</div>
          </div>
        </div>
        <div style={{ display: "flex", gap: 10, alignItems: "center" }}>
          <Badge job={job} />
          {!job.cancelRequested && (
            <button className="glass-btn glass-btn-ghost" style={{ padding: "6px 14px", fontSize: 13 }} onClick={() => onCancel(job)}
              title="Stops after the document being read now; what was read so far is kept">
              Stop
            </button>
          )}
        </div>
      </div>

      <div>
        <div style={{ display: "flex", justifyContent: "space-between", fontSize: 13, marginBottom: 6, gap: 12, flexWrap: "wrap" }}>
          <span style={{ color: "rgba(255,255,255,0.75)" }}>
            {counted
              ? <><strong>{job.processed}</strong> of <strong>{job.total}</strong> {job.kind === "ai" ? "transactions" : "documents"} · <strong>{job.remaining}</strong> to go</>
              : job.phase || "Starting…"}
          </span>
          <span style={{ color: "rgba(255,255,255,0.5)" }}>
            {counted && `${pct}%`}{job.etaMs != null && ` · about ${formatDuration(job.etaMs)} left`}
          </span>
        </div>
        <div style={{ height: 10, borderRadius: 6, background: "rgba(255,255,255,0.08)", overflow: "hidden" }}>
          <div
            className={counted ? undefined : "scan-indeterminate"}
            style={{
              height: "100%", borderRadius: 6,
              width: counted ? `${pct}%` : "35%",
              background: "linear-gradient(90deg, #6366f1, #22d3ee)",
              transition: "width 0.4s ease",
            }}
          />
        </div>
        {(job.current || (counted && job.phase)) && (
          <div style={{ fontSize: 12, color: "rgba(255,255,255,0.45)", marginTop: 6, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
            {counted && job.phase ? `${job.phase}: ` : ""}{job.current}
          </div>
        )}
      </div>

      <Counts job={job} />
      {job.errors.length > 0 && <ErrorList errors={job.errors} max={8} />}
    </GlassCard>
  );
}

function FinishedJob({ job }) {
  const [open, setOpen] = useState(false);
  const k = KIND[job.kind] || { icon: "•", label: job.kind };
  return (
    <div style={{ padding: "14px 4px", borderTop: "1px solid rgba(255,255,255,0.06)" }}>
      <div style={{ display: "flex", alignItems: "center", gap: 12, flexWrap: "wrap" }}>
        <span style={{ fontSize: 18 }}>{k.icon}</span>
        <div style={{ flex: "1 1 240px", minWidth: 0 }}>
          <div style={{ fontWeight: 500, fontSize: 14 }}>
            {k.label}{job.trigger === "scheduled" && <span style={{ color: "rgba(255,255,255,0.4)", fontWeight: 400 }}> · scheduled</span>}
          </div>
          <div style={{ fontSize: 12, color: "rgba(255,255,255,0.45)" }}>
            {new Date(job.startedAt).toLocaleString()} · took {formatDuration(job.elapsedMs)}
            {job.message && <> · <span style={{ color: job.status === "failed" ? "#fca5a5" : "rgba(255,255,255,0.6)" }}>{job.message}</span></>}
            {job.kind === "ai" && job.created > 0 && job.status !== "failed" && (
              <> · <a href={`/transactions?aiReview=${job.id}`} style={{ color: "#a5b4fc" }}>Review</a></>
            )}
          </div>
        </div>
        <Counts job={job} />
        <Badge job={job} />
      </div>
      {job.errors.length > 0 && (
        <div style={{ marginTop: 8, marginLeft: 30 }}>
          <button onClick={() => setOpen(!open)} style={{ background: "none", border: "none", color: "#fca5a5", cursor: "pointer", fontSize: 13, padding: 0 }}>
            {open ? "▾" : "▸"} {job.errors.length} error{job.errors.length === 1 ? "" : "s"}
          </button>
          {open && <div style={{ marginTop: 8 }}><ErrorList errors={job.errors} /></div>}
        </div>
      )}
    </div>
  );
}

export default function ScanStatus() {
  const [jobs, setJobs] = useState(null);
  const [error, setError] = useState(null);

  const load = () => jobsApi.list(50).then((j) => { setJobs(j); setError(null); }).catch((e) => setError(e.response?.data?.error || e.message));

  // Live while something runs, relaxed otherwise (a scheduled scan may start)
  const anyRunning = jobs?.some((j) => j.status === "running");
  useEffect(() => {
    load();
    const t = setInterval(load, anyRunning ? 1500 : 10000);
    return () => clearInterval(t);
  }, [anyRunning]);

  const cancel = async (job) => {
    await jobsApi.cancel(job.id).catch(() => {});
    load();
  };
  const clear = async () => {
    if (!confirm("Clear the history of finished scans? Running scans are kept.")) return;
    await jobsApi.clear();
    load();
  };

  const running = (jobs || []).filter((j) => j.status === "running");
  const finished = (jobs || []).filter((j) => j.status !== "running");

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 20 }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: 12, flexWrap: "wrap" }}>
        <div>
          <h1 style={{ fontSize: 26, fontWeight: 700, margin: 0 }}>Scan status</h1>
          <p style={{ color: "rgba(255,255,255,0.45)", margin: "4px 0 0", fontSize: 14 }}>
            How far mailbox scans, receipt uploads and AI suggestions are, how much is left, and what went wrong
          </p>
        </div>
        <div style={{ display: "flex", gap: 10 }}>
          <a href="/receipts" className="glass-btn glass-btn-ghost" style={{ padding: "10px 18px", textDecoration: "none" }}>🧾 Receipts</a>
          {finished.length > 0 && (
            <button className="glass-btn glass-btn-ghost" style={{ padding: "10px 18px" }} onClick={clear}>Clear history</button>
          )}
        </div>
      </div>

      {error && <div style={{ color: "#f87171", fontSize: 14 }}>{error}</div>}

      {jobs && running.length === 0 && (
        <GlassCard style={{ padding: 22, color: "rgba(255,255,255,0.55)", fontSize: 14 }}>
          Nothing is being scanned right now. Start a scan from the <a href="/receipts" style={{ color: "#a5b4fc" }}>Receipts</a> page
          (upload documents or 📧 Scan mailbox); scheduled mailbox scans show up here on their own.
        </GlassCard>
      )}
      {running.map((job) => <RunningJob key={job.id} job={job} onCancel={cancel} />)}

      <GlassCard style={{ padding: "18px 22px" }}>
        <div style={{ fontWeight: 600, marginBottom: 6 }}>History</div>
        {!jobs ? (
          <div style={{ color: "rgba(255,255,255,0.4)", fontSize: 14, padding: "8px 0" }}>Loading…</div>
        ) : finished.length === 0 ? (
          <div style={{ color: "rgba(255,255,255,0.4)", fontSize: 14, padding: "8px 0" }}>No finished scans yet.</div>
        ) : (
          finished.map((job) => <FinishedJob key={job.id} job={job} />)
        )}
      </GlassCard>
    </div>
  );
}
