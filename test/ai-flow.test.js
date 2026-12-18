import assert from "node:assert/strict";
import test from "node:test";

import {
  OpenCodeError,
  createBotRuntime,
  createConfig,
  handleTelegramUpdate,
  todayDate,
} from "../monev_bot.js";

const CHAT_BASE = "https://opencode.ai/inference/openai/v1";
const DEFAULT_MODEL = "deepseek-v4.1-flash";
const OTHER_MODEL = "claude-sonnet-5";

function modelInfo(id) {
  return {
    id,
    name: id,
    protocol: id === OTHER_MODEL ? "messages" : "chat-completions",
    baseUrl: id === OTHER_MODEL
      ? "https://opencode.ai/inference/anthropic/v1"
      : CHAT_BASE,
    provider: "opencode",
  };
}

function report(activity, lesson, obstacle) {
  return [
    "**1. Uraian Aktivitas**",
    activity,
    "",
    "**2. Pembelajaran yang Didapat**",
    lesson,
    "",
    "**3. Kendala yang Dialami**",
    obstacle,
  ].join("\n");
}

const LONG_A = `Aktivitas mengerjakan integrasi API backend. ${"a".repeat(100)}`;
const LONG_B = `Pembelajaran memahami alur autentikasi dan testing. ${"b".repeat(100)}`;
const LONG_C = `Kendala koordinasi data masih menunggu klarifikasi. ${"c".repeat(100)}`;
const LONG_A2 = `Aktivitas revisi integrasi API backend. ${"d".repeat(100)}`;
const LONG_B2 = `Pembelajaran revisi memahami deployment. ${"e".repeat(100)}`;
const LONG_C2 = `Kendala deployment membutuhkan pengecekan. ${"f".repeat(100)}`;
const LONG_A3 = `Aktivitas baru hari ini. ${"g".repeat(100)}`;
const LONG_B3 = `Pembelajaran baru hari ini. ${"h".repeat(100)}`;
const LONG_C3 = `Kendala baru hari ini. ${"i".repeat(100)}`;

function makeTelegram() {
  const sent = [];
  const edits = [];
  const markupEdits = [];
  const callbacks = [];
  return {
    sent,
    edits,
    markupEdits,
    callbacks,
    async send(chatId, text, extra = {}) {
      sent.push({ chatId, text, extra });
      return { message_id: sent.length };
    },
    async editMessageText(chatId, messageId, text, extra = {}) {
      edits.push({ chatId, messageId, text, extra });
      return { message_id: messageId };
    },
    async editMessageReplyMarkup(chatId, messageId, replyMarkup) {
      markupEdits.push({ chatId, messageId, replyMarkup });
      return { message_id: messageId };
    },
    async answerCallbackQuery(callbackQueryId, extra = {}) {
      callbacks.push({ callbackQueryId, ...extra });
      return true;
    },
  };
}

function makeMonev() {
  const state = { login: 0, home: 0, submits: [] };
  return {
    state,
    async login() {
      state.login += 1;
      return "token";
    },
    async home() {
      state.home += 1;
      return {
        date: todayDate(),
        has_attendance: false,
        has_daily_log: false,
        is_holiday: false,
        is_scheduled_off_day: false,
      };
    },
    async submitToday(activity, lesson, obstacle, dryRun) {
      state.submits.push({ activity, lesson, obstacle, dryRun });
      return {
        ok: true,
        reason: dryRun ? "dry_run" : "submitted",
        date: todayDate(),
        home: { date: todayDate() },
        payload: {
          activity_log: activity,
          lesson_learned: lesson,
          obstacles: obstacle,
        },
      };
    },
  };
}

function makeAiClient({
  models = [DEFAULT_MODEL, OTHER_MODEL],
  queue = [],
} = {}) {
  const state = { listModels: 0, resolve: [], generate: [] };
  const responses = [...queue];
  return {
    state,
    async listModels() {
      state.listModels += 1;
      return models.map(modelInfo);
    },
    async resolveModel(id) {
      state.resolve.push(id);
      if (!models.includes(id)) {
        throw new OpenCodeError(`Model "${id}" tidak tersedia. Cek /models.`);
      }
      return modelInfo(id);
    },
    async generate(args) {
      state.generate.push(args);
      const next = responses.shift();
      if (next instanceof Error) throw next;
      if (typeof next === "string") return next;
      if (!next) {
        return report(LONG_A3, LONG_B3, LONG_C3);
      }
      return report(next.a, next.b, next.c);
    },
  };
}

function makeRuntime({ ai, monev, env = {}, stateKv = null }) {
  const telegram = makeTelegram();
  const config = createConfig({
    MONEV_USERNAME: "user",
    MONEV_PASSWORD: "pass",
    TELEGRAM_BOT_TOKEN: "tg",
    TELEGRAM_CHAT_ID: "111",
    OPENCODE_API_KEY: "oc_test",
    ...env,
  });
  const runtime = createBotRuntime({
    telegram,
    config,
    clientFactory: () => monev,
    aiClientFactory: () => ai,
    stateKv,
  });
  return { runtime, telegram, config };
}

function makeKv() {
  const data = new Map();
  const calls = [];
  return {
    data,
    calls,
    async get(key) {
      calls.push({ op: "get", key });
      return data.has(key) ? data.get(key) : null;
    },
    async put(key, value, options = {}) {
      calls.push({ op: "put", key, options });
      data.set(key, value);
    },
    async delete(key) {
      calls.push({ op: "delete", key });
      data.delete(key);
    },
  };
}

function update(text, extra = {}) {
  return {
    update_id: Math.floor(Math.random() * 1e9),
    message: {
      message_id: 1,
      date: Math.floor(Date.now() / 1000),
      chat: { id: 111, type: "private" },
      from: { id: 222 },
      text,
      ...extra,
    },
  };
}

function callbackUpdate(data, options = {}) {
  return {
    update_id: Math.floor(Math.random() * 1e9),
    callback_query: {
      id: options.id || `cb-${Math.random()}`,
      from: { id: options.userId ?? 222 },
      message: {
        message_id: options.messageId ?? 1,
        date: Math.floor(Date.now() / 1000),
        chat: { id: options.chatId ?? 111, type: "private" },
        text: "pesan",
      },
      data,
    },
  };
}

test("alur /ai -> revisi -> /kirim -> sesi baru, tanpa mengirim sebelum konfirmasi", async () => {
  const ai = makeAiClient({
    queue: [
      { a: LONG_A, b: LONG_B, c: LONG_C },
      { a: LONG_A2, b: LONG_B2, c: LONG_C2 },
      { a: LONG_A3, b: LONG_B3, c: LONG_C3 },
    ],
  });
  const monev = makeMonev();
  const { runtime, telegram } = makeRuntime({ ai, monev });

  await handleTelegramUpdate(
    update("/ai hari ini mengerjakan endpoint API"),
    runtime,
  );
  assert.equal(ai.state.generate.length, 1);
  assert.equal(ai.state.generate[0].model.id, DEFAULT_MODEL);
  assert.match(ai.state.generate[0].system, /GENERATOR LOGBOOK/);
  assert.match(ai.state.generate[0].sessionId, /^monev-/);
  const firstSessionId = ai.state.generate[0].sessionId;
  assert.deepEqual(ai.state.generate[0].messages, [
    { role: "user", content: "hari ini mengerjakan endpoint API" },
  ]);
  assert.equal(monev.state.submits.length, 0, "belum boleh submit");
  assert.equal(telegram.sent.length, 1);
  assert.match(telegram.sent[0].text, /Pratinjau Logbook AI/);
  assert.match(telegram.sent[0].text, /1 · Uraian/);
  assert.ok(telegram.sent[0].text.includes(LONG_A));

  await handleTelegramUpdate(
    update("tambahkan kendala deployment"),
    runtime,
  );
  assert.equal(ai.state.generate.length, 2);
  assert.equal(ai.state.generate[1].sessionId, firstSessionId);
  assert.equal(ai.state.generate[1].messages.length, 3);
  assert.equal(
    ai.state.generate[1].messages[0].content,
    "hari ini mengerjakan endpoint API",
  );
  assert.equal(ai.state.generate[1].messages[1].role, "assistant");
  assert.equal(
    ai.state.generate[1].messages[2].content,
    "tambahkan kendala deployment",
  );
  assert.equal(telegram.sent.length, 2);
  assert.ok(telegram.sent[1].text.includes(LONG_A2));

  await handleTelegramUpdate(update("/kirim"), runtime);
  assert.equal(monev.state.submits.length, 1);
  assert.deepEqual(monev.state.submits[0], {
    activity: LONG_A2,
    lesson: LONG_B2,
    obstacle: LONG_C2,
    dryRun: false,
  });
  assert.match(telegram.sent[2].text, /Absensi terkirim/);

  await handleTelegramUpdate(update("/kirim"), runtime);
  assert.equal(monev.state.submits.length, 1);
  assert.match(telegram.sent[3].text, /Belum ada pratinjau/);

  await handleTelegramUpdate(update("/ai catatan baru yang singkat"), runtime);
  assert.equal(ai.state.generate.length, 3);
  assert.equal(ai.state.generate[2].messages.length, 1);
  assert.notEqual(ai.state.generate[2].sessionId, firstSessionId);
  assert.equal(
    ai.state.generate[2].messages[0].content,
    "catatan baru yang singkat",
  );

  await handleTelegramUpdate(update("/batal"), runtime);
  assert.match(telegram.sent[5].text, /Sesi AI dibatalkan/);
  await handleTelegramUpdate(update("/batal"), runtime);
  assert.match(telegram.sent[6].text, /Tidak ada sesi AI aktif/);
});

test("/models, /model, pilihan model dipakai sesi berikutnya", async () => {
  const ai = makeAiClient({ queue: [{ a: LONG_A, b: LONG_B, c: LONG_C }] });
  const monev = makeMonev();
  const { runtime, telegram } = makeRuntime({ ai, monev });

  await handleTelegramUpdate(update("/models"), runtime);
  assert.match(telegram.sent[0].text, /Model AI<\/b> · 2/);
  assert.match(
    telegram.sent[0].text,
    /<pre>1\. claude-sonnet-5\n2\. deepseek-v4\.1-flash<\/pre>/,
  );

  await handleTelegramUpdate(update("/models deepseek"), runtime);
  const filteredList = /<pre>([\s\S]*?)<\/pre>/.exec(telegram.sent[1].text);
  assert.ok(filteredList);
  assert.equal(filteredList[1].trim(), `2. ${DEFAULT_MODEL}`);

  await handleTelegramUpdate(update("/model 1"), runtime);
  assert.match(telegram.sent[2].text, new RegExp(OTHER_MODEL));
  await handleTelegramUpdate(update("/model"), runtime);
  assert.match(telegram.sent[3].text, new RegExp(`Aktif: <code>${OTHER_MODEL}`));

  await handleTelegramUpdate(update("/ai catatan dengan model lain"), runtime);
  assert.equal(ai.state.generate[0].model.id, OTHER_MODEL);

  await handleTelegramUpdate(update("/model 99"), runtime);
  assert.match(telegram.sent[5].text, /AI gagal/);
  assert.match(telegram.sent[5].text, /Nomor model tidak valid/);

  await handleTelegramUpdate(update("/model tidak-ada"), runtime);
  assert.match(telegram.sent[6].text, /AI gagal/);
  assert.match(telegram.sent[6].text, /tidak tersedia/);

  await handleTelegramUpdate(update("/model default"), runtime);
  assert.match(telegram.sent[7].text, new RegExp(DEFAULT_MODEL));

  await handleTelegramUpdate(update(`/model ${OTHER_MODEL}`), runtime);
  assert.match(telegram.sent[8].text, new RegExp(OTHER_MODEL));
});

test("hasil AI tidak valid tidak disimpan; revisi gagal mempertahankan pratinjau lama", async () => {
  const invalid = "**1. Uraian Aktivitas**\nterlalu pendek";
  const ai = makeAiClient({
    queue: [
      invalid,
      invalid,
      { a: LONG_A, b: LONG_B, c: LONG_C },
      new OpenCodeError("Rate limit OpenCode tercapai."),
    ],
  });
  const monev = makeMonev();
  const { runtime, telegram } = makeRuntime({ ai, monev });

  await handleTelegramUpdate(update("/ai catatan pertama"), runtime);
  assert.match(telegram.sent[0].text, /AI gagal/);
  assert.match(telegram.sent[0].text, /belum valid/);
  await handleTelegramUpdate(update("/kirim"), runtime);
  assert.match(telegram.sent[1].text, /Belum ada pratinjau/);

  await handleTelegramUpdate(update("/ai catatan valid"), runtime);
  assert.match(telegram.sent[2].text, /Pratinjau Logbook AI/);
  await handleTelegramUpdate(update("/revisi ubah sedikit"), runtime);
  assert.match(telegram.sent[3].text, /AI gagal/);

  await handleTelegramUpdate(update("/kirim"), runtime);
  assert.equal(monev.state.submits.length, 1);
  assert.equal(monev.state.submits[0].activity, LONG_A);
});

test("hasil AI pendek otomatis diminta perbaiki satu kali", async () => {
  const invalid = "**1. Uraian Aktivitas**\nterlalu pendek";
  const ai = makeAiClient({
    queue: [
      invalid,
      { a: LONG_A, b: LONG_B, c: LONG_C },
    ],
  });
  const monev = makeMonev();
  const { runtime, telegram } = makeRuntime({ ai, monev });
  await handleTelegramUpdate(update("/ai catatan"), runtime);
  assert.equal(ai.state.generate.length, 2);
  assert.equal(ai.state.generate[1].messages.length, 3);
  assert.match(ai.state.generate[1].messages[2].content, /minimal 100 karakter/i);
  assert.equal(
    ai.state.generate[1].sessionId,
    ai.state.generate[0].sessionId,
  );
  assert.match(telegram.sent[0].text, /Pratinjau Logbook AI/);
  await handleTelegramUpdate(update("/kirim"), runtime);
  assert.equal(monev.state.submits.length, 1);
});

test("pilihan model dan sesi AI bertahan di KV antar runtime/isolate", async () => {
  const kv = makeKv();
  const ai = makeAiClient({
    queue: [{ a: LONG_A, b: LONG_B, c: LONG_C }],
  });
  const monev = makeMonev();
  const first = makeRuntime({ ai, monev, stateKv: kv });
  await handleTelegramUpdate(
    update(`/model ${OTHER_MODEL}`),
    first.runtime,
  );
  await handleTelegramUpdate(update("/ai catatan tersimpan"), first.runtime);
  assert.equal(kv.data.get("monev:model:111"), OTHER_MODEL);
  assert.ok(kv.data.get("monev:session:111"));
  assert.ok(
    kv.calls.some(
      (call) =>
        call.op === "put" &&
        call.key === "monev:session:111" &&
        call.options.expirationTtl >= 60,
    ),
  );
  assert.match(first.telegram.sent[1].text, /claude-sonnet-5/);

  // Simulasi isolate baru: runtime baru, Telegram baru, KV yang sama.
  const second = makeRuntime({ ai, monev, stateKv: kv });
  await handleTelegramUpdate(update("/model"), second.runtime);
  assert.match(
    second.telegram.sent[0].text,
    /Aktif: <code>claude-sonnet-5<\/code>/,
  );
  await handleTelegramUpdate(update("/help"), second.runtime);
  assert.match(second.telegram.sent[1].text, /Model: <code>claude-sonnet-5/);
  await handleTelegramUpdate(update("/kirim"), second.runtime);
  assert.equal(monev.state.submits.length, 1);
  assert.equal(monev.state.submits[0].activity, LONG_A);
  assert.match(second.telegram.sent[2].text, /Absensi terkirim/);
  assert.match(second.telegram.sent[2].text, /🤖 <code>claude-sonnet-5/);
  assert.equal(kv.data.has("monev:session:111"), false);
  assert.equal(kv.data.get("monev:model:111"), OTHER_MODEL);
});

test("sesi kedaluwarsa/lewat hari dibersihkan dan model list panjang dipecah", async () => {
  const ai = makeAiClient({ queue: [{ a: LONG_A, b: LONG_B, c: LONG_C }] });
  const monev = makeMonev();
  const { runtime, telegram } = makeRuntime({
    ai,
    monev,
    env: { MAX_MESSAGE_AGE_HOURS: "1" },
  });
  await handleTelegramUpdate(update("/ai catatan"), runtime);
  const session = await runtime.getAiSession(111);
  assert.ok(session);
  await runtime.saveAiSession(111, {
    ...session,
    date: "2020-01-01",
  });
  await handleTelegramUpdate(update("/kirim"), runtime);
  assert.match(telegram.sent[1].text, /Belum ada pratinjau/);

  const many = Array.from(
    { length: 180 },
    (_, index) => `model-${String(index).padStart(3, "0")}-${"x".repeat(20)}`,
  );
  const bigAi = makeAiClient({ models: many });
  const big = makeRuntime({ ai: bigAi, monev: makeMonev() });
  await handleTelegramUpdate(update("/models"), big.runtime);
  assert.ok(big.telegram.sent.length >= 2);
  assert.ok(big.telegram.sent.every((item) => item.text.includes("<pre>")));
  const combined = big.telegram.sent.map((item) => item.text).join("\n");
  assert.ok(combined.includes(`1. ${many[0]}`));
  assert.ok(combined.includes(`180. ${many[many.length - 1]}`));
});

test("/help menampilkan tombol inline dan menu callback mengedit pesan", async () => {
  const ai = makeAiClient();
  const monev = makeMonev();
  const { runtime, telegram } = makeRuntime({ ai, monev });

  await handleTelegramUpdate(update("/help"), runtime);
  const help = telegram.sent[0];
  assert.match(help.text, /Bot Absensi Monev/);
  const helpButtons = help.extra.reply_markup.inline_keyboard.flat();
  assert.ok(helpButtons.some((b) => b.callback_data === "menu:absen"));
  assert.ok(helpButtons.some((b) => b.callback_data === "menu:ai"));
  assert.ok(helpButtons.some((b) => b.callback_data === "menu:model"));
  assert.ok(helpButtons.some((b) => b.callback_data === "menu:id"));
  assert.ok(helpButtons.some((b) => b.callback_data === "status:refresh"));
  assert.ok(helpButtons.some((b) => /dashboard\/riwayat/.test(b.url)));

  await handleTelegramUpdate(
    callbackUpdate("menu:absen", { messageId: 11 }),
    runtime,
  );
  assert.equal(telegram.edits[0].messageId, 11);
  assert.match(telegram.edits[0].text, /Format \/absen/);
  assert.equal(
    telegram.edits[0].extra.reply_markup.inline_keyboard[0][0].callback_data,
    "menu:home",
  );

  await handleTelegramUpdate(
    callbackUpdate("menu:model", { messageId: 11 }),
    runtime,
  );
  assert.match(telegram.edits[1].text, /Model AI/);
  assert.match(telegram.edits[1].text, new RegExp(DEFAULT_MODEL));

  await handleTelegramUpdate(
    callbackUpdate("menu:id", { messageId: 11 }),
    runtime,
  );
  assert.match(telegram.edits[2].text, /Chat ID: <code>111<\/code>/);
  assert.match(telegram.edits[2].text, /User ID: <code>222<\/code>/);

  await handleTelegramUpdate(
    callbackUpdate("menu:ai", { messageId: 11 }),
    runtime,
  );
  assert.match(telegram.edits[3].text, /\/ai catatan/);

  await handleTelegramUpdate(
    callbackUpdate("menu:home", { messageId: 11 }),
    runtime,
  );
  assert.match(telegram.edits[4].text, /Bot Absensi Monev/);
  assert.ok(
    telegram.edits[4].extra.reply_markup.inline_keyboard
      .flat()
      .some((b) => b.callback_data === "menu:absen"),
  );
  assert.equal(telegram.callbacks.length, 5);
  assert.ok(telegram.callbacks.every((item) => item.showAlert !== true));
});

test("/status dan callback status:refresh memakai keyboard tombol", async () => {
  const ai = makeAiClient();
  const monev = makeMonev();
  const { runtime, telegram } = makeRuntime({
    ai,
    monev,
    env: { TELEGRAM_ALLOWED_USER_ID: "222" },
  });

  await handleTelegramUpdate(update("/status"), runtime);
  const keyboard = telegram.sent[0].extra.reply_markup.inline_keyboard;
  assert.match(keyboard[0][0].url, /dashboard\/riwayat/);
  assert.equal(keyboard[0][1].callback_data, "status:refresh");
  assert.equal(monev.state.home, 1);

  await handleTelegramUpdate(
    callbackUpdate("status:refresh", { messageId: 21 }),
    runtime,
  );
  assert.equal(monev.state.home, 2);
  assert.equal(telegram.edits[0].messageId, 21);
  assert.match(telegram.edits[0].text, /Status Hari Ini/);
  assert.equal(
    telegram.edits[0].extra.reply_markup.inline_keyboard[0][1].callback_data,
    "status:refresh",
  );
  assert.equal(telegram.callbacks[0].text, "Status diperbarui.");

  await handleTelegramUpdate(
    callbackUpdate("status:refresh", { messageId: 21, userId: 999 }),
    runtime,
  );
  assert.equal(monev.state.home, 2);
  assert.equal(telegram.edits.length, 1);
  assert.match(telegram.callbacks[1].text, /Tidak diizinkan/);
  assert.equal(telegram.callbacks[1].showAlert, true);

  await handleTelegramUpdate(
    callbackUpdate("status:refresh", { messageId: 21, chatId: 999 }),
    runtime,
  );
  assert.equal(monev.state.home, 2);
  assert.equal(telegram.edits.length, 1);
  assert.match(telegram.callbacks[2].text, /Tidak diizinkan/);
  assert.equal(telegram.callbacks[2].showAlert, true);
});

test("tombol pratinjau AI mengirim dan membatalkan sesi", async () => {
  const ai = makeAiClient({
    queue: [
      { a: LONG_A, b: LONG_B, c: LONG_C },
      { a: LONG_A2, b: LONG_B2, c: LONG_C2 },
    ],
  });
  const monev = makeMonev();
  const { runtime, telegram } = makeRuntime({ ai, monev });

  await handleTelegramUpdate(update("/ai catatan pertama"), runtime);
  const previewButtons =
    telegram.sent[0].extra.reply_markup.inline_keyboard[0];
  assert.deepEqual(
    previewButtons.map((b) => b.callback_data),
    ["ai:send", "ai:cancel"],
  );

  await handleTelegramUpdate(
    callbackUpdate("ai:send", { messageId: 31, id: "cb-send" }),
    runtime,
  );
  assert.equal(monev.state.submits.length, 1);
  assert.equal(telegram.edits.length, 1);
  assert.equal(telegram.edits[0].messageId, 31);
  assert.match(telegram.edits[0].text, /Absensi terkirim/);
  assert.match(telegram.edits[0].text, new RegExp(DEFAULT_MODEL));
  assert.deepEqual(telegram.edits[0].extra.reply_markup, {
    inline_keyboard: [],
  });
  assert.equal(telegram.callbacks[0].callbackQueryId, "cb-send");
  assert.equal(telegram.callbacks[0].text, "Terkirim.");
  assert.equal(await runtime.getAiSession(111), null);

  // Klik kedua dari pesan lama tidak boleh mengirim ulang.
  await handleTelegramUpdate(
    callbackUpdate("ai:send", { messageId: 31 }),
    runtime,
  );
  assert.equal(monev.state.submits.length, 1);
  assert.equal(telegram.markupEdits.length, 1);
  assert.deepEqual(telegram.markupEdits[0].replyMarkup, {
    inline_keyboard: [],
  });
  assert.match(telegram.callbacks[1].text, /Sesi AI sudah tidak ada/);
  assert.equal(telegram.callbacks[1].showAlert, true);

  await handleTelegramUpdate(update("/ai catatan kedua"), runtime);
  await handleTelegramUpdate(
    callbackUpdate("ai:cancel", { messageId: 32 }),
    runtime,
  );
  assert.equal(telegram.edits.length, 2);
  assert.equal(telegram.edits[1].messageId, 32);
  assert.match(telegram.edits[1].text, /Sesi AI dibatalkan/);
  assert.deepEqual(telegram.edits[1].extra.reply_markup, {
    inline_keyboard: [],
  });
  assert.equal(telegram.callbacks.at(-1).text, "Dibatalkan.");
  assert.equal(await runtime.getAiSession(111), null);
});

test("tombol kirim AI mempertahankan sesi bila pengiriman gagal", async () => {
  const ai = makeAiClient({
    queue: [{ a: LONG_A, b: LONG_B, c: LONG_C }],
  });
  const baseMonev = makeMonev();
  let failOnce = true;
  const monev = {
    state: baseMonev.state,
    async login() {
      return baseMonev.login();
    },
    async home() {
      return baseMonev.home();
    },
    async submitToday(...args) {
      if (failOnce) {
        failOnce = false;
        throw new Error("jaringan putus");
      }
      return baseMonev.submitToday(...args);
    },
  };
  const { runtime, telegram } = makeRuntime({ ai, monev });

  await handleTelegramUpdate(update("/ai catatan"), runtime);
  await handleTelegramUpdate(
    callbackUpdate("ai:send", { messageId: 41 }),
    runtime,
  );
  assert.equal(baseMonev.state.submits.length, 0);
  assert.ok(await runtime.getAiSession(111));
  assert.equal(telegram.edits.length, 0);
  assert.match(telegram.callbacks[0].text, /Gagal: jaringan putus/);
  assert.equal(telegram.callbacks[0].showAlert, true);

  await handleTelegramUpdate(
    callbackUpdate("ai:send", { messageId: 41 }),
    runtime,
  );
  assert.equal(baseMonev.state.submits.length, 1);
  assert.equal(telegram.edits.length, 1);
  assert.match(telegram.edits[0].text, /Absensi terkirim/);
  assert.equal(await runtime.getAiSession(111), null);
});
