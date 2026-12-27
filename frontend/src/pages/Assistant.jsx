import { useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { assistant as api } from "../api/client";
import GlassCard from "../components/GlassCard";

// The Assistant: findings FinTrack computes from your own numbers (left), and a
// chat with your AI model that is handed those same numbers (right).

const money = (n, currency = "EUR") =>
  new Intl.NumberFormat("nl-NL", { style: "currency", currency }).format(n || 0);

const STARTERS = [
  { icon: "💡", text: "Waar kan ik volgens mijn cijfers het makkelijkst op besparen?" },
  { icon: "🔁", text: "Welke abonnementen en vaste lasten kan ik opzeggen of goedkoper krijgen?" },
  { icon: "🐷", text: "Maak een realistisch spaarplan: hoeveel kan ik per maand opzij zetten?" },
  { icon: "📊", text: "Stel een maandbudget per categorie voor op basis van mijn uitgaven." },
  { icon: "🗓", text: "Vat mijn afgelopen maand samen: wat viel op?" },
  { icon: "🎯", text: "Haal ik mijn spaardoelen op dit tempo? Wat moet ik per maand doen?" },
  { icon: "🔮", text: "Wat als ik 10% minder uitgeef aan boodschappen en uit eten — wat levert dat per jaar op?" },
  { icon: "🛟", text: "Hoe groot moet mijn noodbuffer zijn en heb ik die al?" },
];

// A small, safe Markdown subset (no HTML is ever injected): paragraphs,
// headings, bullet and numbered lists, **bold**, *italic* and `code`.
function inline(text, keyBase) {
  const parts = [];
  const re = /(\*\*[^*]+\*\*|`[^`]+`|\*[^*\s][^*]*\*|_[^_\s][^_]*_)/g;
  let last = 0;
  let m;
  let i = 0;
  while ((m = re.exec(text))) {
    if (m.index > last) parts.push(text.slice(last, m.index));
    const t = m[0];
    const key = `${keyBase}-${i++}`;
    if (t.startsWith("**")) parts.push(<strong key={key} style={{ color: "#fff" }}>{t.slice(2, -2)}</strong>);
    else if (t.startsWith("`")) parts.push(<code key={key} style={{ background: "rgba(255,255,255,0.08)", padding: "1px 5px", borderRadius: 4 }}>{t.slice(1, -1)}</code>);
    else parts.push(<em key={key}>{t.slice(1, -1)}</em>);
    last = m.index + t.length;
  }
  if (last < text.length) parts.push(text.slice(last));
  return parts;
}

function Markdown({ text }) {
  const blocks = [];
  let list = null;
  const flush = () => { if (list) { blocks.push(list); list = null; } };
  text.split("\n").forEach((raw, idx) => {
    const line = raw.trimEnd();
    const bullet = line.match(/^\s*[-*•]\s+(.*)/);
    const numbered = line.match(/^\s*(\d+)[.)]\s+(.*)/);
    const heading = line.match(/^#{1,6}\s+(.*)/);
    if (bullet || numbered) {
      const type = bullet ? "ul" : "ol";
      if (!list || list.type !== type) { flush(); list = { type, items: [] }; }
      list.items.push(bullet ? bullet[1] : numbered[2]);
      return;
    }
    flush();
    if (!line.trim()) return;
    if (heading) blocks.push({ type: "h", text: heading[1] });
    else blocks.push({ type: "p", text: line, idx });
  });
  flush();
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
      {blocks.map((b, i) => {
        if (b.type === "h") return <div key={i} style={{ fontWeight: 700, color: "#fff", marginTop: 4 }}>{inline(b.text, i)}</div>;
        if (b.type === "p") return <div key={i}>{inline(b.text, i)}</div>;
        const Tag = b.type;
        return (
          <Tag key={i} style={{ margin: 0, paddingLeft: 20, listStyle: b.type === "ul" ? "disc" : "decimal", display: "flex", flexDirection: "column", gap: 4 }}>
            {b.items.map((item, j) => <li key={j}>{inline(item, `${i}-${j}`)}</li>)}
          </Tag>
        );
      })}
    </div>
  );
}

const TONE = {
  warn: { border: "rgba(251,191,36,0.35)", bg: "rgba(251,191,36,0.07)" },
  good: { border: "rgba(52,211,153,0.35)", bg: "rgba(52,211,153,0.07)" },
  info: { border: "rgba(255,255,255,0.1)", bg: "rgba(255,255,255,0.03)" },
};

function Insights({ data, onAsk, canAsk }) {
  if (!data) return <GlassCard><div style={{ color: "rgba(255,255,255,0.5)" }}>Working out your numbers…</div></GlassCard>;
  const { summary, insights } = data;
  const tiles = [
    ["Income / month", money(summary.averages.income, summary.currency), "#34d399"],
    ["Spending / month", money(summary.averages.expenses, summary.currency), "#f87171"],
    ["Savings rate", summary.averages.savingsRate == null ? "—" : `${summary.averages.savingsRate}%`, "#a5b4fc"],
    ["Recurring / month", money(summary.subscriptionsPerMonth, summary.currency), "#fbbf24"],
  ];
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
      <div className="assistant-tiles">
        {tiles.map(([label, value, color]) => (
          <GlassCard key={label} style={{ padding: 14 }}>
            <div style={{ fontSize: 11, color: "rgba(255,255,255,0.5)" }}>{label}</div>
            <div style={{ fontSize: 18, fontWeight: 700, color, marginTop: 4 }}>{value}</div>
          </GlassCard>
        ))}
      </div>
      <div style={{ fontSize: 11, color: "rgba(255,255,255,0.4)", marginTop: -6 }}>Average of the last 3 full months · transfers between your own accounts left out</div>

      <GlassCard style={{ padding: 18 }}>
        <div style={{ fontWeight: 600, marginBottom: 4 }}>What FinTrack noticed</div>
        <div style={{ fontSize: 12, color: "rgba(255,255,255,0.45)", marginBottom: 12 }}>
          Calculated from your transactions — no AI involved, so these are exact.
        </div>
        {!data.hasData && <div style={{ color: "rgba(255,255,255,0.5)", fontSize: 14 }}>No transactions in the last year yet. Import a statement and come back.</div>}
        {data.hasData && insights.length === 0 && <div style={{ color: "rgba(255,255,255,0.5)", fontSize: 14 }}>Nothing stands out right now. 👍</div>}
        <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
          {insights.map((ins, i) => {
            const tone = TONE[ins.tone] || TONE.info;
            return (
              <div key={i} style={{ border: `1px solid ${tone.border}`, background: tone.bg, borderRadius: 12, padding: "10px 12px" }}>
                <div style={{ display: "flex", gap: 8, alignItems: "flex-start" }}>
                  <span style={{ fontSize: 16, lineHeight: "20px" }}>{ins.icon}</span>
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ fontSize: 14, fontWeight: 600 }}>{ins.title}</div>
                    <div style={{ fontSize: 12.5, color: "rgba(255,255,255,0.6)", marginTop: 2 }}>{ins.detail}</div>
                    {ins.ask && canAsk && (
                      <button className="glass-btn glass-btn-ghost" style={{ marginTop: 8, padding: "4px 10px", fontSize: 12 }} onClick={() => onAsk(ins.ask)}>
                        ✨ Ask for advice
                      </button>
                    )}
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      </GlassCard>
    </div>
  );
}

function Message({ role, content, streaming, thinking }) {
  const mine = role === "user";
  return (
    <div style={{ display: "flex", justifyContent: mine ? "flex-end" : "flex-start" }}>
      <div style={{
        maxWidth: "88%", padding: "10px 14px", borderRadius: 14, fontSize: 14, lineHeight: 1.55,
        background: mine ? "linear-gradient(135deg, rgba(var(--c1),0.55), rgba(var(--c2),0.55))" : "rgba(255,255,255,0.06)",
        border: mine ? "1px solid rgba(var(--c2),0.4)" : "1px solid rgba(255,255,255,0.08)",
        color: "#e2e8f0", whiteSpace: mine ? "pre-wrap" : "normal", wordBreak: "break-word",
      }}>
        {mine ? content : content
          ? <Markdown text={content} />
          : <span style={{ color: "rgba(255,255,255,0.5)" }}>{thinking ? "Thinking…" : "Looking at your numbers…"}</span>}
        {streaming && content && <span className="assistant-caret">▍</span>}
      </div>
    </div>
  );
}

export default function Assistant() {
  const [data, setData] = useState(null);
  const [error, setError] = useState("");
  const [conversations, setConversations] = useState([]);
  const [conversationId, setConversationId] = useState(null);
  const [messages, setMessages] = useState([]);
  const [input, setInput] = useState("");
  const [busy, setBusy] = useState(false);
  const [thinking, setThinking] = useState(false);
  const [showHistory, setShowHistory] = useState(false);
  const abortRef = useRef(null);
  const endRef = useRef(null);
  const inputRef = useRef(null);

  const loadConversations = () => api.conversations().then(setConversations).catch(() => {});
  useEffect(() => {
    api.insights().then(setData).catch((e) => setError(e.response?.data?.error || e.message));
    loadConversations();
    return () => abortRef.current?.abort();
  }, []);
  useEffect(() => { endRef.current?.scrollIntoView({ block: "end" }); }, [messages]);

  const hasModel = !!data?.ai?.model;

  async function send(text) {
    const message = (text ?? input).trim();
    if (!message || busy) return;
    setInput("");
    setError("");
    setBusy(true);
    setThinking(false);
    setMessages((m) => [...m, { role: "user", content: message }, { role: "assistant", content: "", streaming: true }]);
    const controller = new AbortController();
    abortRef.current = controller;
    const patchLast = (fn) => setMessages((m) => {
      const copy = [...m];
      copy[copy.length - 1] = fn(copy[copy.length - 1]);
      return copy;
    });
    try {
      await api.chat({
        conversationId, message, signal: controller.signal,
        onEvent: (e) => {
          if (e.type === "conversation") setConversationId(e.id);
          else if (e.type === "thinking") setThinking(true);
          else if (e.type === "text") { setThinking(false); patchLast((last) => ({ ...last, content: last.content + e.text })); }
          else if (e.type === "truncated") patchLast((last) => ({ ...last, content: last.content + "\n\n_(the answer was cut off — ask me to continue)_" }));
          else if (e.type === "error") setError(e.message);
        },
      });
    } catch (e) {
      if (e.name !== "AbortError") setError(e.message);
    } finally {
      patchLast((last) => ({ ...last, streaming: false }));
      setMessages((m) => (m.length && m[m.length - 1].role === "assistant" && !m[m.length - 1].content ? m.slice(0, -1) : m));
      setBusy(false);
      setThinking(false);
      abortRef.current = null;
      loadConversations();
      inputRef.current?.focus();
    }
  }

  function stop() { abortRef.current?.abort(); }
  function newChat() { stop(); setConversationId(null); setMessages([]); setError(""); setShowHistory(false); }
  async function openConversation(id) {
    stop();
    setShowHistory(false);
    try {
      const c = await api.conversation(id);
      setConversationId(c.id);
      setMessages(c.messages.map((m) => ({ role: m.role, content: m.content })));
    } catch (e) { setError(e.response?.data?.error || e.message); }
  }
  async function removeConversation(id) {
    await api.deleteConversation(id);
    if (id === conversationId) newChat();
    loadConversations();
  }

  return (
    <div>
      <div style={{ marginBottom: 20 }}>
        <h1 style={{ fontSize: 28, fontWeight: 700, margin: 0 }}>Assistant</h1>
        <p style={{ color: "rgba(255,255,255,0.5)", margin: "6px 0 0" }}>Where your money goes, where you can save — and a chat that knows your numbers.</p>
      </div>

      <div className="assistant-grid">
        <Insights data={data} onAsk={(q) => send(q)} canAsk={hasModel && !busy} />

        <GlassCard className="assistant-chat" style={{ padding: 0, display: "flex", flexDirection: "column" }}>
          <div style={{ display: "flex", alignItems: "center", gap: 8, padding: "14px 18px", borderBottom: "1px solid rgba(255,255,255,0.08)" }}>
            <div style={{ fontWeight: 600, flex: 1, minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
              {conversationId ? (conversations.find((c) => c.id === conversationId)?.title || "Chat") : "New chat"}
            </div>
            <div style={{ position: "relative" }}>
              <button className="glass-btn glass-btn-ghost" style={{ padding: "6px 12px", fontSize: 13 }} onClick={() => setShowHistory((v) => !v)}>
                🕘 History{conversations.length ? ` (${conversations.length})` : ""}
              </button>
              {showHistory && (
                <div className="glass-strong" style={{ position: "absolute", right: 0, top: "110%", width: 300, maxHeight: 360, overflowY: "auto", padding: 6, zIndex: 20 }}>
                  {conversations.length === 0 && <div style={{ padding: 10, fontSize: 13, color: "rgba(255,255,255,0.5)" }}>No earlier chats.</div>}
                  {conversations.map((c) => (
                    <div key={c.id} style={{ display: "flex", alignItems: "center", gap: 6, padding: "8px 10px", borderRadius: 8, background: c.id === conversationId ? "rgba(255,255,255,0.08)" : "transparent" }}>
                      <button onClick={() => openConversation(c.id)} style={{ flex: 1, minWidth: 0, textAlign: "left", background: "none", border: 0, color: "#e2e8f0", cursor: "pointer", padding: 0 }}>
                        <div style={{ fontSize: 13, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{c.title}</div>
                        <div style={{ fontSize: 11, color: "rgba(255,255,255,0.4)" }}>{new Date(c.updatedAt).toLocaleString("nl-NL", { dateStyle: "medium", timeStyle: "short" })}</div>
                      </button>
                      <button title="Delete" onClick={() => removeConversation(c.id)} style={{ background: "none", border: 0, color: "rgba(255,255,255,0.4)", cursor: "pointer", fontSize: 14 }}>✕</button>
                    </div>
                  ))}
                </div>
              )}
            </div>
            <button className="glass-btn glass-btn-ghost" style={{ padding: "6px 12px", fontSize: 13 }} onClick={newChat}>＋ New</button>
          </div>

          <div className="assistant-messages">
            {data && !hasModel && (
              <div style={{ fontSize: 14, color: "#fbbf24", background: "rgba(251,191,36,0.08)", border: "1px solid rgba(251,191,36,0.3)", borderRadius: 12, padding: 12 }}>
                No AI model is set up yet. Choose one under <Link to="/settings?tab=ai" style={{ color: "#fde68a" }}>Settings → AI</Link> to chat.
                The findings on the left work without it.
              </div>
            )}
            {messages.length === 0 && hasModel && (
              <div>
                <div style={{ fontSize: 14, color: "rgba(255,255,255,0.6)", marginBottom: 12 }}>
                  Ask anything about your money. The assistant sees your balances, monthly totals, spending per category, top
                  merchants, recurring payments, goals and loans — summarised, not every transaction.
                </div>
                <div className="assistant-starters">
                  {STARTERS.map((s) => (
                    <button key={s.text} className="glass-btn glass-btn-ghost" style={{ textAlign: "left", padding: "10px 12px", fontSize: 13, lineHeight: 1.4 }} onClick={() => send(s.text)}>
                      <span style={{ marginRight: 6 }}>{s.icon}</span>{s.text}
                    </button>
                  ))}
                </div>
              </div>
            )}
            {messages.map((m, i) => (
              <Message key={i} {...m} thinking={thinking && i === messages.length - 1} />
            ))}
            {error && <div style={{ fontSize: 13, color: "#fca5a5", background: "rgba(239,68,68,0.1)", border: "1px solid rgba(239,68,68,0.3)", borderRadius: 10, padding: "8px 12px" }}>{error}</div>}
            <div ref={endRef} />
          </div>

          <div style={{ padding: 14, borderTop: "1px solid rgba(255,255,255,0.08)" }}>
            <div style={{ display: "flex", gap: 8, alignItems: "flex-end" }}>
              <textarea
                ref={inputRef}
                className="glass-input"
                rows={2}
                value={input}
                disabled={!hasModel}
                placeholder={hasModel ? "Ask about your spending, savings, subscriptions…" : "Set up an AI model first"}
                onChange={(e) => setInput(e.target.value)}
                onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); send(); } }}
                style={{ flex: 1, resize: "none", padding: "10px 12px", fontSize: 14, fontFamily: "inherit" }}
              />
              {busy
                ? <button className="glass-btn glass-btn-ghost" style={{ padding: "10px 16px" }} onClick={stop}>■ Stop</button>
                : <button className="glass-btn glass-btn-primary" style={{ padding: "10px 16px" }} disabled={!hasModel || !input.trim()} onClick={() => send()}>Send</button>}
            </div>
            <div style={{ fontSize: 11, color: "rgba(255,255,255,0.4)", marginTop: 6 }}>
              {data?.ai?.hosted
                ? `Your financial summary is sent to your AI provider (${data.ai.model}) with each question.`
                : data?.ai?.model ? `Answered by ${data.ai.model} on your own Ollama — nothing leaves your network.` : ""}
              {" "}General budgeting help, not financial advice.
            </div>
          </div>
        </GlassCard>
      </div>
    </div>
  );
}
