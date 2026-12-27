// The Assistant: insights computed from the user's data, and a chat with the
// configured AI model that is given those same figures as context.
const express = require("express");
const { PrismaClient } = require("@prisma/client");
const { buildFacts, insightsFrom, systemPrompt } = require("../services/assistant");
const { getConfig } = require("../services/ai");
const { streamChat } = require("../services/ollama");

const router = express.Router();
const prisma = new PrismaClient();

const HISTORY = 12; // earlier messages sent along, so follow-up questions work

// GET /assistant/insights — findings computed by FinTrack itself (no model)
router.get("/insights", async (req, res) => {
  try {
    const [facts, config] = await Promise.all([buildFacts(), getConfig()]);
    res.json({
      insights: insightsFrom(facts),
      hasData: facts.hasData,
      ai: { provider: config.provider, model: config.model || null, hosted: config.provider === "openai" },
      summary: {
        currency: facts.currency,
        totalBalance: facts.totalBalance,
        averages: facts.averages,
        subscriptionsPerMonth: [...facts.subscriptions.tracked, ...facts.subscriptions.detected].reduce((s, x) => s + x.perMonth, 0),
      },
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.get("/conversations", async (req, res) => {
  const list = await prisma.chatConversation.findMany({
    orderBy: { updatedAt: "desc" },
    take: 50,
    include: { _count: { select: { messages: true } } },
  });
  res.json(list.map((c) => ({ id: c.id, title: c.title, updatedAt: c.updatedAt, messages: c._count.messages })));
});

router.get("/conversations/:id", async (req, res) => {
  const c = await prisma.chatConversation.findUnique({
    where: { id: req.params.id },
    include: { messages: { orderBy: { createdAt: "asc" } } },
  });
  if (!c) return res.status(404).json({ error: "Conversation not found" });
  res.json(c);
});

router.delete("/conversations/:id", async (req, res) => {
  await prisma.chatConversation.delete({ where: { id: req.params.id } }).catch(() => null);
  res.json({ ok: true });
});

// POST /assistant/chat { conversationId?, message }
// Streams newline-delimited JSON events: conversation, thinking, text, done,
// error. The answer is saved once complete (or as far as it got).
router.post("/chat", async (req, res) => {
  const message = String(req.body?.message || "").trim();
  if (!message) return res.status(400).json({ error: "Type a question first" });
  if (message.length > 4000) return res.status(400).json({ error: "That message is too long" });

  const config = await getConfig();
  if (!config.model) return res.status(400).json({ error: "No AI model configured — choose one in Settings → AI" });

  let conversation = req.body.conversationId
    ? await prisma.chatConversation.findUnique({ where: { id: req.body.conversationId } })
    : null;
  const isNew = !conversation;
  if (!conversation) {
    const title = message.length > 60 ? `${message.slice(0, 57)}…` : message;
    conversation = await prisma.chatConversation.create({ data: { title } });
  }
  const earlier = await prisma.chatMessage.findMany({
    where: { conversationId: conversation.id },
    orderBy: { createdAt: "desc" },
    take: HISTORY,
  });
  await prisma.chatMessage.create({ data: { conversationId: conversation.id, role: "user", content: message } });

  // Stream straight through nginx: no buffering, no compression
  res.status(200);
  res.setHeader("Content-Type", "application/x-ndjson; charset=utf-8");
  res.setHeader("Cache-Control", "no-cache, no-transform");
  res.setHeader("X-Accel-Buffering", "no");
  res.flushHeaders?.();
  const send = (event) => res.write(JSON.stringify(event) + "\n");
  send({ type: "conversation", id: conversation.id, title: conversation.title });

  // Stop the model when the browser goes away (tab closed, Stop pressed)
  const abort = new AbortController();
  res.on("close", () => { if (!res.writableEnded) abort.abort(); });

  let answer = "";
  let failure = null;
  try {
    const facts = await buildFacts();
    const messages = [
      { role: "system", content: systemPrompt(facts, config.language) },
      ...earlier.reverse().map((m) => ({ role: m.role, content: m.content })),
      { role: "user", content: message },
    ];
    for await (const event of streamChat({ ...config, messages, numPredict: 1500, signal: abort.signal })) {
      if (event.type === "text") answer += event.text;
      if (!abort.signal.aborted) send(event);
    }
  } catch (err) {
    failure = abort.signal.aborted ? null : err.message;
  }

  if (answer.trim()) {
    const saved = await prisma.chatMessage.create({
      data: { conversationId: conversation.id, role: "assistant", content: answer + (abort.signal.aborted ? "\n\n_(stopped)_" : "") },
    });
    await prisma.chatConversation.update({ where: { id: conversation.id }, data: { updatedAt: new Date() } });
    if (!abort.signal.aborted) send({ type: "done", messageId: saved.id });
  }
  if (failure && !abort.signal.aborted) send({ type: "error", message: failure });
  // A first question that got no answer at all leaves no empty chat behind
  if (!answer.trim() && isNew) {
    await prisma.chatConversation.delete({ where: { id: conversation.id } }).catch(() => null);
  }
  res.end();
});

module.exports = router;
