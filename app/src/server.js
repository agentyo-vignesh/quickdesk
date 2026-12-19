// QuickDesk API. All routes live under /api because CloudFront sends /api/* to the ALB.
import express from "express";
import { query, initSchema, closeDb } from "./db.js";
import { triageTicket } from "./triage.js";
import { requireAgent } from "./auth.js";

const PORT = Number(process.env.PORT || 3000);
const INSTANCE_ID = process.env.INSTANCE_ID || "local";
const AZ = process.env.AZ || "local";
const STATUSES = ["Open", "In progress", "Resolved"];
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const app = express();
app.disable("x-powered-by");
app.use(express.json({ limit: "20kb" }));

// Show which instance answered, so students can watch the ALB spread requests.
app.use((req, res, next) => {
  res.set("x-served-by", `${INSTANCE_ID} (${AZ})`);
  const start = Date.now();
  res.on("finish", () =>
    console.log(JSON.stringify({ method: req.method, path: req.path, status: res.statusCode, ms: Date.now() - start }))
  );
  next();
});

// ALB health check: no DB call, so a DB problem does not take every instance out of service.
app.get("/api/health", (req, res) => res.json({ status: "ok", instance: INSTANCE_ID, az: AZ }));

// Deep check for debugging: does this instance reach RDS?
app.get("/api/health/db", async (req, res) => {
  try {
    await query("SELECT 1");
    res.json({ status: "ok", db: "reachable" });
  } catch (err) {
    // Log the details on the server; do not send them to the browser.
    console.error(JSON.stringify({ msg: "db health check failed", error: err.code || err.name }));
    res.status(503).json({ status: "error", db: "unreachable" });
  }
});

function validateTicket(body) {
  const errors = [];
  const str = (v) => (typeof v === "string" ? v.trim() : "");
  const t = {
    name: str(body.name),
    email: str(body.email),
    subject: str(body.subject),
    description: str(body.description),
  };
  if (!t.name || t.name.length > 100) errors.push("name is required (max 100 chars)");
  if (!EMAIL_RE.test(t.email) || t.email.length > 200) errors.push("a valid email is required");
  if (!t.subject || t.subject.length > 200) errors.push("subject is required (max 200 chars)");
  if (!t.description || t.description.length > 4000) errors.push("description is required (max 4000 chars)");
  return { ticket: t, errors };
}

// Create a ticket: triage with Bedrock, then save.
app.post("/api/tickets", async (req, res, next) => {
  try {
    const { ticket, errors } = validateTicket(req.body || {});
    if (errors.length) return res.status(400).json({ errors });

    const ai = await triageTicket(ticket);
    const { rows } = await query(
      `INSERT INTO tickets (name, email, subject, description, category, priority, reply_draft, ai_status, ai_model)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
       RETURNING *`,
      [ticket.name, ticket.email, ticket.subject, ticket.description,
       ai.category, ai.priority, ai.replyDraft, ai.aiStatus, ai.model]
    );
    res.status(201).json(rows[0]);
  } catch (err) {
    next(err);
  }
});

// Check the agent key (used by the dashboard login box).
app.get("/api/agent/check", requireAgent, (req, res) => res.json({ status: "ok" }));

// Agent dashboard: newest tickets first. Agents only.
app.get("/api/tickets", requireAgent, async (req, res, next) => {
  try {
    const limit = Math.min(Math.max(Number(req.query.limit) || 50, 1), 200);
    const { rows } = await query("SELECT * FROM tickets ORDER BY created_at DESC LIMIT $1", [limit]);
    res.json(rows);
  } catch (err) {
    next(err);
  }
});

// Agent updates the status. Agents only.
app.patch("/api/tickets/:id", requireAgent, async (req, res, next) => {
  try {
    const id = Number(req.params.id);
    const status = req.body?.status;
    if (!Number.isInteger(id) || id < 1) return res.status(400).json({ errors: ["invalid ticket id"] });
    if (!STATUSES.includes(status)) return res.status(400).json({ errors: [`status must be one of: ${STATUSES.join(", ")}`] });
    const { rows } = await query(
      "UPDATE tickets SET status = $1, updated_at = now() WHERE id = $2 RETURNING *",
      [status, id]
    );
    if (!rows.length) return res.status(404).json({ errors: ["ticket not found"] });
    res.json(rows[0]);
  } catch (err) {
    next(err);
  }
});

app.use("/api", (req, res) => res.status(404).json({ errors: ["not found"] }));

app.use((err, req, res, next) => {
  if (err.type === "entity.parse.failed") return res.status(400).json({ errors: ["invalid JSON body"] });
  console.error(JSON.stringify({ msg: "unhandled error", error: err.message }));
  res.status(500).json({ errors: ["internal error"] });
});

// Create the table in the background, retrying until RDS is reachable.
async function initSchemaWithRetry() {
  for (let attempt = 1; ; attempt++) {
    try {
      await initSchema();
      console.log(JSON.stringify({ msg: "schema ready", attempt }));
      return;
    } catch (err) {
      console.error(JSON.stringify({ msg: "schema init failed, retrying in 10s", attempt, error: err.message }));
      await new Promise((r) => setTimeout(r, 10_000));
    }
  }
}

export { app };

if (process.argv[1] && import.meta.url === new URL(`file://${process.argv[1]}`).href) {
  const server = app.listen(PORT, () => {
    console.log(JSON.stringify({ msg: "quickdesk api listening", port: PORT, instance: INSTANCE_ID, az: AZ }));
    if (process.env.SKIP_DB_INIT !== "true") initSchemaWithRetry();
  });

  // The ASG sends SIGTERM during instance refresh / scale-in: finish requests, then exit.
  const shutdown = () => {
    console.log(JSON.stringify({ msg: "shutting down" }));
    server.close(async () => {
      await closeDb();
      process.exit(0);
    });
    setTimeout(() => process.exit(1), 10_000).unref();
  };
  process.on("SIGTERM", shutdown);
  process.on("SIGINT", shutdown);
}
