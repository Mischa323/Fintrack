// The Assistant: what FinTrack knows about the user's money, condensed.
//
// buildFacts() computes the figures straight from the database — nothing here
// is guessed by a model. insightsFrom() turns them into plain findings for the
// Assistant page (savings opportunities, price rises, spikes, duplicates), and
// contextText() writes the same facts as compact text for the model, so its
// advice rests on real numbers instead of on what it imagines.
const { PrismaClient } = require("@prisma/client");

const prisma = new PrismaClient();

const DAY = 86400000;
const MONTHLY_FACTOR = { DAILY: 30.44, WEEKLY: 4.345, BIWEEKLY: 2.1725, MONTHLY: 1, QUARTERLY: 1 / 3, YEARLY: 1 / 12 };
const round = (n) => Math.round(n * 100) / 100;
const monthKey = (d) => `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
const median = (xs) => {
  const s = [...xs].sort((a, b) => a - b);
  return s.length ? (s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2) : 0;
};

// "BEA, Apple Pay ALBERT HEIJN 1234,PAS 089 NR:..." and "ALBERT HEIJN 5678"
// should count as the same merchant: drop bank boilerplate, numbers and
// punctuation, keep the first meaningful words.
const NOISE = new Set(["bea", "gea", "apple", "pay", "google", "pas", "nr", "betaalautomaat", "ideal", "sepa",
  "incasso", "overboeking", "periodieke", "via", "the", "bv", "b.v.", "nv", "ccv", "sumup", "zettle", "eur", "term",
  "com", "nl", "de", "eu", "net", "www", "ab", "ltd", "inc", "gmbh"]);
function merchantKey(description) {
  const words = String(description || "")
    .toLowerCase()
    .replace(/https?:\/\/\S+/g, " ")
    .replace(/[^a-zà-ÿ ]+/g, " ")
    .split(/\s+/)
    .filter((w) => w.length > 1 && !NOISE.has(w));
  return words.slice(0, 2).join(" ");
}
const titleCase = (s) => s.replace(/\b\w/g, (c) => c.toUpperCase());

async function buildFacts() {
  const now = new Date();
  const startOfMonth = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
  const yearAgo = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 12, 1));

  const [settings, accounts, categories, txs, recurring, goals, loans] = await Promise.all([
    prisma.settings.findUnique({ where: { id: "singleton" } }).catch(() => null),
    prisma.account.findMany({ orderBy: [{ sortOrder: "asc" }, { createdAt: "asc" }] }),
    prisma.category.findMany({ select: { id: true, name: true } }),
    prisma.transaction.findMany({
      where: { date: { gte: yearAgo }, type: { in: ["INCOME", "EXPENSE"] } },
      select: { id: true, amount: true, type: true, date: true, description: true, categoryId: true, accountId: true },
      orderBy: { date: "asc" },
    }),
    prisma.recurringTransaction.findMany({ where: { active: true } }),
    prisma.goal.findMany(),
    prisma.loan.findMany({ where: { archived: false }, include: { payments: true } }),
  ]);

  const currency = settings?.defaultCurrency || "EUR";
  const catName = new Map(categories.map((c) => [c.id, c.name]));
  const rows = txs.map((t) => ({ ...t, amount: Math.abs(Number(t.amount)), date: new Date(t.date) }));

  // ── Month by month (last 12 full months + this month so far) ──
  const months = [];
  for (let i = 12; i >= 0; i--) {
    const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - i, 1));
    months.push({ month: monthKey(d), income: 0, expenses: 0 });
  }
  const byMonth = new Map(months.map((m) => [m.month, m]));
  for (const t of rows) {
    const m = byMonth.get(monthKey(t.date));
    if (!m) continue;
    if (t.type === "INCOME") m.income += t.amount; else m.expenses += t.amount;
  }
  months.forEach((m) => { m.income = round(m.income); m.expenses = round(m.expenses); m.net = round(m.income - m.expenses); });
  const full = months.slice(0, -1); // completed months only
  const last3 = full.slice(-3);
  const income3 = last3.reduce((s, m) => s + m.income, 0) / (last3.length || 1);
  const expenses3 = last3.reduce((s, m) => s + m.expenses, 0) / (last3.length || 1);

  // ── Categories: last 3 full months vs the 3 before ──
  const recentFrom = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 3, 1));
  const priorFrom = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 6, 1));
  const cat = new Map();
  for (const t of rows) {
    if (t.type !== "EXPENSE" || t.date >= startOfMonth || t.date < priorFrom) continue;
    const name = catName.get(t.categoryId) || "Uncategorised";
    const c = cat.get(name) || { category: name, recent: 0, prior: 0 };
    if (t.date >= recentFrom) c.recent += t.amount; else c.prior += t.amount;
    cat.set(name, c);
  }
  const categoryTrend = [...cat.values()]
    .map((c) => ({ category: c.category, perMonth: round(c.recent / 3), previousPerMonth: round(c.prior / 3) }))
    .sort((a, b) => b.perMonth - a.perMonth);

  // ── Merchants: spend over the last 90 days ──
  const since90 = new Date(now - 90 * DAY);
  const merch = new Map();
  for (const t of rows) {
    if (t.type !== "EXPENSE" || t.date < since90) continue;
    const key = merchantKey(t.description);
    if (!key) continue;
    const m = merch.get(key) || { merchant: titleCase(key), total: 0, count: 0 };
    m.total += t.amount; m.count++;
    merch.set(key, m);
  }
  const topMerchants = [...merch.values()].map((m) => ({ ...m, total: round(m.total) }))
    .sort((a, b) => b.total - a.total).slice(0, 12);

  // ── Recurring payments: the ones set up in FinTrack, and ones that look like it ──
  const tracked = recurring.filter((r) => r.type === "EXPENSE").map((r) => ({
    name: r.description,
    amount: round(Math.abs(Number(r.amount))),
    frequency: r.frequency,
    perMonth: round(Math.abs(Number(r.amount)) * (MONTHLY_FACTOR[r.frequency] ?? 1)),
  }));
  const trackedKeys = new Set(recurring.map((r) => merchantKey(r.description)));

  // A merchant charged in at least 3 of the last 4 full months, at amounts
  // within 20% of each other, is very likely a subscription or a fixed bill.
  const fourMonthsAgo = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 4, 1));
  const charges = new Map();
  for (const t of rows) {
    if (t.type !== "EXPENSE" || t.date < priorFrom) continue;
    const key = merchantKey(t.description);
    if (!key) continue;
    (charges.get(key) || charges.set(key, []).get(key)).push(t);
  }
  const detected = [];
  const priceChanges = [];
  for (const [key, list] of charges) {
    const recent = list.filter((t) => t.date >= fourMonthsAgo && t.date < startOfMonth);
    const monthsHit = new Set(recent.map((t) => monthKey(t.date)));
    if (monthsHit.size < 3) continue;
    // One charge per month: a supermarket visited weekly is not a subscription
    if (recent.length > monthsHit.size + 1) continue;
    // A fixed price, possibly changed once (a price rise): every charge is
    // within 5% of the first one or of the last one, in that order. A takeaway
    // ordered monthly at a different amount each time is not a subscription.
    const amounts = recent.map((t) => t.amount);
    const near = (a, b) => Math.abs(a - b) / b <= 0.05;
    const first = amounts[0], lastAmt = amounts[amounts.length - 1];
    const step = amounts.findIndex((a) => !near(a, first));
    if (step >= 0 && !amounts.slice(step).every((a) => near(a, lastAmt))) continue;
    const latest = list[list.length - 1];
    const entry = { name: titleCase(key), perMonth: round(latest.amount), lastAmount: round(latest.amount), lastDate: latest.date.toISOString().slice(0, 10) };
    if (!trackedKeys.has(key)) detected.push(entry);
    // Price rise: the current price clearly above what it used to be, dated
    // from the first charge at the new price
    let start = list.length - 1;
    while (start > 0 && near(list[start - 1].amount, latest.amount)) start--;
    const before = median(list.slice(Math.max(0, start - 4), start).map((t) => t.amount));
    if (start >= 2 && latest.amount > before * 1.05 && latest.amount - before >= 1) {
      priceChanges.push({ name: titleCase(key), from: round(before), to: round(latest.amount), since: list[start].date.toISOString().slice(0, 10) });
    }
  }
  detected.sort((a, b) => b.perMonth - a.perMonth);

  // ── Possible double charges in the last 60 days ──
  const since60 = new Date(now - 60 * DAY);
  const duplicates = [];
  const recentExp = rows.filter((t) => t.type === "EXPENSE" && t.date >= since60);
  for (let i = 0; i < recentExp.length; i++) {
    for (let j = i + 1; j < recentExp.length; j++) {
      const a = recentExp[i], b = recentExp[j];
      if (b.date - a.date > 2 * DAY) break;
      if (a.amount === b.amount && a.amount >= 5 && a.description === b.description && a.id !== b.id) {
        duplicates.push({ description: a.description, amount: round(a.amount), dates: [a.date, b.date].map((d) => d.toISOString().slice(0, 10)) });
      }
    }
  }

  // ── This month so far vs a normal month ──
  const thisMonth = months[months.length - 1];
  const dayOfMonth = now.getUTCDate();
  const daysInMonth = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 0)).getUTCDate();

  return {
    today: now.toISOString().slice(0, 10),
    currency,
    accounts: accounts.map((a) => ({ name: a.name, type: a.type, group: a.groupName || null, balance: round(Number(a.balance)), currency: a.currency })),
    totalBalance: round(accounts.reduce((s, a) => s + Number(a.balance), 0)),
    months,
    averages: {
      income: round(income3),
      expenses: round(expenses3),
      savingsRate: income3 > 0 ? Math.round(((income3 - expenses3) / income3) * 100) : null,
    },
    thisMonth: { ...thisMonth, dayOfMonth, daysInMonth },
    categoryTrend,
    topMerchants,
    subscriptions: { tracked, detected: detected.slice(0, 15) },
    priceChanges: priceChanges.slice(0, 10),
    duplicates: duplicates.slice(0, 10),
    goals: goals.map((g) => ({
      name: g.name, target: round(Number(g.targetAmount)), saved: round(Number(g.savedAmount)),
      targetDate: g.targetDate ? new Date(g.targetDate).toISOString().slice(0, 10) : null,
    })),
    loans: loans.map((l) => {
      const repaid = l.payments.reduce((s, p) => s + Number(p.amount), 0);
      return { person: l.person, outstanding: round(Number(l.principal) - repaid), dueDate: l.dueDate ? new Date(l.dueDate).toISOString().slice(0, 10) : null };
    }).filter((l) => l.outstanding > 0.005),
    hasData: rows.length > 0,
  };
}

// Findings worth a look, strongest first. Each carries a question the user can
// hand to the Assistant to dig in.
function insightsFrom(f) {
  const money = (n) => new Intl.NumberFormat("nl-NL", { style: "currency", currency: f.currency }).format(n);
  const out = [];

  const subs = [...f.subscriptions.tracked, ...f.subscriptions.detected];
  const subsMonthly = subs.reduce((s, x) => s + x.perMonth, 0);
  if (subs.length) {
    out.push({
      kind: "subscriptions", tone: "info", icon: "🔁",
      title: `${subs.length} recurring payment${subs.length === 1 ? "" : "s"}: ${money(subsMonthly)}/month`,
      detail: `${money(subsMonthly * 12)} a year. Largest: ${subs.sort((a, b) => b.perMonth - a.perMonth).slice(0, 3).map((s) => `${s.name} (${money(s.perMonth)})`).join(", ")}.`,
      amountMonthly: round(subsMonthly),
      ask: "Bekijk mijn abonnementen en vaste lasten. Welke kan ik opzeggen of goedkoper krijgen, en hoeveel scheelt dat per jaar?",
    });
  }
  for (const d of f.subscriptions.detected.slice(0, 3)) {
    out.push({
      kind: "untracked", tone: "info", icon: "🧾",
      title: `Regular payment: ${d.name} (${money(d.perMonth)}/month)`,
      detail: `Same amount in at least 3 of the last 4 months, not set up under Recurring yet. Last charge ${money(d.lastAmount)} on ${d.lastDate}.`,
      amountMonthly: d.perMonth,
      ask: `Ik betaal elke maand ongeveer ${money(d.perMonth)} aan ${d.name}. Is dat de moeite waard of zijn er goedkopere alternatieven?`,
    });
  }
  for (const p of f.priceChanges.slice(0, 3)) {
    out.push({
      kind: "price", tone: "warn", icon: "📈",
      title: `${p.name} went up: ${money(p.from)} → ${money(p.to)}`,
      detail: `Since ${p.since} — ${money((p.to - p.from) * 12)} more a year if it stays.`,
      amountMonthly: round(p.to - p.from),
      ask: `${p.name} is duurder geworden van ${money(p.from)} naar ${money(p.to)}. Wat kan ik doen: overstappen, onderhandelen of opzeggen?`,
    });
  }
  const spikes = f.categoryTrend
    .filter((c) => c.previousPerMonth > 0 && c.perMonth - c.previousPerMonth >= 25 && c.perMonth / c.previousPerMonth >= 1.25)
    .sort((a, b) => (b.perMonth - b.previousPerMonth) - (a.perMonth - a.previousPerMonth))
    .slice(0, 3);
  for (const c of spikes) {
    const pct = Math.round((c.perMonth / c.previousPerMonth - 1) * 100);
    out.push({
      kind: "spike", tone: "warn", icon: "⚠️",
      title: `${c.category} up ${pct}%: ${money(c.previousPerMonth)} → ${money(c.perMonth)}/month`,
      detail: "Last 3 months compared with the 3 before.",
      amountMonthly: round(c.perMonth - c.previousPerMonth),
      ask: `Mijn uitgaven aan ${c.category} zijn gestegen van ${money(c.previousPerMonth)} naar ${money(c.perMonth)} per maand. Waar komt dat door en hoe krijg ik het weer omlaag?`,
    });
  }
  for (const d of f.duplicates.slice(0, 2)) {
    out.push({
      kind: "duplicate", tone: "warn", icon: "⧉",
      title: `Possibly charged twice: ${d.description.slice(0, 40)} (${money(d.amount)})`,
      detail: `Same amount and description on ${d.dates.join(" and ")}. Worth checking with the merchant or your bank.`,
      ask: null,
    });
  }
  if (f.averages.savingsRate != null) {
    const r = f.averages.savingsRate;
    out.push({
      kind: "savings", tone: r < 10 ? "warn" : "good", icon: r < 10 ? "🐷" : "💪",
      title: `Savings rate: ${r}% of income`,
      detail: `Average of the last 3 months: ${money(f.averages.income)} in, ${money(f.averages.expenses)} out.`,
      ask: "Maak een realistisch spaarplan op basis van mijn inkomsten en uitgaven. Hoeveel kan ik per maand opzij zetten en waar haal ik dat vandaan?",
    });
  }
  const tm = f.thisMonth;
  if (tm.dayOfMonth >= 5 && f.averages.expenses > 0) {
    const projected = (tm.expenses / tm.dayOfMonth) * tm.daysInMonth;
    if (projected > f.averages.expenses * 1.15) {
      out.push({
        kind: "pace", tone: "warn", icon: "⏱",
        title: `On pace to spend ${money(projected)} this month`,
        detail: `${money(tm.expenses)} so far on day ${tm.dayOfMonth}; a normal month is ${money(f.averages.expenses)}.`,
        ask: "Ik geef deze maand meer uit dan normaal. Waar gaat het heen en hoe blijf ik de rest van de maand binnen budget?",
      });
    }
  }
  // The biggest merchant whose spending varies (rent and subscriptions are
  // covered above and are not something to "spend less at")
  const fixed = new Set([...f.subscriptions.tracked, ...f.subscriptions.detected].map((s) => merchantKey(s.name)));
  const m = f.topMerchants.find((x) => !fixed.has(merchantKey(x.merchant)) && x.count >= 2);
  if (m) {
    out.push({
      kind: "merchant", tone: "info", icon: "🏪",
      title: `Most spent at ${m.merchant}: ${money(m.total)} in 90 days`,
      detail: `${m.count} payments, about ${money(m.total / 3)} a month.`,
      ask: `Ik geef veel uit bij ${m.merchant} (${money(m.total)} in 90 dagen). Hoe kan ik daar op besparen?`,
    });
  }
  return out;
}

// The facts as compact text for the model's system prompt.
function contextText(f) {
  const money = (n) => `${n.toFixed(2)} ${f.currency}`;
  const L = [];
  L.push(`Today: ${f.today}. Currency: ${f.currency}.`);
  L.push(`Accounts (total ${money(f.totalBalance)}): ${f.accounts.map((a) => `${a.name} [${a.type}${a.group ? `, ${a.group}` : ""}] ${money(a.balance)}`).join("; ")}`);
  const firstActive = f.months.findIndex((m) => m.income || m.expenses);
  const shown = firstActive < 0 ? [] : f.months.slice(firstActive);
  L.push(`Monthly income/expenses (oldest first, last entry is this month so far): ${shown.map((m) => `${m.month} +${m.income.toFixed(0)}/-${m.expenses.toFixed(0)}`).join(", ")}`);
  L.push(`Average of last 3 full months: income ${money(f.averages.income)}, expenses ${money(f.averages.expenses)}, savings rate ${f.averages.savingsRate ?? "n/a"}%.`);
  L.push(`This month so far (day ${f.thisMonth.dayOfMonth} of ${f.thisMonth.daysInMonth}): income ${money(f.thisMonth.income)}, expenses ${money(f.thisMonth.expenses)}.`);
  L.push(`Spending per category per month (last 3 months vs 3 before): ${f.categoryTrend.slice(0, 15).map((c) => `${c.category} ${c.perMonth.toFixed(0)} (was ${c.previousPerMonth.toFixed(0)})`).join("; ") || "none"}`);
  L.push(`Top merchants last 90 days: ${f.topMerchants.map((m) => `${m.merchant} ${m.total.toFixed(0)} (${m.count}x)`).join("; ") || "none"}`);
  L.push(`Recurring payments set up in FinTrack: ${f.subscriptions.tracked.map((s) => `${s.name} ${s.amount} ${s.frequency} (= ${s.perMonth}/month)`).join("; ") || "none"}`);
  L.push(`Charges that look recurring but are not set up: ${f.subscriptions.detected.map((s) => `${s.name} ~${s.perMonth}/month`).join("; ") || "none"}`);
  if (f.priceChanges.length) L.push(`Price increases: ${f.priceChanges.map((p) => `${p.name} ${p.from} -> ${p.to} since ${p.since}`).join("; ")}`);
  if (f.duplicates.length) L.push(`Possible double charges: ${f.duplicates.map((d) => `${d.description} ${d.amount} on ${d.dates.join(" & ")}`).join("; ")}`);
  if (f.goals.length) L.push(`Savings goals: ${f.goals.map((g) => `${g.name}: ${g.saved}/${g.target}${g.targetDate ? ` by ${g.targetDate}` : ""}`).join("; ")}`);
  if (f.loans.length) L.push(`Money lent out: ${f.loans.map((l) => `${l.person} owes ${l.outstanding}${l.dueDate ? ` (due ${l.dueDate})` : ""}`).join("; ")}`);
  return L.join("\n");
}

function systemPrompt(facts, language) {
  return [
    "You are the financial assistant inside FinTrack, a personal finance app. You help one person understand their money and find realistic ways to save.",
    "Base every statement on the figures below. Quote amounts from them; never invent transactions, merchants or numbers. If something is not in the data, say so.",
    "Be concrete and practical: name the merchant or category, the amount, and what it would save per month and per year. Prefer a few strong suggestions over a long list.",
    "You give general budgeting help, not regulated financial, tax or investment advice; for those, suggest a professional.",
    `Answer in the language of the user's message${language ? ` (usually ${language})` : ""}. Keep it short; use short paragraphs or bullet lists, and **bold** for key amounts.`,
    "Transfers between the user's own accounts are not income or expenses and are already left out.",
    "",
    "=== The user's finances (computed by FinTrack) ===",
    contextText(facts),
  ].join("\n");
}

module.exports = { buildFacts, insightsFrom, contextText, systemPrompt, merchantKey };
