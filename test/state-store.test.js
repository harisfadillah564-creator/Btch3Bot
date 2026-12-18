import assert from "node:assert/strict";
import test from "node:test";

import { createStateStore } from "../monev_bot.js";

function makeKv({ fail = false } = {}) {
  const data = new Map();
  const calls = [];
  return {
    data,
    calls,
    async get(key) {
      calls.push({ op: "get", key });
      if (fail) throw new Error("KV down");
      return data.has(key) ? data.get(key) : null;
    },
    async put(key, value, options = {}) {
      calls.push({ op: "put", key, options });
      if (fail) throw new Error("KV down");
      data.set(key, value);
    },
    async delete(key) {
      calls.push({ op: "delete", key });
      if (fail) throw new Error("KV down");
      data.delete(key);
    },
  };
}

test("state store memakai KV, minimum TTL 60 detik, dan delete", async () => {
  const kv = makeKv();
  const store = createStateStore(kv);
  assert.equal(store.persistent, true);
  await store.put("k", "v", { expirationTtl: 5 });
  assert.equal(kv.data.get("k"), "v");
  assert.equal(kv.calls.find((call) => call.op === "put").options.expirationTtl, 60);
  assert.equal(await store.get("k"), "v");
  assert.equal(await store.get("tidak-ada"), null);
  await store.delete("k");
  assert.equal(await store.get("k"), null);
});

test("state store fallback ke memori tanpa KV atau saat KV error", async () => {
  const plain = createStateStore(null);
  assert.equal(plain.persistent, false);
  await plain.put("a", "1");
  assert.equal(await plain.get("a"), "1");
  await plain.delete("a");
  assert.equal(await plain.get("a"), null);

  const broken = createStateStore(makeKv({ fail: true }));
  const originalLog = console.log;
  console.log = () => {};
  try {
    await broken.put("b", "2");
    assert.equal(await broken.get("b"), "2");
    await broken.delete("b");
    assert.equal(await broken.get("b"), null);
  } finally {
    console.log = originalLog;
  }
});
