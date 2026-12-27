require("dotenv").config();
require("express-async-errors");
const express = require("express");
const cors = require("cors");
const cookieParser = require("cookie-parser");
const cron = require("node-cron");

const authRouter = require("./routes/auth");
const usersRouter = require("./routes/users");
const configRouter = require("./routes/config");
const accountsRouter = require("./routes/accounts");
const transactionsRouter = require("./routes/transactions");
const categoriesRouter = require("./routes/categories");
const recurringRouter = require("./routes/recurring");
const importRouter = require("./routes/import");
const statsRouter = require("./routes/stats");
const goalsRouter = require("./routes/goals");
const loansRouter = require("./routes/loans");
const backupRouter = require("./routes/backup");
const versionRouter = require("./routes/version");
const holdingsRouter = require("./routes/holdings");
const aiRouter = require("./routes/ai");
const assistantRouter = require("./routes/assistant");
const receiptsRouter = require("./routes/receipts");
const scanJobsRouter = require("./routes/scanJobs");
const scanJobs = require("./services/scanJobs");
const diagnosticsRouter = require("./routes/diagnostics");
const { publicRouter: integrationsPublicRouter, authedRouter: integrationsAuthedRouter } = require("./routes/integrations");
const { processRecurring } = require("./services/recurringService");
const { runBackup } = require("./services/backupService");
const { initJwtSecret } = require("./services/jwtSecret");
const { refreshHoldings } = require("./services/quotes");
const { maybeScheduledScan } = require("./services/mailScan");
const { errorHandler } = require("./middleware/errorHandler");
const authMiddleware = require("./middleware/auth");
const { requireAdmin } = require("./middleware/auth");

const app = express();
const PORT = process.env.PORT || 3001;

app.use(cors({ origin: process.env.FRONTEND_URL || "http://localhost:5173", credentials: true }));
app.use(express.json());
app.use(cookieParser());

// Auth routes are public
app.use("/auth", authRouter);

// Read-only diagnostics carry their own guard (session JWT or a temporary
// diagnostics key), so they sit before the global JWT middleware.
app.use("/diagnostics", diagnosticsRouter);

// The Microsoft 365 OAuth callback is hit by the browser straight from Microsoft
// with no JWT, so it is mounted before the auth middleware. Its own CSRF state
// protects it; the rest of /integrations is authed below.
app.use("/integrations", integrationsPublicRouter);

// All other routes require a valid JWT
app.use(authMiddleware);
app.use("/users", requireAdmin, usersRouter);
app.use("/config", configRouter);
app.use("/accounts", accountsRouter);
app.use("/transactions", transactionsRouter);
app.use("/categories", categoriesRouter);
app.use("/recurring", recurringRouter);
app.use("/import", importRouter);
app.use("/stats", statsRouter);
app.use("/goals", goalsRouter);
app.use("/loans", loansRouter);
app.use("/backup", requireAdmin, backupRouter);
app.use("/version", versionRouter);
app.use("/holdings", holdingsRouter);
app.use("/ai", aiRouter);
app.use("/assistant", assistantRouter);
app.use("/receipts", receiptsRouter);
app.use("/scan-jobs", scanJobsRouter);
app.use("/integrations", integrationsAuthedRouter);

app.get("/health", (_, res) => res.json({ status: "ok" }));

app.use(errorHandler);

cron.schedule("0 0 * * *", () => {
  processRecurring().catch(console.error);
});

// Refresh investment prices on weekday mornings, after European markets settle
cron.schedule("30 6 * * 1-5", () => {
  refreshHoldings().catch(console.error);
});

cron.schedule("0 2 * * *", () => {
  runBackup().catch(console.error);
});

// Pull new invoice/receipt attachments from the connected mailbox. The tick is
// frequent but cheap — maybeScheduledScan only acts when auto-scan is on and the
// configured interval has elapsed.
cron.schedule("*/5 * * * *", () => {
  maybeScheduledScan().catch(console.error);
});

initJwtSecret()
  .then(() => scanJobs.markInterrupted())
  .then(() => {
    app.listen(PORT, () => {
      console.log(`Finance tracker backend running on port ${PORT}`);
    });
  })
  .catch((err) => {
    console.error("Failed to initialize JWT secret:", err);
    process.exit(1);
  });
