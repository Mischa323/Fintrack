// The AI suggestion run the user is waiting on, kept in localStorage so a
// minimised run survives navigating away (and a reload). The floating
// BackgroundTasks pill and the review modal both read it; changes are announced
// with a window event so every listener updates at once.
const KEY = "fintrack_ai_job";
const EVENT = "fintrack-ai-job";

export function getAiJob() {
  try { return JSON.parse(localStorage.getItem(KEY) || "null"); } catch { return null; }
}

export function setAiJob(job) {
  if (job) localStorage.setItem(KEY, JSON.stringify(job));
  else localStorage.removeItem(KEY);
  window.dispatchEvent(new Event(EVENT));
}

export function onAiJobChange(fn) {
  window.addEventListener(EVENT, fn);
  window.addEventListener("storage", fn);
  return () => { window.removeEventListener(EVENT, fn); window.removeEventListener("storage", fn); };
}
