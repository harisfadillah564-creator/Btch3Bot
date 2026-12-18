import assert from "node:assert/strict";
import test from "node:test";

import { createWorkerApp } from "../cloudflare-worker/worker.js";
import {
  MIN_CHARS,
  REMINDER_CRONS_UTC,
  VALID_SLOTS,
  todayDate,
} from "../monev_bot.js";
import { installMonevFetch } from "./monev-mock.js";

const BASE_ENV = {
  MONEV_USERNAME: "user",
  MONEV_PASSWORD: "pass",
  TELEGRAM_BOT_TOKEN: "tg-token",
  TELEGRAM_CHAT_ID: "111",
  TELEGRAM_ALLOWED_USER_ID: "222",
  TELEGRAM_WEBHOOK_SECRET: "rahasia",
  SKIP_WEEKEND: "false",
  SKIP_IF_DONE: "true",
};

function baseEnv(overrides = {}) {
  return { ...BASE_ENV, ...overrides };
}

function makeLogger() {
  const logs = [];
  const errors = [];
  return {
    logs,
    errors,
    log(message) {
      logs.push(String(message));
    },
    error(message) {
      errors.push(String(message));
    },
  };
}

function makeTelegram(sent, hooks = {}) {
  return {
    async send(chatId, text, extra = {}) {
      if (hooks.onSend) await hooks.onSend({ chatId, text, extra });
      if (hooks.error) throw new Error(hooks.error);
      sent.push({ chatId, text, extra });
      return { message_id: sent.length };
    },
  };
}

function makeState() {
  return {
    loginCalls: 0,
    homeCalls: 0,
    factoryCalls: 0,
    submissions: [],
    configs: [],
  };
}

function makeClientFactory(state, options = {}) {
  return (config) => {
    state.factoryCalls += 1;
    state.configs.push(config);
    const day = options.day || todayDate();
    return {
      async login() {
        state.loginCalls += 1;
        if (options.loginError) throw new Error(options.loginError);
        return "token";
      },
      async home() {
        state.homeCalls += 1;
        if (options.homeError) throw new Error(options.homeError);
        return {
          date: day,
          has_attendance: false,
          has_daily_log: false,
          is_holiday: false,
          is_scheduled_off_day: false,
          ...(options.home || {}),
        };
      },
      async submitToday(activity, lesson, obstacle, dryRun) {
        state.submissions.push({ activity, lesson, obstacle, dryRun });
        if (dryRun) {
          return {
            ok: true,
            reason: "dry_run",
            date: day,
            home: { date: day },
            payload: {
              activity_log: activity,
              lesson_learned: lesson,
              obstacles: obstacle,
            },
          };
        }
        return {
          ok: true,
          reason: "submitted",
          date: day,
          home: { date: day },
        };
      },
    };
  };
}

function makeCtx() {
  const pending = [];
  return {
    pending,
    waitUntil(promise) {
      pending.push(promise);
    },
    async flush() {
      await Promise.all(pending);
    },
  };
}

function updatePayload(updateId, text, overrides = {}) {
  const payload = {
    message: {
      message_id: updateId ?? 1,
      date: Math.floor(Date.now() / 1000),
      chat: { id: 111, type: "private" },
      from: { id: 222 },
      text,
      ...overrides,
    },
  };
  if (updateId !== undefined) payload.update_id = updateId;
  return payload;
}

function webhookRequest(body, { secret = "rahasia", headers = {} } = {}) {
  const requestHeaders = {
    "content-type": "application/json",
    ...headers,
  };
  if (secret !== null && secret !== undefined) {
    requestHeaders["x-telegram-bot-api-secret-token"] = secret;
  }
  return new Request("https://worker.test/telegram/webhook", {
    method: "POST",
    headers: requestHeaders,
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}

function scheduledAt(year, month, day, wibHour, wibMinute = 0) {
  return {
    scheduledTime: Date.UTC(
      year,
      month - 1,
      day,
      wibHour - 7,
      wibMinute,
      0,
    ),
  };
}

test("Worker fetch: health, metode, dan route", async () => {
  const sent = [];
  const state = makeState();
  const app = createWorkerApp({
    telegramFactory: () => makeTelegram(sent),
    clientFactory: makeClientFactory(state),
    logger: makeLogger(),
    now: () => new Date("2026-12-16T01:45:00Z"),
  });

  const env = baseEnv({ DRY_RUN: "false" });
  const healthRes = await app.fetch(new Request("https://worker.test/health"), env);
  assert.equal(healthRes.status, 200);
  const health = await healthRes.json();
  assert.equal(health.ok, true);
  assert.equal(health.service, "monev-absensi-bot");
  assert.equal(health.mode, "webhook+reminder");
  assert.equal(health.wib, "08:45");
  assert.equal(health.webhook_path, "/telegram/webhook");
  assert.equal(health.webhook_secret_configured, true);
  assert.equal(health.dry_run, false);
  assert.equal(health.telegram_configured, true);
  assert.equal(health.monev_configured, true);
  assert.equal(health.ai_configured, false);
  assert.equal(health.default_ai_model, "deepseek-v4.1-flash");
  assert.equal(health.state_kv_configured, false);
  assert.deepEqual(health.reminder_slots, VALID_SLOTS);
  assert.deepEqual(health.reminder_crons_utc, REMINDER_CRONS_UTC);
  assert.equal(health.reminder_slots.length, 5);
  assert.equal(health.reminder_crons_utc.length, 5);

  const emptyHealth = await (
    await app.fetch(new Request("https://worker.test/health"), {})
  ).json();
  assert.equal(emptyHealth.webhook_secret_configured, false);
  assert.equal(emptyHealth.telegram_configured, false);
  assert.equal(emptyHealth.monev_configured, false);
  assert.equal(emptyHealth.ai_configured, false);
  assert.equal(emptyHealth.state_kv_configured, false);
  assert.equal(emptyHealth.dry_run, false);

  const wrongHealthMethod = await app.fetch(
    new Request("https://worker.test/health", { method: "POST" }),
    env,
  );
  assert.equal(wrongHealthMethod.status, 405);
  assert.equal(wrongHealthMethod.headers.get("allow"), "GET");

  const wrongWebhookMethod = await app.fetch(
    new Request("https://worker.test/telegram/webhook"),
    env,
  );
  assert.equal(wrongWebhookMethod.status, 405);
  assert.equal(wrongWebhookMethod.headers.get("allow"), "POST");

  const notFound = await app.fetch(
    new Request("https://worker.test/tidak-ada"),
    env,
  );
  assert.equal(notFound.status, 404);

  assert.equal(sent.length, 0);
  assert.equal(state.loginCalls, 0);
  assert.equal(state.factoryCalls, 0);
});

test("Worker webhook memvalidasi secret, JSON, bentuk update, dan ukuran body", async () => {
  const sent = [];
  const state = makeState();
  const app = createWorkerApp({
    telegramFactory: () => makeTelegram(sent),
    clientFactory: makeClientFactory(state),
    logger: makeLogger(),
    maxBodyBytes: 500,
  });
  const env = baseEnv();
  const ctx = makeCtx();

  const noSecret = await app.fetch(
    webhookRequest(updatePayload(1, "/id"), { secret: null }),
    env,
    ctx,
  );
  assert.equal(noSecret.status, 401);

  const wrongSecret = await app.fetch(
    webhookRequest(updatePayload(1, "/id"), { secret: "salah" }),
    env,
    ctx,
  );
  assert.equal(wrongSecret.status, 401);

  const invalidJson = await app.fetch(
    webhookRequest("{bukan json", { secret: "rahasia" }),
    env,
    ctx,
  );
  assert.equal(invalidJson.status, 400);

  const arrayBody = await app.fetch(
    webhookRequest([1, 2, 3]),
    env,
    ctx,
  );
  assert.equal(arrayBody.status, 200);
  assert.deepEqual(await arrayBody.json(), { ok: true, ignored: true });

  const nullBody = await app.fetch(webhookRequest("null"), env, ctx);
  assert.equal(nullBody.status, 200);
  assert.deepEqual(await nullBody.json(), { ok: true, ignored: true });

  const tooLarge = await app.fetch(
    webhookRequest({ update_id: 2, pad: "x".repeat(1000) }),
    env,
    ctx,
  );
  assert.equal(tooLarge.status, 413);

  await ctx.flush();
  assert.equal(ctx.pending.length, 0);
  assert.equal(sent.length, 0);
  assert.equal(state.factoryCalls, 0);
  assert.equal(state.loginCalls, 0);
});

test("Worker webhook memproses chat realtime, dedup, cache login, dan batas chat/user", async () => {
  const sent = [];
  const state = makeState();
  const app = createWorkerApp({
    telegramFactory: () => makeTelegram(sent),
    clientFactory: makeClientFactory(state),
    logger: makeLogger(),
  });
  const env = baseEnv();

  const startCtx = makeCtx();
  const start = await app.fetch(
    webhookRequest(updatePayload(101, "/start")),
    env,
    startCtx,
  );
  assert.equal(start.status, 200);
  assert.deepEqual(await start.json(), { ok: true });
  assert.equal(startCtx.pending.length, 1);
  await startCtx.flush();
  assert.equal(sent.length, 1);
  assert.match(sent[0].text, /Bot Absensi Monev MagangHub/);

  const duplicate = await app.fetch(
    webhookRequest(updatePayload(101, "/start")),
    env,
    makeCtx(),
  );
  assert.equal(duplicate.status, 200);
  assert.deepEqual(await duplicate.json(), { ok: true, duplicate: true });
  assert.equal(sent.length, 1);

  const statusCtx = makeCtx();
  const status = await app.fetch(
    webhookRequest(updatePayload(102, "/status")),
    env,
    statusCtx,
  );
  assert.equal(status.status, 200);
  await statusCtx.flush();
  assert.equal(sent.length, 2);
  assert.match(sent[1].text, /Status Absensi Hari Ini/);
  assert.equal(state.loginCalls, 1);
  assert.equal(state.factoryCalls, 1);

  const longText = (char) => char.repeat(MIN_CHARS);
  const absenText = [
    "/absen",
    "Uraian:",
    "```",
    longText("a"),
    "```",
    "Pembelajaran:",
    "```",
    longText("b"),
    "```",
    "Kendala:",
    "```",
    longText("c"),
    "```",
  ].join("\n");
  const absenCtx = makeCtx();
  const absen = await app.fetch(
    webhookRequest(updatePayload(103, absenText)),
    env,
    absenCtx,
  );
  assert.equal(absen.status, 200);
  await absenCtx.flush();
  assert.equal(state.loginCalls, 1, "klien Monev harus dipakai ulang");
  assert.equal(state.factoryCalls, 1, "runtime harus dipakai ulang");
  assert.equal(state.submissions.length, 1);
  assert.equal(state.submissions[0].dryRun, false);
  assert.equal(state.submissions[0].activity, longText("a"));
  assert.match(sent[2].text, /Absensi berhasil dikirim/);

  const wrongUserCtx = makeCtx();
  await app.fetch(
    webhookRequest(updatePayload(104, "/status", { from: { id: 999 } })),
    env,
    wrongUserCtx,
  );
  await wrongUserCtx.flush();
  assert.equal(sent.length, 3, "user tidak diizinkan harus diabaikan");

  const wrongChatCtx = makeCtx();
  await app.fetch(
    webhookRequest(
      updatePayload(105, "/status", { chat: { id: 999, type: "private" } }),
    ),
    env,
    wrongChatCtx,
  );
  await wrongChatCtx.flush();
  assert.equal(sent.length, 3, "chat tidak diizinkan harus diabaikan");

  const oldCtx = makeCtx();
  await app.fetch(
    webhookRequest(
      updatePayload(106, "/absen", {
        date: Math.floor(Date.now() / 1000) - 13 * 3600,
      }),
    ),
    env,
    oldCtx,
  );
  await oldCtx.flush();
  assert.match(sent[3].text, /Pesan ini sudah terlalu lama/);
  assert.equal(state.submissions.length, 1);

  const noId1 = makeCtx();
  const noId2 = makeCtx();
  const noIdPayload = { message: updatePayload(107, "/id").message };
  await app.fetch(webhookRequest(noIdPayload), env, noId1);
  await noId1.flush();
  await app.fetch(webhookRequest(noIdPayload), env, noId2);
  await noId2.flush();
  assert.equal(sent.length, 6, "update tanpa update_id tidak di-dedup");
});

test("Worker webhook meneruskan aiClientFactory untuk alur /ai", async () => {
  const sent = [];
  const state = makeState();
  const aiCalls = [];
  const longText = (char) => char.repeat(MIN_CHARS);
  const rawReport = [
    "**1. Uraian Aktivitas**",
    longText("a"),
    "**2. Pembelajaran yang Didapat**",
    longText("b"),
    "**3. Kendala yang Dialami**",
    longText("c"),
  ].join("\n");
  const fakeAi = {
    async listModels() {
      return [];
    },
    async resolveModel(id) {
      return {
        id,
        name: id,
        protocol: "chat-completions",
        baseUrl: "https://opencode.ai/inference/openai/v1",
      };
    },
    async generate(args) {
      aiCalls.push(args);
      return rawReport;
    },
  };
  const app = createWorkerApp({
    telegramFactory: () => makeTelegram(sent),
    clientFactory: makeClientFactory(state),
    aiClientFactory: () => fakeAi,
    logger: makeLogger(),
  });
  const env = baseEnv({ OPENCODE_API_KEY: "oc_test" });
  const ctx = makeCtx();
  const res = await app.fetch(
    webhookRequest(updatePayload(151, "/ai mengerjakan endpoint API")),
    env,
    ctx,
  );
  assert.equal(res.status, 200);
  await ctx.flush();
  assert.equal(aiCalls.length, 1);
  assert.equal(aiCalls[0].model.id, "deepseek-v4.1-flash");
  assert.equal(sent.length, 1);
  assert.match(sent[0].text, /Pratinjau Logbook AI/);
  assert.equal(state.submissions.length, 0);

  const health = await (
    await app.fetch(new Request("https://worker.test/health"), env)
  ).json();
  assert.equal(health.ai_configured, true);
  assert.equal(health.state_kv_configured, false);

  const kvData = new Map();
  const fakeKv = {
    async get(key) {
      return kvData.has(key) ? kvData.get(key) : null;
    },
    async put(key, value) {
      kvData.set(key, value);
    },
    async delete(key) {
      kvData.delete(key);
    },
  };
  const kvEnv = { ...env, STATE_KV: fakeKv };
  const kvHealth = await (
    await app.fetch(new Request("https://worker.test/health"), kvEnv)
  ).json();
  assert.equal(kvHealth.state_kv_configured, true);
});

test("Worker webhook mendukung DRY_RUN, tanpa secret, dan bot belum dikonfigurasi", async () => {
  const sent = [];
  const state = makeState();
  const app = createWorkerApp({
    telegramFactory: () => makeTelegram(sent),
    clientFactory: makeClientFactory(state),
    logger: makeLogger(),
  });
  const env = baseEnv({
    DRY_RUN: "true",
    TELEGRAM_WEBHOOK_SECRET: "",
    SKIP_WEEKEND: "false",
  });
  const health = await (
    await app.fetch(new Request("https://worker.test/health"), env)
  ).json();
  assert.equal(health.webhook_secret_configured, false);
  assert.equal(health.dry_run, true);

  const longText = (char) => char.repeat(MIN_CHARS);
  const absenText = [
    "/absen",
    `Uraian: ${longText("a")}`,
    `Pembelajaran: ${longText("b")}`,
    `Kendala: ${longText("c")}`,
  ].join("\n");
  const ctx = makeCtx();
  const res = await app.fetch(
    webhookRequest(updatePayload(201, absenText), { secret: null }),
    env,
    ctx,
  );
  assert.equal(res.status, 200);
  await ctx.flush();
  assert.equal(state.submissions.length, 1);
  assert.equal(state.submissions[0].dryRun, true);
  assert.match(sent[0].text, /MODE UJI/);
  assert.match(sent[0].text, /laporan TIDAK dikirim/);

  const sentNoChat = [];
  const stateNoChat = makeState();
  const appNoChat = createWorkerApp({
    telegramFactory: () => makeTelegram(sentNoChat),
    clientFactory: makeClientFactory(stateNoChat),
    logger: makeLogger(),
  });
  const envNoChat = baseEnv({
    TELEGRAM_CHAT_ID: "",
    TELEGRAM_WEBHOOK_SECRET: "",
    TELEGRAM_ALLOWED_USER_ID: "",
  });
  const ctxNoChat = makeCtx();
  await appNoChat.fetch(
    webhookRequest(updatePayload(202, "/status"), { secret: null }),
    envNoChat,
    ctxNoChat,
  );
  await ctxNoChat.flush();
  assert.match(sentNoChat[0].text, /Bot belum dikonfigurasi/);
  assert.equal(stateNoChat.factoryCalls, 0);
});

test("Worker webhook dedup update_id memakai ring terbatas", async () => {
  const sent = [];
  const state = makeState();
  const app = createWorkerApp({
    telegramFactory: () => makeTelegram(sent),
    clientFactory: makeClientFactory(state),
    logger: makeLogger(),
    maxProcessedUpdates: 2,
  });
  const env = baseEnv();

  async function send(updateId) {
    const ctx = makeCtx();
    const res = await app.fetch(
      webhookRequest(updatePayload(updateId, "/id")),
      env,
      ctx,
    );
    await ctx.flush();
    return res.json();
  }

  await send(1);
  await send(2);
  await send(3);
  assert.equal(sent.length, 3);
  assert.deepEqual(await send(3), { ok: true, duplicate: true });
  assert.equal(sent.length, 3);
  assert.deepEqual(await send(1), { ok: true });
  assert.equal(sent.length, 4);
});

test("Worker webhook memproses antrean berurutan dan menunggu bila tanpa ctx.waitUntil", async () => {
  const events = [];
  const sent = [];
  let call = 0;
  const app = createWorkerApp({
    telegramFactory: () => ({
      async send(chatId, text, extra = {}) {
        const current = ++call;
        events.push(`start-${current}`);
        await new Promise((resolve) => setTimeout(resolve, 15));
        events.push(`end-${current}`);
        sent.push({ chatId, text, extra });
        return { message_id: current };
      },
    }),
    clientFactory: makeClientFactory(makeState()),
    logger: makeLogger(),
  });
  const env = baseEnv();
  const ctx1 = makeCtx();
  const ctx2 = makeCtx();
  const [res1, res2] = await Promise.all([
    app.fetch(webhookRequest(updatePayload(301, "/id")), env, ctx1),
    app.fetch(webhookRequest(updatePayload(302, "/id")), env, ctx2),
  ]);
  assert.equal(res1.status, 200);
  assert.equal(res2.status, 200);
  await Promise.all([ctx1.flush(), ctx2.flush()]);
  assert.deepEqual(events, ["start-1", "end-1", "start-2", "end-2"]);
  assert.equal(sent.length, 2);

  const directSent = [];
  const directApp = createWorkerApp({
    telegramFactory: () => makeTelegram(directSent),
    clientFactory: makeClientFactory(makeState()),
    logger: makeLogger(),
  });
  const directRes = await directApp.fetch(
    webhookRequest(updatePayload(303, "/id")),
    env,
  );
  assert.equal(directRes.status, 200);
  assert.equal(directSent.length, 1);
});

test("Worker scheduled mengirim reminder langsung untuk 5 slot WIB", async () => {
  const sent = [];
  const state = makeState();
  const app = createWorkerApp({
    telegramFactory: () => makeTelegram(sent),
    clientFactory: makeClientFactory(state, { day: "2026-12-16" }),
    logger: makeLogger(),
    now: () => new Date("2026-12-16T09:00:00Z"),
  });
  const env = baseEnv({ SKIP_WEEKEND: "false", SKIP_IF_DONE: "true" });

  for (const slot of VALID_SLOTS) {
    const hour = Number(slot.split(":")[0]);
    const result = await app.scheduled(
      scheduledAt(2026, 12, 16, hour, 0),
      env,
    );
    assert.equal(result.status, "sent");
    assert.equal(result.slot, slot);
  }
  assert.equal(sent.length, 5);
  for (let index = 0; index < VALID_SLOTS.length; index += 1) {
    const slot = VALID_SLOTS[index];
    assert.equal(sent[index].chatId, "111");
    assert.match(sent[index].text, new RegExp(`${slot} WIB`));
    assert.ok(sent[index].extra.reply_markup.inline_keyboard);
  }
  assert.equal(state.loginCalls, 5);
  assert.equal(state.homeCalls, 5);

  for (const [hour, minute] of [
    [16, 1],
    [16, 2],
    [8, 58],
    [9, 0],
    [18, 0],
    [23, 58],
    [0, 0],
  ]) {
    const beforeSent = sent.length;
    const beforeLogin = state.loginCalls;
    const result = await app.scheduled(
      scheduledAt(2026, 12, 16, hour, minute),
      env,
    );
    assert.equal(result, undefined);
    assert.equal(sent.length, beforeSent);
    assert.equal(state.loginCalls, beforeLogin);
  }
});

test("Worker scheduled menghormati weekend, libur, sudah absen, dan fail-open", async () => {
  const envActive = baseEnv({ SKIP_WEEKEND: "false", SKIP_IF_DONE: "true" });

  const weekendSent = [];
  const weekendState = makeState();
  const weekendApp = createWorkerApp({
    telegramFactory: () => makeTelegram(weekendSent),
    clientFactory: makeClientFactory(weekendState, { day: "2026-12-19" }),
    logger: makeLogger(),
  });
  const weekend = await weekendApp.scheduled(
    scheduledAt(2026, 12, 19, 16, 0),
    baseEnv({ SKIP_WEEKEND: "true" }),
  );
  assert.equal(weekend.status, "skipped_weekend");
  assert.equal(weekendSent.length, 0);
  assert.equal(weekendState.loginCalls, 0);

  const weekendActive = await weekendApp.scheduled(
    scheduledAt(2026, 12, 19, 16, 0),
    envActive,
  );
  assert.equal(weekendActive.status, "sent");
  assert.equal(weekendSent.length, 1);

  const holidaySent = [];
  const holidayApp = createWorkerApp({
    telegramFactory: () => makeTelegram(holidaySent),
    clientFactory: makeClientFactory(makeState(), {
      day: "2026-12-16",
      home: { is_holiday: true },
    }),
    logger: makeLogger(),
  });
  const holiday = await holidayApp.scheduled(
    scheduledAt(2026, 12, 16, 19, 0),
    envActive,
  );
  assert.equal(holiday.status, "skipped_holiday");
  assert.equal(holidaySent.length, 0);

  const doneSent = [];
  const doneApp = createWorkerApp({
    telegramFactory: () => makeTelegram(doneSent),
    clientFactory: makeClientFactory(makeState(), {
      day: "2026-12-16",
      home: { has_attendance: true },
    }),
    logger: makeLogger(),
  });
  const done = await doneApp.scheduled(
    scheduledAt(2026, 12, 16, 20, 0),
    envActive,
  );
  assert.equal(done.status, "skipped_done");
  assert.equal(doneSent.length, 0);

  const notSkipped = await doneApp.scheduled(
    scheduledAt(2026, 12, 16, 20, 0),
    baseEnv({ SKIP_WEEKEND: "false", SKIP_IF_DONE: "false" }),
  );
  assert.equal(notSkipped.status, "sent");
  assert.equal(doneSent.length, 1);

  const failOpenSent = [];
  const failOpenLogger = makeLogger();
  const failOpenApp = createWorkerApp({
    telegramFactory: () => makeTelegram(failOpenSent),
    clientFactory: makeClientFactory(makeState(), {
      day: "2026-12-16",
      loginError: "SSO sedang down",
    }),
    logger: failOpenLogger,
  });
  const failOpen = await failOpenApp.scheduled(
    scheduledAt(2026, 12, 16, 17, 0),
    envActive,
  );
  assert.equal(failOpen.status, "sent");
  assert.equal(failOpenSent.length, 1);
  assert.match(failOpenSent[0].text, /belum bisa dicek otomatis/);
  assert.match(
    failOpenLogger.logs.join("\n"),
    /gagal cek status Monev: SSO sedang down/,
  );

  const genericSent = [];
  const genericLogger = makeLogger();
  const genericState = makeState();
  const genericApp = createWorkerApp({
    telegramFactory: () => makeTelegram(genericSent),
    clientFactory: makeClientFactory(genericState),
    logger: genericLogger,
  });
  const generic = await genericApp.scheduled(
    scheduledAt(2026, 12, 16, 21, 0),
    baseEnv({
      SKIP_WEEKEND: "false",
      MONEV_USERNAME: "",
      MONEV_PASSWORD: "",
    }),
  );
  assert.equal(generic.status, "sent");
  assert.equal(genericSent.length, 1);
  assert.equal(genericState.factoryCalls, 0);
  assert.match(genericSent[0].text, /belum bisa dicek otomatis/);
  assert.match(genericLogger.logs.join("\n"), /kredensial Monev kosong/);
});

test("Worker default factory memanggil Telegram dan Monev asli via fetch", async () => {
  const day = todayDate();
  const mock = installMonevFetch({
    home: {
      date: day,
      has_attendance: false,
      has_daily_log: false,
      is_holiday: false,
      is_scheduled_off_day: false,
    },
    token: "token-abc",
  });
  const monevFetch = globalThis.fetch;
  const tgCalls = [];
  globalThis.fetch = async (url, opts = {}) => {
    if (String(url).startsWith("https://api.telegram.org/")) {
      const body = JSON.parse(opts.body || "{}");
      tgCalls.push({ url: String(url), body });
      return new Response(
        JSON.stringify({
          ok: true,
          result: { message_id: tgCalls.length },
        }),
        {
          status: 200,
          headers: { "content-type": "application/json" },
        },
      );
    }
    return monevFetch(url, opts);
  };

  try {
    const app = createWorkerApp({ logger: makeLogger() });
    const env = baseEnv({ SKIP_WEEKEND: "false", SKIP_IF_DONE: "false" });
    const ctx = makeCtx();
    const res = await app.fetch(
      webhookRequest(updatePayload(901, "/status")),
      env,
      ctx,
    );
    assert.equal(res.status, 200);
    await ctx.flush();

    assert.equal(tgCalls.length, 1);
    assert.match(tgCalls[0].url, /\/bottg-token\/sendMessage$/);
    assert.equal(String(tgCalls[0].body.chat_id), "111");
    assert.match(tgCalls[0].body.text, /Status Absensi Hari Ini/);
    assert.ok(
      mock.calls.some(
        (call) =>
          call.urlObj.pathname.endsWith("/users/me/home") &&
          call.method === "GET",
      ),
    );

    const reminder = await app.scheduled(
      scheduledAt(2026, 12, 16, 17, 0),
      env,
    );
    assert.equal(reminder.status, "sent");
    assert.equal(tgCalls.length, 2);
    assert.match(tgCalls[1].body.text, /17:00 WIB/);
    assert.ok(tgCalls[1].body.reply_markup.inline_keyboard);
  } finally {
    mock.restore();
  }
});

test("Worker scheduled menangani error konfigurasi, pengiriman, dan waktu tidak valid", async () => {
  const logger = makeLogger();
  const app = createWorkerApp({
    telegramFactory: () => makeTelegram([]),
    clientFactory: makeClientFactory(makeState()),
    logger,
  });
  const env = baseEnv({
    SKIP_WEEKEND: "false",
    TELEGRAM_BOT_TOKEN: "",
  });

  await assert.rejects(
    () => app.scheduled(scheduledAt(2026, 12, 16, 17, 0), env),
    /TELEGRAM_BOT_TOKEN belum diisi/,
  );
  assert.match(logger.errors.join("\n"), /ERROR reminder 17:00 WIB/);

  const sendLogger = makeLogger();
  const failingApp = createWorkerApp({
    telegramFactory: () => makeTelegram([], { error: "telegram down" }),
    clientFactory: makeClientFactory(makeState(), { day: "2026-12-16" }),
    logger: sendLogger,
  });
  await assert.rejects(
    () =>
      failingApp.scheduled(
        scheduledAt(2026, 12, 16, 17, 0),
        baseEnv({ SKIP_WEEKEND: "false" }),
      ),
    /telegram down/,
  );
  assert.match(sendLogger.errors.join("\n"), /ERROR reminder 17:00 WIB: telegram down/);

  const invalidLogger = makeLogger();
  const invalidApp = createWorkerApp({
    telegramFactory: () => makeTelegram([]),
    clientFactory: makeClientFactory(makeState()),
    logger: invalidLogger,
  });
  await assert.rejects(
    () => invalidApp.scheduled({ scheduledTime: "bukan-angka" }, baseEnv()),
    /scheduledTime tidak valid/,
  );
  assert.match(invalidLogger.errors.join("\n"), /scheduledTime tidak valid/);
});
