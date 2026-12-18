import assert from "node:assert/strict";
import test from "node:test";

import {
  OpenCodeClient,
  OpenCodeError,
  createConfig,
  normalizeModel,
  parseLogbook,
} from "../monev_bot.js";
import { LOGBOOK_SYSTEM_PROMPT } from "../lib/logbook-prompt.js";

function jsonResponse(body, init = {}) {
  return new Response(JSON.stringify(body), {
    status: init.status ?? 200,
    headers: { "content-type": "application/json", ...(init.headers || {}) },
  });
}

function makeConfig(overrides = {}) {
  return createConfig({ OPENCODE_API_KEY: "oc_test", ...overrides });
}

function pricing(input, output) {
  return { text: { input: { price: input }, output: { price: output } } };
}

const CHAT_BASE = "https://opencode.ai/inference/openai/v1";
const CLAUDE_BASE = "https://opencode.ai/inference/anthropic/v1";
const GEMINI_BASE = "https://opencode.ai/inference/google/v1beta";

const MODEL_DATA = [
  {
    id: "deepseek-v4.1-flash",
    type: "chat",
    name: "DeepSeek V4.1 Flash 1214",
    owned_by: "opencode",
    cost: pricing(0.12, 0.48),
    api: { "chat-completions": { base_url: CHAT_BASE } },
  },
  {
    id: "claude-sonnet-5",
    type: "chat",
    name: "Claude Sonnet 5",
    owned_by: "opencode",
    cost: pricing(2, 10),
    api: { messages: { base_url: CLAUDE_BASE } },
  },
  {
    id: "gemini-3.8-flash",
    type: "chat",
    name: "Gemini 3.8 Flash",
    owned_by: "opencode",
    cost: pricing(0.2, 0.8),
    api: { "generate-content": { base_url: GEMINI_BASE } },
  },
  {
    id: "free-model-free",
    type: "chat",
    name: "Free Model",
    cost: pricing(0, 0),
    api: { "chat-completions": { base_url: CHAT_BASE } },
  },
  {
    id: "embed-model",
    type: "embedding",
    name: "Embedding",
    cost: pricing(0.01, 0),
    api: { embeddings: { base_url: CHAT_BASE } },
  },
  {
    id: "unsupported-model",
    type: "chat",
    name: "Unsupported",
    cost: pricing(1, 1),
    api: { unknown: { base_url: CHAT_BASE } },
  },
];

test("listModels memfilter model chat berguna, mendukung cache, dan refresh", async () => {
  const calls = [];
  const client = new OpenCodeClient({
    config: makeConfig(),
    fetchImpl: async (url, options) => {
      calls.push({ url, options });
      return jsonResponse({ data: MODEL_DATA });
    },
  });
  const models = await client.listModels();
  assert.deepEqual(
    models.map((model) => model.id),
    ["claude-sonnet-5", "deepseek-v4.1-flash", "gemini-3.8-flash"],
  );
  assert.equal(models[0].protocol, "messages");
  assert.equal(models[0].baseUrl, CLAUDE_BASE);
  assert.equal(calls.length, 2);
  assert.deepEqual(
    calls.map((call) => call.url).sort(),
    [
      "https://opencode.ai/inference/go/v1/models",
      "https://opencode.ai/inference/v1/models",
    ],
  );
  assert.ok(calls.every((call) => call.options.method === "GET"));
  assert.ok(
    calls.every(
      (call) =>
        call.options.headers.Authorization === "Bearer oc_test" &&
        call.options.headers["User-Agent"] === "monev-absensi-bot/1.0",
    ),
  );

  await client.listModels();
  assert.equal(calls.length, 2, "list model harus memakai cache");

  await client.listModels({ refresh: true });
  assert.equal(calls.length, 4);
});

test("listModels menerima bentuk provider-map Console dan mengisi base URL default", async () => {
  const client = new OpenCodeClient({
    config: makeConfig(),
    fetchImpl: async (url) =>
      url.includes("/inference/go/")
        ? jsonResponse({ data: [] })
        : jsonResponse({
            opencode: {
              id: "opencode",
              models: {
                "deepseek-v4.1-flash": {
                  id: "deepseek-v4.1-flash",
                  type: "chat",
                  name: "DeepSeek",
                  cost: pricing(0.12, 0.48),
                  api: { "chat-completions": {} },
                },
              },
            },
          }),
  });
  const models = await client.listModels();
  assert.equal(models.length, 1);
  assert.equal(models[0].baseUrl, CHAT_BASE);
  assert.equal(
    normalizeModel(
      {
        id: "x",
        type: "chat",
        cost: pricing(1, 1),
        api: { "generate-content": { base_url: GEMINI_BASE } },
      },
      "https://opencode.ai/inference",
    ).baseUrl,
    GEMINI_BASE,
  );
});

test("generate default memakai Chat Completions deepseek-v4.1-flash", async () => {
  const calls = [];
  const client = new OpenCodeClient({
    config: makeConfig(),
    fetchImpl: async (url, options) => {
      if (url.includes("/inference/go/")) {
        calls.push({ url, options, method: options.method });
        return jsonResponse({ data: [] });
      }
      if (url.endsWith("/models")) {
        calls.push({ url, options, method: options.method });
        return jsonResponse({ data: MODEL_DATA });
      }
      calls.push({ url, options, body: JSON.parse(options.body) });
      return jsonResponse({
        choices: [{ message: { role: "assistant", content: "hasil logbook" } }],
      });
    },
  });
  const model = await client.resolveModel("deepseek-v4.1-flash");
  assert.equal(model.protocol, "chat-completions");
  assert.equal(model.baseUrl, CHAT_BASE);

  const text = await client.generate({
    model,
    system: "SISTEM",
    messages: [{ role: "user", content: "catatan hari ini" }],
  });
  assert.equal(text, "hasil logbook");
  const post = calls.find((call) => call.url.endsWith("/chat/completions"));
  assert.ok(post);
  assert.equal(post.url, `${CHAT_BASE}/chat/completions`);
  assert.equal(post.options.headers.Authorization, "Bearer oc_test");
  assert.equal(post.options.headers["User-Agent"], "monev-absensi-bot/1.0");
  assert.equal(post.body.model, "deepseek-v4.1-flash");
  assert.deepEqual(post.body.messages, [
    { role: "system", content: "SISTEM" },
    { role: "user", content: "catatan hari ini" },
  ]);
  assert.equal(post.body.max_tokens, 2048);
  assert.equal(post.body.stream, false);
});

test("katalog Go diprioritaskan dan generate Go mengirim x-opencode-session", async () => {
  const GO_CHAT_BASE = "https://opencode.ai/inference/go/openai/v1";
  const calls = [];
  const client = new OpenCodeClient({
    config: makeConfig(),
    fetchImpl: async (url, options) => {
      calls.push({ url, options });
      if (url.includes("/inference/go/v1/models")) {
        return jsonResponse({
          data: [
            {
              id: "deepseek-v4.1-flash",
              type: "chat",
              name: "DeepSeek Go",
              cost: pricing(0.15, 0.6),
              api: { "chat-completions": { base_url: GO_CHAT_BASE } },
            },
          ],
        });
      }
      if (url.endsWith("/models")) {
        return jsonResponse({
          data: [
            {
              id: "deepseek-v4.1-flash",
              type: "chat",
              name: "DeepSeek Balance",
              cost: pricing(0.12, 0.48),
              api: { "chat-completions": { base_url: CHAT_BASE } },
            },
            {
              id: "opencode-only",
              type: "chat",
              name: "OpenCode Only",
              cost: pricing(1, 1),
              api: { "chat-completions": { base_url: CHAT_BASE } },
            },
          ],
        });
      }
      return jsonResponse({
        choices: [{ message: { content: "hasil go" } }],
      });
    },
  });
  const resolved = await client.resolveModel("deepseek-v4.1-flash");
  assert.equal(resolved.baseUrl, GO_CHAT_BASE);
  assert.equal(resolved.catalog, "go");
  const ids = (await client.listModels()).map((model) => model.id);
  assert.deepEqual(ids, ["deepseek-v4.1-flash", "opencode-only"]);

  await assert.rejects(
    () =>
      client.generate({
        model: resolved,
        system: "S",
        messages: [{ role: "user", content: "x" }],
      }),
    /session ID/,
  );

  const text = await client.generate({
    model: resolved,
    system: "S",
    messages: [{ role: "user", content: "x" }],
    sessionId: "monev-session-1",
  });
  assert.equal(text, "hasil go");
  const post = calls.find((call) =>
    call.url.includes("/inference/go/openai/v1/chat/completions"),
  );
  assert.ok(post);
  assert.equal(
    post.options.headers["x-opencode-session"],
    "monev-session-1",
  );
  assert.equal(post.options.headers["User-Agent"], "monev-absensi-bot/1.0");
});

test("generate mendukung Responses, Anthropic Messages, dan Gemini", async () => {
  const requests = [];
  const client = new OpenCodeClient({
    config: makeConfig(),
    fetchImpl: async (url, options) => {
      const body = JSON.parse(options.body);
      requests.push({ url, options, body });
      if (url.endsWith("/responses")) {
        return jsonResponse({
          output: [
            {
              type: "message",
              content: [{ type: "output_text", text: "teks responses" }],
            },
          ],
        });
      }
      if (url.endsWith("/messages")) {
        return jsonResponse({
          content: [{ type: "text", text: "teks anthropic" }],
        });
      }
      return jsonResponse({
        candidates: [{ content: { parts: [{ text: "teks gemini" }] } }],
      });
    },
  });
  const history = [
    { role: "user", content: "awal" },
    { role: "assistant", content: "jawaban" },
    { role: "user", content: "revisi" },
  ];

  const responses = await client.generate({
    model: {
      id: "gpt-test",
      protocol: "responses",
      baseUrl: CHAT_BASE,
    },
    system: "SISTEM",
    messages: history,
  });
  assert.equal(responses, "teks responses");
  assert.equal(requests[0].url, `${CHAT_BASE}/responses`);
  assert.equal(requests[0].body.instructions, "SISTEM");
  assert.deepEqual(requests[0].body.input, history);
  assert.equal(requests[0].body.max_output_tokens, 2048);

  const messages = await client.generate({
    model: { id: "claude-test", protocol: "messages", baseUrl: CLAUDE_BASE },
    system: "SISTEM",
    messages: history,
  });
  assert.equal(messages, "teks anthropic");
  assert.equal(requests[1].url, `${CLAUDE_BASE}/messages`);
  assert.equal(requests[1].options.headers["anthropic-version"], "2023-06-01");
  assert.equal(requests[1].body.system, "SISTEM");
  assert.equal(requests[1].body.max_tokens, 2048);
  assert.deepEqual(requests[1].body.messages, history);

  const gemini = await client.generate({
    model: { id: "gemini-test", protocol: "generate-content", baseUrl: GEMINI_BASE },
    system: "SISTEM",
    messages: history,
    maxOutputTokens: 1234,
  });
  assert.equal(gemini, "teks gemini");
  assert.equal(
    requests[2].url,
    `${GEMINI_BASE}/models/gemini-test:generateContent`,
  );
  assert.deepEqual(requests[2].body.systemInstruction, {
    parts: [{ text: "SISTEM" }],
  });
  assert.deepEqual(
    requests[2].body.contents.map((item) => item.role),
    ["user", "model", "user"],
  );
  assert.equal(requests[2].body.generationConfig.maxOutputTokens, 1234);
});

test("error OpenCode aman dan jelas untuk key kosong, 401, 402, 403, teks kosong", async () => {
  const missing = new OpenCodeClient({
    config: createConfig({}),
    fetchImpl: async () => jsonResponse({ data: [] }),
  });
  await assert.rejects(() => missing.listModels(), /OPENCODE_API_KEY belum diisi/);

  const expectStatus = async (status, pattern, body = { error: { message: "detail" } }) => {
    const client = new OpenCodeClient({
      config: makeConfig(),
      fetchImpl: async () => jsonResponse(body, { status }),
    });
    await assert.rejects(
      () =>
        client.generate({
          model: {
            id: "deepseek-v4.1-flash",
            protocol: "chat-completions",
            baseUrl: CHAT_BASE,
          },
          system: "S",
          messages: [{ role: "user", content: "x" }],
        }),
      (err) => err instanceof OpenCodeError && pattern.test(err.message),
    );
  };
  await expectStatus(401, /API key OpenCode tidak valid/);
  await expectStatus(402, /Saldo\/kredit OpenCode tidak cukup/);
  await expectStatus(403, /Model gratis hanya bisa dipakai lewat aplikasi OpenCode/);
  await expectStatus(429, /Rate limit OpenCode/);

  const empty = new OpenCodeClient({
    config: makeConfig(),
    fetchImpl: async () => jsonResponse({ choices: [{ message: { content: "" } }] }),
  });
  await assert.rejects(
    () =>
      empty.generate({
        model: {
          id: "deepseek-v4.1-flash",
          protocol: "chat-completions",
          baseUrl: CHAT_BASE,
        },
        system: "S",
        messages: [{ role: "user", content: "x" }],
      }),
    /tidak mengembalikan teks/,
  );
});

test("resolveModel custom mengambil dari daftar dan menolak model tak dikenal", async () => {
  const client = new OpenCodeClient({
    config: makeConfig(),
    fetchImpl: async () => jsonResponse({ data: MODEL_DATA }),
  });
  const claude = await client.resolveModel("claude-sonnet-5");
  assert.equal(claude.protocol, "messages");
  await assert.rejects(
    () => client.resolveModel("tidak-ada"),
    /tidak tersedia/,
  );
});

test("parseLogbook memisahkan tiga bagian, heading bervariasi, dan code fence", () => {
  const activity = "a".repeat(120);
  const lesson = "b".repeat(120);
  const obstacle = "c".repeat(120);
  const parsed = parseLogbook(
    [
      "```markdown",
      "**1. Uraian Aktivitas**",
      activity,
      "",
      "### **2. Pembelajaran yang Diperoleh**",
      `- ${lesson}`,
      "",
      "3) Kendala yang Dialami:",
      "- Kendala yang dialami adalah jaringan lambat.",
      obstacle,
      "```",
    ].join("\n"),
  );
  assert.equal(parsed.activity, activity);
  assert.match(parsed.lesson, new RegExp(`- ${lesson}`));
  assert.match(parsed.obstacle, /jaringan lambat/);
  assert.match(parsed.obstacle, new RegExp(obstacle));
  assert.equal(LOGBOOK_SYSTEM_PROMPT.includes("GENERATOR LOGBOOK"), true);
  assert.equal(LOGBOOK_SYSTEM_PROMPT.includes("[TEMPELKAN CATATAN"), false);
});
