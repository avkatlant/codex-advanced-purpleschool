import assert from "node:assert/strict";
import { test } from "node:test";
import { createSlots } from "../slots.mjs";

test("a cancelled queue entry frees its place, release is idempotent and grants only one successor", async () => {
  const slots = createSlots("test");
  const signal = new AbortController().signal;
  const release = await slots.acquire(signal);
  const cancelled = new AbortController();
  const pending = assert.rejects(slots.acquire(cancelled.signal), /cancelled/);
  await assert.rejects(slots.acquire(signal), error => error.code === "busy");
  cancelled.abort(new Error("cancelled"));
  await pending;
  let granted = false;
  const next = slots.acquire(signal).then(done => { granted = true; return done; });
  assert.equal(granted, false);
  release();
  const done = await next;
  release();
  const third = slots.acquire(signal);
  await assert.rejects(slots.acquire(signal), error => error.code === "busy");
  done();
  (await third)();
  await assert.rejects(slots.acquire(AbortSignal.abort(new Error("pre-cancelled"))), /pre-cancelled/);
  (await slots.acquire(signal))();
});
