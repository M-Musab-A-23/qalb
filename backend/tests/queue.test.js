import assert from "node:assert/strict";
import test from "node:test";
import { createKeyedQueue } from "../src/mqtt/queue.js";

function deferred() {
  let resolve;
  const promise = new Promise((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

test("keyed queue runs tasks for one key in order, even when earlier ones are slower", async () => {
  const queue = createKeyedQueue();
  const done = [];
  const delays = [30, 20, 10, 0];
  delays.forEach((ms, i) => {
    queue.push("dev-a", async () => {
      await new Promise((r) => setTimeout(r, ms));
      done.push(i);
    });
  });
  await queue.idle();
  assert.deepEqual(done, [0, 1, 2, 3]);
});

test("keyed queue runs different keys in parallel", async () => {
  const queue = createKeyedQueue();
  const gate = deferred();
  const events = [];
  queue.push("dev-a", async () => {
    await gate.promise;
    events.push("a");
  });
  queue.push("dev-b", async () => {
    events.push("b");
  });
  await new Promise((r) => setTimeout(r, 5));
  assert.deepEqual(events, ["b"]);
  gate.resolve();
  await queue.idle();
  assert.deepEqual(events, ["b", "a"]);
});

test("keyed queue keeps going after a task fails and reports the error", async () => {
  const errors = [];
  const queue = createKeyedQueue({ onError: (error, key) => errors.push([key, error.message]) });
  const done = [];
  queue.push("dev-a", async () => {
    throw new Error("boom");
  });
  queue.push("dev-a", () => {
    throw new Error("sync boom");
  });
  queue.push("dev-a", async () => {
    done.push("after");
  });
  await queue.idle();
  assert.deepEqual(done, ["after"]);
  assert.deepEqual(errors, [
    ["dev-a", "boom"],
    ["dev-a", "sync boom"],
  ]);
});

test("keyed queue forgets a key once its tasks have settled", async () => {
  const queue = createKeyedQueue();
  for (let i = 0; i < 50; i += 1) {
    queue.push(`dev-${i}`, async () => {});
  }
  assert.equal(queue.size, 50);
  await queue.idle();
  assert.equal(queue.size, 0);
});
