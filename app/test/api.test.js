// Route tests that need no database or AWS access.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { app } from "../src/server.js";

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
    headers: { "content-type": "application/json" },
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
