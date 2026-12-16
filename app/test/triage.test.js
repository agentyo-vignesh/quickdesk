import { test } from "node:test";
import assert from "node:assert/strict";
import { parseTriage } from "../src/triage.js";

test("parses a clean JSON reply", () => {
  const r = parseTriage('{"category":"Billing","priority":"High","reply_draft":"Sorry about the double charge."}');
  assert.deepEqual(r, { category: "Billing", priority: "High", replyDraft: "Sorry about the double charge." });
});

test("finds JSON inside extra text or a code fence", () => {
  const r = parseTriage('Here you go:\n```json\n{"category":"Technical","priority":"Low","reply_draft":"Hi"}\n```');
  assert.equal(r.category, "Technical");
  assert.equal(r.priority, "Low");
});

test("falls back to safe values for unknown labels", () => {
  const r = parseTriage('{"category":"Refunds","priority":"Urgent","reply_draft":42}');
  assert.deepEqual(r, { category: "Other", priority: "Medium", replyDraft: null });
});

test("throws when there is no JSON", () => {
  assert.throws(() => parseTriage("I cannot help with that."));
});
