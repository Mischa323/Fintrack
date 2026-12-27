import { useEffect, useState } from "react";
import { useNavigate, useLocation } from "react-router-dom";
import { scanJobs as jobsApi } from "../api/client";
import useScanJob, { formatDuration } from "../hooks/useScanJob";
import { getAiJob, setAiJob, onAiJobChange } from "../hooks/aiJob";

// Bottom-right pills for work running in the background, on every page: a
// minimised AI suggestion run (opens its review when done) and any mailbox scan
// or receipt upload in progress (opens Scan status). Sits under modals.
export default function BackgroundTasks() {
  const navigate = useNavigate();
  const location = useLocation();
  const [aiJob, setAi] = useState(getAiJob);
  const [scans, setScans] = useState([]);

  useEffect(() => onAiJobChange(() => setAi(getAiJob())), []);
  const ai = useScanJob(aiJob?.id || null);

  // Running scans: polled quickly while one runs, slowly otherwise
  const anyScan = scans.length > 0;
  useEffect(() => {
    let stopped = false;
    const load = () => jobsApi.list(10)
      .then((list) => { if (!stopped) setScans(list.filter((j) => j.status === "running" && j.kind !== "ai")); })
      .catch(() => {});
    load();
    const t = setInterval(load, anyScan ? 3000 : 20000);
    return () => { stopped = true; clearInterval(t); };
  }, [anyScan]);

  const openAi = () => navigate(`/transactions?aiReview=${aiJob.id}`);
  const pills = [];

  if (aiJob) {
    const running = !ai || ai.status === "running";
    const failed = ai && (ai.status === "failed" || ai.status === "interrupted");
    pills.push(
      <div key="ai" className="bg-pill" onClick={openAi} title="Open the AI suggestions">
        <span style={{ fontSize: 16 }}>✨</span>
        <div style={{ minWidth: 0 }}>
          <div style={{ fontWeight: 600 }}>
            {running ? "AI suggestions…" : failed ? "AI suggestions failed" : "AI suggestions ready"}
          </div>
          <div style={{ fontSize: 11, color: "rgba(255,255,255,0.55)" }}>
            {running
              ? ai?.total ? `${ai.processed} of ${ai.total} transactions${ai.etaMs != null ? ` · ~${formatDuration(ai.etaMs)} left` : ""}` : "Starting…"
              : failed ? "Click to see why" : `${ai.created} suggestion${ai.created === 1 ? "" : "s"} — click to review`}
          </div>
          {running && ai?.total > 0 && (
            <div style={{ height: 3, borderRadius: 2, background: "rgba(255,255,255,0.1)", marginTop: 5, overflow: "hidden" }}>
              <div style={{ height: "100%", width: `${Math.round((ai.processed / ai.total) * 100)}%`, background: "linear-gradient(90deg,#6366f1,#22d3ee)", transition: "width .4s" }} />
            </div>
          )}
        </div>
        {!running && (
          <button className="bg-pill-x" onClick={(e) => { e.stopPropagation(); setAiJob(null); }} title="Dismiss">×</button>
        )}
      </div>
    );
  }

  if (scans.length > 0 && location.pathname !== "/scans") {
    const j = scans[0];
    pills.push(
      <div key="scans" className="bg-pill" onClick={() => navigate("/scans")} title="Open Scan status">
        <span style={{ fontSize: 16 }}>{j.kind === "mail" ? "📧" : "🧾"}</span>
        <div>
          <div style={{ fontWeight: 600 }}>
            {j.kind === "mail" ? "Scanning mailbox…" : "Reading receipts…"}{scans.length > 1 ? ` (+${scans.length - 1})` : ""}
          </div>
          <div style={{ fontSize: 11, color: "rgba(255,255,255,0.55)" }}>
            {j.total ? `${j.processed} of ${j.total}${j.failed ? ` · ${j.failed} failed` : ""}` : j.phase || "Starting…"}
          </div>
        </div>
      </div>
    );
  }

  if (!pills.length) return null;
  return <div className="bg-pills">{pills}</div>;
}
