import assert from "node:assert/strict";
import test from "node:test";

import {
  MIN_CHARS,
  cmdPoll,
  cmdReminder,
  cmdGetChatId,
  cmdSetWebhook,
  cmdDeleteWebhook,
  cmdWebhookInfo,
  main,
  parseArgs,
  todayDate,
} from "../monev_bot.js";
import { installMonevFetch } from "./monev-mock.js";

function setEnv(values) {
  const previous = {};
  for (const [key, value] of Object.entries(values)) {
    previous[key] = process.env[key];
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  return () => {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  };
}

function telegramResponse(body = { ok: true, result: { message_id: 1 } }) {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { "content-type": "application/json" },
  });
}

function withTelegramLayer(telegramHandler, fn) {
  const monevFetch = globalThis.fetch;
  globalThis.fetch = async (url, opts = {}) => {
    if (String(url).startsWith("https://api.telegram.org/")) {
      return telegramHandler(String(url), opts);
    }
    return monevFetch(url, opts);
  };
  return Promise.resolve()
    .then(fn)
    .finally(() => {
      globalThis.fetch = monevFetch;
    });
}

test("parseArgs memvalidasi perintah dan opsi", () => {
  const poll = parseArgs(["poll", "--dry-run"]);
  assert.equal(poll.command, "poll");
  assert.equal(poll.dryRun, true);
  assert.equal(typeof poll.func, "function");

  const reminder = parseArgs(["reminder", "--slot", "19:00", "--force"]);
  assert.equal(reminder.slot, "19:00");
  assert.equal(reminder.force, true);

  const reminderEq = parseArgs(["reminder", "--slot=20:00"]);
  assert.equal(reminderEq.slot, "20:00");

  const login = parseArgs(["test-login", "--debug"]);
  assert.equal(login.debug, true);

  const setWebhook = parseArgs([
    "set-webhook",
    "--url",
    "https://bot.example.com/telegram/webhook",
  ]);
  assert.equal(setWebhook.command, "set-webhook");
  assert.equal(setWebhook.url, "https://bot.example.com/telegram/webhook");
  const setWebhookEq = parseArgs([
    "set-webhook",
    "--url=https://bot.example.com/telegram/webhook",
  ]);
  assert.equal(setWebhookEq.url, "https://bot.example.com/telegram/webhook");
  assert.equal(parseArgs(["delete-webhook"]).command, "delete-webhook");
  assert.equal(parseArgs(["webhook-info"]).command, "webhook-info");

  assert.deepEqual(parseArgs(["--help"]), { help: true });
  assert.throws(() => parseArgs(["tidak-ada"]), /perintah tidak dikenal/);
  assert.throws(() => parseArgs(["poll", "--salah"]), /argumen tidak dikenal/);
  assert.throws(() => parseArgs(["reminder", "--slot"]), /membutuhkan nilai/);
});

test("main mengembalikan kode 2 untuk argumen tidak valid", async () => {
  const originalError = console.error;
  const originalLog = console.log;
  console.error = () => {};
  console.log = () => {};
  try {
    assert.equal(await main(["tidak-ada"]), 2);
    assert.equal(await main([]), 2);
    assert.equal(await main(["--help"]), 0);
  } finally {
    console.error = originalError;
    console.log = originalLog;
  }
});

test("cmdReminder fail-open mengirim pengingat generik tanpa kredensial Monev", async () => {
  const restoreEnv = setEnv({
    MONEV_USERNAME: "",
    MONEV_PASSWORD: "",
    TELEGRAM_BOT_TOKEN: "tg-token",
    TELEGRAM_CHAT_ID: "555",
  });
  const sent = [];
  const mock = installMonevFetch({});
  try {
    await withTelegramLayer(async (url, opts) => {
      sent.push({ url, body: JSON.parse(opts.body) });
      return telegramResponse();
    }, async () => {
      await cmdReminder({ slot: "17:00", force: true });
    });
  } finally {
    mock.restore();
    restoreEnv();
  }
  assert.equal(sent.length, 1);
  assert.equal(sent[0].body.chat_id, "555");
  assert.match(sent[0].body.text, /Saatnya pulang/);
  assert.match(sent[0].body.text, /belum bisa dicek/);
  assert.match(sent[0].body.text, /Pengingat Absensi/);
  assert.ok(sent[0].body.reply_markup.inline_keyboard);
});

test("cmdReminder memakai status Monev dan melewati jika sudah absen", async () => {
  const home = {
    date: todayDate(),
    has_attendance: false,
    has_daily_log: false,
    is_holiday: false,
    is_scheduled_off_day: false,
  };
  const restoreEnv = setEnv({
    MONEV_USERNAME: "user",
    MONEV_PASSWORD: "pass",
    TELEGRAM_BOT_TOKEN: "tg-token",
    TELEGRAM_CHAT_ID: "555",
    SKIP_WEEKEND: "false",
    SKIP_IF_DONE: "true",
  });
  const sent = [];
  const mock = installMonevFetch({ home });
  try {
    await withTelegramLayer(async (url, opts) => {
      sent.push({ url, body: JSON.parse(opts.body) });
      return telegramResponse();
    }, async () => {
      await cmdReminder({ slot: "19:00", force: false });
      assert.equal(sent.length, 1);
      assert.match(sent[0].body.text, /belum tercatat/);
      assert.match(sent[0].body.text, /Isi laporan harian sebelum batas/);

      home.has_attendance = true;
      await cmdReminder({ slot: "19:00", force: false });
      assert.equal(sent.length, 1, "reminder kedua harus dilewati");
    });
  } finally {
    mock.restore();
    restoreEnv();
  }
});

test("cmdPoll dry-run memproses /absen tanpa POST ke Monev", async () => {
  const restoreEnv = setEnv({
    MONEV_USERNAME: "user",
    MONEV_PASSWORD: "pass",
    TELEGRAM_BOT_TOKEN: "tg-token",
    TELEGRAM_CHAT_ID: "111",
    TELEGRAM_ALLOWED_USER_ID: "222",
  });
  const home = {
    date: todayDate(),
    has_attendance: false,
    has_daily_log: false,
    is_holiday: false,
    is_scheduled_off_day: false,
  };
  const monevMock = installMonevFetch({ home });
  const tgCalls = [];
  const longText = (char) => char.repeat(MIN_CHARS);
  const messageText = [
    "/absen",
    `Uraian: ${longText("a")}`,
    `Pembelajaran: ${longText("b")}`,
    `Kendala: ${longText("c")}`,
  ].join("\n");
  const updates = [
    {
      update_id: 50,
      message: {
        message_id: 1,
        date: Math.floor(Date.now() / 1000),
        chat: { id: 111, type: "private" },
        from: { id: 222 },
        text: messageText,
      },
    },
  ];
  try {
    await withTelegramLayer(async (url, opts) => {
      const body = JSON.parse(opts.body);
      tgCalls.push({ url, body });
      if (url.endsWith("/getUpdates")) {
        if (body.offset !== undefined) return telegramResponse({ ok: true, result: [] });
        return telegramResponse({ ok: true, result: updates });
      }
      return telegramResponse();
    }, async () => {
      const code = await cmdPoll({ dryRun: true });
      assert.equal(code, 0);
    });
  } finally {
    monevMock.restore();
    restoreEnv();
  }

  const initialGetUpdates = tgCalls.find(
    (call) => call.url.endsWith("/getUpdates") && call.body.offset === undefined,
  );
  assert.ok(initialGetUpdates);
  assert.deepEqual(initialGetUpdates.body.allowed_updates, ["message", "callback_query"]);
  const sent = tgCalls.find((call) => call.url.endsWith("/sendMessage"));
  assert.ok(sent);
  assert.equal(sent.body.chat_id, 111);
  assert.match(sent.body.text, /Mode uji/);
  assert.match(sent.body.text, /tidak dikirim/);
  const confirm = tgCalls.find(
    (call) => call.url.endsWith("/getUpdates") && call.body.offset !== undefined,
  );
  assert.equal(confirm.body.offset, 51);

  const posts = monevMock.calls.filter(
    (call) =>
      call.method === "POST" && call.urlObj.pathname.endsWith("/attendances/with-daily-log"),
  );
  assert.equal(posts.length, 0);
  assert.ok(
    monevMock.calls.some((call) =>
      call.urlObj.pathname.endsWith("/users/me/home"),
    ),
  );
});

test("cmdPoll mengabaikan chat yang tidak diizinkan", async () => {
  const restoreEnv = setEnv({
    TELEGRAM_BOT_TOKEN: "tg-token",
    TELEGRAM_CHAT_ID: "111",
    TELEGRAM_ALLOWED_USER_ID: undefined,
  });
  const tgCalls = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url, opts = {}) => {
    const body = JSON.parse(opts.body);
    tgCalls.push({ url: String(url), body });
    if (String(url).endsWith("/getUpdates")) {
      if (body.offset !== undefined) return telegramResponse({ ok: true, result: [] });
      return telegramResponse({
        ok: true,
        result: [
          {
            update_id: 9,
            message: {
              chat: { id: 999, type: "private" },
              from: { id: 888 },
              text: "/status",
            },
          },
        ],
      });
    }
    return telegramResponse();
  };
  try {
    await cmdPoll({ dryRun: false });
  } finally {
    globalThis.fetch = originalFetch;
    restoreEnv();
  }
  assert.equal(
    tgCalls.filter((call) => call.url.endsWith("/sendMessage")).length,
    0,
  );
  const confirm = tgCalls.find(
    (call) => call.url.endsWith("/getUpdates") && call.body.offset !== undefined,
  );
  assert.equal(confirm.body.offset, 10);
});

test("perintah webhook memvalidasi URL/secret dan memanggil Bot API", async () => {
  const restoreEnv = setEnv({
    TELEGRAM_BOT_TOKEN: "tg-token",
    TELEGRAM_WEBHOOK_SECRET: "rahasia_123",
    WEBHOOK_URL: undefined,
  });
  const calls = [];
  const originalFetch = globalThis.fetch;
  const originalLog = console.log;
  const logs = [];
  console.log = (line) => logs.push(String(line));
  globalThis.fetch = async (url, opts = {}) => {
    const body = JSON.parse(opts.body);
    calls.push({ url: String(url), body });
    if (String(url).endsWith("/getWebhookInfo")) {
      return telegramResponse({
        ok: true,
        result: { url: "https://bot.example.com/telegram/webhook", pending_update_count: 0 },
      });
    }
    return telegramResponse({ ok: true, result: true });
  };
  try {
    await assert.rejects(() => cmdSetWebhook({ url: "" }), /URL webhook belum diisi/);
    await assert.rejects(
      () => cmdSetWebhook({ url: "http://bot.example.com/telegram/webhook" }),
      /harus menggunakan HTTPS/,
    );

    const cleanEnv = setEnv({ TELEGRAM_WEBHOOK_SECRET: "bad secret!" });
    try {
      await assert.rejects(
        () => cmdSetWebhook({ url: "https://bot.example.com/telegram/webhook" }),
        /TELEGRAM_WEBHOOK_SECRET harus/,
      );
    } finally {
      cleanEnv();
    }

    await cmdSetWebhook({ url: "https://bot.example.com/telegram/webhook" });
    assert.equal(calls.length, 2);
    assert.ok(calls[0].url.endsWith("/setWebhook"));
    assert.deepEqual(calls[0].body, {
      url: "https://bot.example.com/telegram/webhook",
      allowed_updates: ["message", "callback_query"],
      secret_token: "rahasia_123",
    });
    assert.ok(calls[1].url.endsWith("/getWebhookInfo"));
    assert.match(logs.join("\n"), /Webhook Telegram terdaftar/);
    assert.match(logs.join("\n"), /URL aktif: https:\/\/bot\.example\.com\/telegram\/webhook/);

    await cmdDeleteWebhook();
    assert.ok(calls[2].url.endsWith("/deleteWebhook"));
    assert.deepEqual(calls[2].body, {});
    assert.match(logs.join("\n"), /Webhook Telegram dihapus/);

    await cmdWebhookInfo();
    assert.ok(calls[3].url.endsWith("/getWebhookInfo"));
    assert.match(logs.join("\n"), /"pending_update_count": 0/);
  } finally {
    globalThis.fetch = originalFetch;
    console.log = originalLog;
    restoreEnv();
  }
});

test("cmdGetChatId menampilkan chat unik", async () => {
  const restoreEnv = setEnv({ TELEGRAM_BOT_TOKEN: "tg-token" });
  const originalFetch = globalThis.fetch;
  const originalLog = console.log;
  const lines = [];
  console.log = (line) => lines.push(String(line));
  globalThis.fetch = async () =>
    telegramResponse({
      ok: true,
      result: [
        {
          update_id: 1,
          message: {
            chat: { id: 123, type: "private", first_name: "Budi", username: "budi" },
          },
        },
        {
          update_id: 2,
          message: {
            chat: { id: 123, type: "private", first_name: "Budi", username: "budi" },
          },
        },
        {
          update_id: 3,
          message: {
            chat: { id: -456, type: "group", title: "Tim" },
          },
        },
      ],
    });
  try {
    await cmdGetChatId();
  } finally {
    globalThis.fetch = originalFetch;
    console.log = originalLog;
    restoreEnv();
  }
  assert.equal(lines.length, 2);
  assert.match(lines[0], /chat_id=123 type=private name=Budi/);
  assert.match(lines[1], /chat_id=-456 type=group name=Tim/);
});
