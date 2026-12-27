// One place that talks to the language model — Ollama, or any OpenAI-compatible
// API — so every feature behaves the same whatever model is configured.
//
// Models differ in ways that break naive parsing, and a self-hosted app cannot
// assume which one is set:
//   - A *thinking* model puts its answer in `thinking` and leaves `response`
//     empty, so JSON.parse(response) throws and a whole batch silently fails.
//   - Constraining output with `format:"json"` returns an empty response from
//     some vision models, while it is what keeps text models reliable.
//   - Reasoning consumes the token budget, so an answer can be cut off entirely.
//   - Field names and JSON shapes drift between models and between runs.
//
// Everything below exists to absorb those differences rather than to serve one
// model well.

const REQUEST_TIMEOUT_MS = 180000;

// Pulls the first complete JSON object or array out of free text. Thinking
// models wrap the answer in prose, so the whole reply is rarely valid JSON.
function extractJson(text) {
  if (!text) return null;
  for (const [open, close] of [["{", "}"], ["[", "]"]]) {
    const start = text.indexOf(open);
    if (start === -1) continue;
    let depth = 0;
    for (let i = start; i < text.length; i++) {
      if (text[i] === open) depth++;
      else if (text[i] === close) {
        depth--;
        if (depth === 0) {
          try {
            return JSON.parse(text.slice(start, i + 1));
          } catch {
            break; // malformed; fall through to the other bracket type
          }
        }
      }
    }
  }
  return null;
}

async function post(url, body) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  try {
    const response = await fetch(`${url}/api/generate`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      signal: controller.signal,
      body: JSON.stringify(body),
    });
    if (!response.ok) {
      const text = await response.text().catch(() => "");
      const error = new Error(`Ollama returned HTTP ${response.status}`);
      error.body = text;
      error.status = response.status;
      throw error;
    }
    return await response.json();
  } catch (err) {
    if (err.name === "AbortError") {
      throw new Error("The model took too long to answer");
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

// One Ollama call, reduced to what generateJson needs to decide what to do next.
async function ollamaAttempt({ url, model, prompt, images }, { withFormat, budget }) {
  const data = await post(url, {
    model,
    prompt,
    ...(images && images.length ? { images } : {}),
    stream: false,
    // Honoured by some models, ignored by others; harmless either way and it
    // makes the ones that respect it far faster.
    think: false,
    // Constraining output empties the reply on some vision models, so the
    // image path can turn it off; on text it is what keeps models reliable.
    ...(withFormat ? { format: "json" } : {}),
    options: { temperature: 0, num_predict: budget },
  });
  // A thinking model leaves `response` empty and puts everything in `thinking`
  return {
    parsed: extractJson(data.response) || extractJson(data.thinking),
    truncated: data.done_reason === "length",
    thoughtLength: (data.thinking || "").length,
  };
}

// ── OpenAI-compatible providers ──────────────────────────────────────────────
// The same /chat/completions API is spoken by OpenAI, OpenRouter, Groq, Mistral,
// LM Studio, vLLM and others, but they disagree on details. OpenAI's reasoning
// models reject `temperature` other than 1 and the old `max_tokens`; some
// servers only know `max_tokens`; some lack JSON mode. Rather than keep a table
// of who accepts what, a 400 that names a parameter switches that parameter for
// this model and the call is retried — and remembered, so it happens once.
const openAiQuirks = new Map(); // `${url}|${model}` -> { noTemperature, legacyMaxTokens, noJsonMode }

// Receipts arrive as bare base64; the data URL needs the real image type.
function imageDataUrl(base64) {
  const type = base64.startsWith("/9j/") ? "image/jpeg"
    : base64.startsWith("iVBOR") ? "image/png"
    : base64.startsWith("UklGR") ? "image/webp"
    : base64.startsWith("R0lGOD") ? "image/gif"
    : "image/jpeg";
  return `data:${type};base64,${base64}`;
}

function providerErrorMessage(err, { url, model }) {
  let detail = "";
  try { detail = JSON.parse(err.body).error?.message || ""; } catch { detail = (err.body || "").slice(0, 200); }
  if (err.status === 401 || err.status === 403) {
    return "The AI provider rejected the API key. Check it under Settings → AI.";
  }
  if (err.status === 404) return `The model "${model}" was not found at ${url}.${detail ? ` (${detail})` : ""}`;
  if (err.status === 429) {
    return `The AI provider refused the request: rate limit or quota reached.${detail ? ` (${detail})` : ""}`;
  }
  return `The AI provider returned HTTP ${err.status}${detail ? `: ${detail}` : ""}`;
}

async function openAiRequest({ url, apiKey, body }) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  try {
    const response = await fetch(`${url}/chat/completions`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...(apiKey ? { Authorization: `Bearer ${apiKey}` } : {}),
      },
      signal: controller.signal,
      body: JSON.stringify(body),
    });
    if (!response.ok) {
      const error = new Error(`AI provider returned HTTP ${response.status}`);
      error.body = await response.text().catch(() => "");
      error.status = response.status;
      throw error;
    }
    return await response.json();
  } catch (err) {
    if (err.name === "AbortError") throw new Error("The model took too long to answer");
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

// Which request parameter a 400 complains about, if it names one we can drop.
function quirkFromError(err) {
  const text = `${err.body || ""}`.toLowerCase();
  if (err.status !== 400 && err.status !== 422) return null;
  if (/temperature/.test(text)) return "noTemperature";
  if (/max_completion_tokens/.test(text)) return "legacyMaxTokens";
  if (/response_format|json_object|json mode/.test(text)) return "noJsonMode";
  return null;
}

async function openAiAttempt({ url, apiKey, model, prompt, images }, { withFormat, budget }) {
  const key = `${url}|${model}`;
  const quirks = { ...(openAiQuirks.get(key) || {}) };
  const content = images && images.length
    ? [{ type: "text", text: prompt }, ...images.map((b) => ({ type: "image_url", image_url: { url: imageDataUrl(b) } }))]
    : prompt;

  for (let tries = 0; tries < 4; tries++) {
    const body = {
      model,
      messages: [
        // JSON mode at OpenAI requires the word "JSON" in the messages
        { role: "system", content: "Reply with a single JSON value only, no prose and no code fences." },
        { role: "user", content },
      ],
      ...(quirks.noTemperature ? {} : { temperature: 0 }),
      [quirks.legacyMaxTokens ? "max_tokens" : "max_completion_tokens"]: budget,
      ...(withFormat && !quirks.noJsonMode ? { response_format: { type: "json_object" } } : {}),
    };
    let data;
    try {
      data = await openAiRequest({ url, apiKey, body });
    } catch (err) {
      const quirk = err.status ? quirkFromError(err) : null;
      if (quirk && !quirks[quirk]) {
        quirks[quirk] = true;
        openAiQuirks.set(key, quirks);
        continue;
      }
      if (err.status) {
        const wrapped = new Error(providerErrorMessage(err, { url, model }));
        wrapped.body = err.body;
        wrapped.status = err.status;
        throw wrapped;
      }
      throw err;
    }
    const choice = (data.choices || [])[0] || {};
    const message = choice.message || {};
    const text = Array.isArray(message.content)
      ? message.content.map((part) => part.text || "").join("")
      : message.content || "";
    // Reasoning-capable servers (DeepSeek, Ollama's compatible endpoint) put
    // the thinking in a side field; the answer can end up there too.
    const reasoning = message.reasoning_content || message.reasoning || "";
    return {
      parsed: extractJson(text) || extractJson(reasoning),
      truncated: choice.finish_reason === "length",
      thoughtLength: reasoning.length,
    };
  }
  throw new Error(`The model "${model}" rejected every request format that was tried`);
}

// Asks the model for JSON and returns it parsed, whatever shape the model
// chose to answer in. Throws with a message that names the actual cause.
// `provider` is "ollama" (default) or "openai" for any OpenAI-compatible API.
async function generateJson({ provider = "ollama", url, apiKey, model, prompt, images, constrain = true, numPredict = 1200 }) {
  if (!model) throw new Error("No model configured — set one in Settings first");

  const isImage = !!(images && images.length);
  const isOpenAi = provider === "openai";
  const call = (options) => (isOpenAi ? openAiAttempt : ollamaAttempt)({ url, apiKey, model, prompt, images }, options);
  // A hosted reasoning model counts its hidden reasoning against the cap, so it
  // gets more room. It is a ceiling, not a target: a plain model stops early.
  const firstBudget = isOpenAi ? Math.max(numPredict * 3, 3000) : numPredict;

  let last;
  try {
    last = await call({ withFormat: constrain, budget: firstBudget });
  } catch (err) {
    if (isImage && /does not support|image|vision/i.test(err.body || err.message || "")) {
      throw new Error(
        isOpenAi
          ? `The model "${model}" cannot read images. Choose a vision-capable model in Settings → AI, for example gpt-4o-mini. PDFs are read as text and need no vision model.`
          : `The model "${model}" cannot read images. Choose a vision model in Settings — for example qwen3-vl. PDFs are read as text and need no vision model.`
      );
    }
    throw err;
  }
  if (last.parsed) return last.parsed;

  // Nothing usable. The two causes worth retrying differ, so handle both:
  // a reply cut off mid-answer needs a bigger budget; an empty reply under a
  // format constraint usually means the model dislikes the constraint.
  const retry = last.truncated
    ? { withFormat: constrain, budget: firstBudget * 3 }
    : { withFormat: !constrain, budget: firstBudget * 2 };

  const second = await call(retry).catch(() => null);
  if (second?.parsed) return second.parsed;

  if (last.truncated) {
    throw new Error(
      `The model "${model}" ran out of room before answering — it spent the whole budget reasoning. A model without a thinking mode handles this far better.`
    );
  }
  if (last.thoughtLength > 0) {
    throw new Error(
      `The model "${model}" reasoned but never gave an answer. Try a model without a thinking mode for this.`
    );
  }
  throw new Error(`The model "${model}" did not return readable data`);
}

// Small models answer with a bare array, the wrapper they were asked for, or a
// differently named wrapper. All three are accepted.
function unwrap(parsed, key) {
  if (Array.isArray(parsed)) return parsed;
  if (!parsed || typeof parsed !== "object") return [];
  if (Array.isArray(parsed[key])) return parsed[key];
  return Object.values(parsed).find((v) => Array.isArray(v)) || [];
}

// Values come back under whichever name the model felt like using.
function pick(obj, ...names) {
  for (const name of names) {
    if (obj[name] !== undefined && obj[name] !== null && obj[name] !== "") return obj[name];
  }
  return null;
}

// ── Streaming chat (the Assistant) ───────────────────────────────────────────
// A conversation in free text rather than JSON, streamed so the answer appears
// as it is written and no proxy timeout is hit on a long one. Yields
// { type: "text", text } for answer text and { type: "thinking" } while a
// reasoning model is still thinking. Same providers and quirks as generateJson.
const IDLE_TIMEOUT_MS = 120000; // between two chunks, not for the whole answer

// Reads a fetch body line by line, failing if it goes quiet for too long.
async function* lines(response, controller) {
  const decoder = new TextDecoder();
  let buffer = "";
  let timer;
  const arm = () => { clearTimeout(timer); timer = setTimeout(() => controller.abort(), IDLE_TIMEOUT_MS); };
  arm();
  try {
    for await (const chunk of response.body) {
      arm();
      buffer += decoder.decode(chunk, { stream: true });
      let nl;
      while ((nl = buffer.indexOf("\n")) >= 0) {
        const line = buffer.slice(0, nl).trim();
        buffer = buffer.slice(nl + 1);
        if (line) yield line;
      }
    }
    if (buffer.trim()) yield buffer.trim();
  } finally {
    clearTimeout(timer);
  }
}

// Some models (DeepSeek-R1 and kin) write their reasoning inline as
// <think>…</think>; that is not part of the answer.
function thinkFilter() {
  let inThink = false;
  return (text) => {
    let out = "";
    let rest = text;
    while (rest) {
      if (inThink) {
        const end = rest.indexOf("</think>");
        if (end < 0) return { text: out, thinking: true };
        inThink = false;
        rest = rest.slice(end + 8);
      } else {
        const start = rest.indexOf("<think>");
        if (start < 0) { out += rest; break; }
        out += rest.slice(0, start);
        inThink = true;
        rest = rest.slice(start + 7);
      }
    }
    return { text: out, thinking: inThink };
  };
}

async function openStream(fetchUrl, headers, body, signal) {
  const controller = new AbortController();
  if (signal) signal.addEventListener("abort", () => controller.abort(), { once: true });
  const response = await fetch(fetchUrl, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...headers },
    signal: controller.signal,
    body: JSON.stringify(body),
  });
  if (!response.ok) {
    const error = new Error(`HTTP ${response.status}`);
    error.body = await response.text().catch(() => "");
    error.status = response.status;
    throw error;
  }
  return { response, controller };
}

async function* ollamaStream({ url, model, messages, numPredict, signal }) {
  let opened;
  try {
    opened = await openStream(`${url}/api/chat`, {}, {
      model, messages, stream: true, think: false,
      options: { temperature: 0.3, num_predict: numPredict },
    }, signal);
  } catch (err) {
    if (err.status === 404) throw new Error(`The model "${model}" is not installed in Ollama (ollama pull ${model}).`);
    if (err.status) throw new Error(`Ollama returned HTTP ${err.status}${err.body ? `: ${err.body.slice(0, 200)}` : ""}`);
    throw new Error(`Could not reach Ollama at ${url} (${err.cause?.code || err.message}).`);
  }
  const filter = thinkFilter();
  for await (const line of lines(opened.response, opened.controller)) {
    let data;
    try { data = JSON.parse(line); } catch { continue; }
    if (data.error) throw new Error(`Ollama: ${data.error}`);
    if (data.message?.thinking) yield { type: "thinking" };
    if (data.message?.content) {
      const { text, thinking } = filter(data.message.content);
      if (text) yield { type: "text", text };
      else if (thinking) yield { type: "thinking" };
    }
    if (data.done && data.done_reason === "length") yield { type: "truncated" };
  }
}

async function* openAiStream({ url, apiKey, model, messages, numPredict, signal }) {
  const key = `${url}|${model}`;
  const quirks = { ...(openAiQuirks.get(key) || {}) };
  let opened;
  for (let tries = 0; tries < 4 && !opened; tries++) {
    try {
      opened = await openStream(`${url}/chat/completions`, apiKey ? { Authorization: `Bearer ${apiKey}` } : {}, {
        model, messages, stream: true,
        ...(quirks.noTemperature ? {} : { temperature: 0.3 }),
        // Hidden reasoning counts against the cap on reasoning models
        [quirks.legacyMaxTokens ? "max_tokens" : "max_completion_tokens"]: Math.max(numPredict * 3, 4000),
      }, signal);
    } catch (err) {
      const quirk = err.status ? quirkFromError(err) : null;
      if (quirk && !quirks[quirk]) { quirks[quirk] = true; openAiQuirks.set(key, quirks); continue; }
      if (err.status) throw new Error(providerErrorMessage(err, { url, model }));
      throw new Error(`Could not reach the AI provider at ${url} (${err.cause?.code || err.message}).`);
    }
  }
  if (!opened) throw new Error(`The model "${model}" rejected every request format that was tried`);
  const filter = thinkFilter();
  for await (const line of lines(opened.response, opened.controller)) {
    if (!line.startsWith("data:")) continue;
    const payload = line.slice(5).trim();
    if (payload === "[DONE]") break;
    let data;
    try { data = JSON.parse(payload); } catch { continue; }
    if (data.error) throw new Error(`AI provider: ${data.error.message || data.error}`);
    const choice = (data.choices || [])[0] || {};
    const delta = choice.delta || {};
    if (delta.reasoning_content || delta.reasoning) yield { type: "thinking" };
    const content = Array.isArray(delta.content) ? delta.content.map((p) => p.text || "").join("") : delta.content;
    if (content) {
      const { text, thinking } = filter(content);
      if (text) yield { type: "text", text };
      else if (thinking) yield { type: "thinking" };
    }
    if (choice.finish_reason === "length") yield { type: "truncated" };
  }
}

// messages: [{ role: "system"|"user"|"assistant", content }]
async function* streamChat({ provider = "ollama", url, apiKey, model, messages, numPredict = 1500, signal }) {
  if (!model) throw new Error("No model configured — set one in Settings → AI first");
  const source = provider === "openai"
    ? openAiStream({ url, apiKey, model, messages, numPredict, signal })
    : ollamaStream({ url, model, messages, numPredict, signal });
  let wrote = false;
  for await (const event of source) {
    if (event.type === "text") wrote = true;
    yield event;
  }
  if (!wrote) throw new Error(`The model "${model}" gave no answer — a reasoning model can spend its whole budget thinking. Try a non-reasoning model in Settings → AI.`);
}

module.exports = { generateJson, streamChat, extractJson, unwrap, pick };
