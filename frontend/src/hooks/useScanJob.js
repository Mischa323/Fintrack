import { useEffect, useRef, useState } from "react";
import { scanJobs } from "../api/client";

// Follow one scan job until it finishes: polls every 1.5s while it runs and
// calls onFinish(job) once when it stops. Pass null to follow nothing.
export default function useScanJob(jobId, onFinish) {
  const [job, setJob] = useState(null);
  const finishRef = useRef(onFinish);
  finishRef.current = onFinish;

  useEffect(() => {
    if (!jobId) { setJob(null); return; }
    let stopped = false;
    let timer;
    const tick = async () => {
      try {
        const j = await scanJobs.get(jobId);
        if (stopped) return;
        setJob(j);
        if (j.status !== "running") { finishRef.current?.(j); return; }
      } catch {
        if (stopped) return;
      }
      timer = setTimeout(tick, 1500);
    };
    tick();
    return () => { stopped = true; clearTimeout(timer); };
  }, [jobId]);

  return job;
}

// "2m 05s" / "45s"
export function formatDuration(ms) {
  if (ms == null) return "—";
  const s = Math.max(0, Math.round(ms / 1000));
  const m = Math.floor(s / 60);
  const h = Math.floor(m / 60);
  if (h) return `${h}h ${String(m % 60).padStart(2, "0")}m`;
  if (m) return `${m}m ${String(s % 60).padStart(2, "0")}s`;
  return `${s}s`;
}
