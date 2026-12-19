// Route tests that need no database or AWS access.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
// Test-only key, set before the app loads. Not a real secret.
process.env.AGENT_KEY = "test-agent-key";
delete process.env.AGENT_KEY_SECRET_ARN;
const { app } = await import("../src/server.js");
const AGENT = { "x-agent-key": "test-agent-key" };

let server;
let base;

before(async () => {
  server = app.listen(0);
  await new Promise((r) => server.once("listening", r));
  base = `http://127.0.0.1:${server.address().port}`;
});

after(() => server.close());

test("GET /api/health returns ok", async () => {
  const res = await fetch(`${base}/api/health`);
  assert.equal(res.status, 200);
  assert.equal((await res.json()).status, "ok");
  assert.ok(res.headers.get("x-served-by"));
});

test("POST /api/tickets rejects bad input before calling Bedrock or the DB", async () => {
  const res = await fetch(`${base}/api/tickets`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ name: "", email: "not-an-email", subject: "", description: "" }),
  });
  assert.equal(res.status, 400);
  assert.equal((await res.json()).errors.length, 4);
});

test("PATCH /api/tickets/:id rejects an unknown status", async () => {
  const res = await fetch(`${base}/api/tickets/1`, {
    method: "PATCH",
    headers: { "content-type": "application/json", ...AGENT },
    body: JSON.stringify({ status: "Closed" }),
  });
  assert.equal(res.status, 400);
});

test("invalid JSON body returns 400", async () => {
  const res = await fetch(`${base}/api/tickets`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: "{bad json",
  });
  assert.equal(res.status, 400);
});

test("unknown API route returns 404 JSON", async () => {
  const res = await fetch(`${base}/api/nope`);
  assert.equal(res.status, 404);
});

test("GET /api/tickets needs the agent key", async () => {
  const res = await fetch(`${base}/api/tickets`);
  assert.equal(res.status, 401);
});

test("a wrong agent key is rejected", async () => {
  const res = await fetch(`${base}/api/agent/check`, { headers: { "x-agent-key": "wrong" } });
  assert.equal(res.status, 401);
});

test("PATCH /api/tickets/:id needs the agent key", async () => {
  const res = await fetch(`${base}/api/tickets/1`, {
    method: "PATCH",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ status: "Resolved" }),
  });
  assert.equal(res.status, 401);
});

test("the right agent key passes the check", async () => {
  const res = await fetch(`${base}/api/agent/check`, { headers: AGENT });
  assert.equal(res.status, 200);
});
