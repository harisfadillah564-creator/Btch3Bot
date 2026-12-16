import assert from "node:assert/strict";
import test from "node:test";

import { createApiServer, resolvePort, startApiServer } from "../api.js";
import { MIN_CHARS, todayDate } from "../monev_bot.js";

async function withApiServer(options, fn) {
  const server = createApiServer(options);
  const started = await startApiServer({
    ...options,
    server,
    port: 0,
    host: "127.0.0.1",
  });
  try {
    return await fn(`http://127.0.0.1:${started.port}`, server);
  } finally {
    await new Promise((resolve) => {
      server.close(resolve);
      if (typeof server.closeIdleConnections === "function") {
        server.closeIdleConnections();
      }
      if (typeof server.closeAllConnections === "function") {
        server.closeAllConnections();
      }
    });
  }
}

function makeFakeTelegram(sent) {
  return {
    async send(chatId, text, extra = {}) {
      sent.push({ chatId, text, extra });
      return { message_id: sent.length };
    },
  };
}

function makeFakeClient(state) {
  const day = todayDate();
  return {
    async login() {
      state.loginCalls += 1;
      return "token";
    },
    async home() {
      return {
        date: day,
        has_attendance: false,
        has_daily_log: false,
        is_holiday: false,
        is_scheduled_off_day: false,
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
}

function updatePayload(updateId, text, overrides = {}) {
  return {
    update_id: updateId,
    message: {
      message_id: updateId,
      date: Math.floor(Date.now() / 1000),
      chat: { id: 111, type: "private" },
      from: { id: 222 },
      text,
      ...overrides,
    },
  };
}

test("API health, route tidak dikenal, dan metode salah", async () => {
  const sent = [];
  await withApiServer(
    {
      telegram: makeFakeTelegram(sent),
      dryRun: false,
      webhookSecret: "rahasia",
      allowedChat: "111",
      clientFactory: () => makeFakeClient({ loginCalls: 0, submissions: [] }),
    },
    async (base) => {
      const healthRes = await fetch(`${base}/health`);
      assert.equal(healthRes.status, 200);
      const health = await healthRes.json();
      assert.equal(health.ok, true);
      assert.equal(health.service, "monev-absensi-bot-api");
      assert.equal(health.webhook_path, "/telegram/webhook");
      assert.equal(health.webhook_secret_configured, true);
      assert.equal(health.dry_run, false);
      assert.match(health.wib, /^\d{2}:\d{2}$/);
      assert.equal(typeof health.uptime_seconds, "number");

      const wrongMethod = await fetch(`${base}/health`, { method: "POST" });
      assert.equal(wrongMethod.status, 405);
      assert.equal(wrongMethod.headers.get("allow"), "GET");

      const notFound = await fetch(`${base}/tidak-ada`);
      assert.equal(notFound.status, 404);

      const webhookGet = await fetch(`${base}/telegram/webhook`);
      assert.equal(webhookGet.status, 405);
      assert.equal(webhookGet.headers.get("allow"), "POST");
    },
  );
});

test("API webhook memvalidasi secret, JSON, dan ukuran body", async () => {
  const sent = [];
  const state = { loginCalls: 0, submissions: [] };
  await withApiServer(
    {
      telegram: makeFakeTelegram(sent),
      dryRun: false,
      webhookSecret: "rahasia",
      allowedChat: "111",
      clientFactory: () => makeFakeClient(state),
      maxBodyBytes: 500,
    },
    async (base) => {
      const withoutSecret = await fetch(`${base}/telegram/webhook`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(updatePayload(1, "/start")),
      });
      assert.equal(withoutSecret.status, 401);

      const wrongSecret = await fetch(`${base}/telegram/webhook`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-telegram-bot-api-secret-token": "salah",
        },
        body: JSON.stringify(updatePayload(1, "/start")),
      });
      assert.equal(wrongSecret.status, 401);

      const invalidJson = await fetch(`${base}/telegram/webhook`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-telegram-bot-api-secret-token": "rahasia",
        },
        body: "{bukan json",
      });
      assert.equal(invalidJson.status, 400);

      const duplicateShape = await fetch(`${base}/telegram/webhook`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-telegram-bot-api-secret-token": "rahasia",
        },
        body: JSON.stringify([1, 2, 3]),
      });
      assert.equal(duplicateShape.status, 200);
      const ignored = await duplicateShape.json();
      assert.equal(ignored.ignored, true);

      const tooLarge = await fetch(`${base}/telegram/webhook`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-telegram-bot-api-secret-token": "rahasia",
        },
        body: JSON.stringify({ update_id: 2, pad: "x".repeat(1000) }),
      });
      assert.equal(tooLarge.status, 413);
      assert.equal(sent.length, 0);
      assert.equal(state.loginCalls, 0);
    },
  );
});

test("API webhook memproses chat realtime, dedup update_id, dan cache login", async () => {
  const sent = [];
  const state = { loginCalls: 0, submissions: [] };
  await withApiServer(
    {
      telegram: makeFakeTelegram(sent),
      dryRun: false,
      webhookSecret: "rahasia",
      allowedChat: "111",
      allowedUser: "222",
      clientFactory: () => makeFakeClient(state),
    },
    async (base) => {
      const post = (update) =>
        fetch(`${base}/telegram/webhook`, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-telegram-bot-api-secret-token": "rahasia",
          },
          body: JSON.stringify(update),
        });

      const start = await post(updatePayload(101, "/start"));
      assert.equal(start.status, 200);
      assert.deepEqual(await start.json(), { ok: true });
      assert.equal(sent.length, 1);
      assert.match(sent[0].text, /Bot Absensi Monev MagangHub/);

      const duplicate = await post(updatePayload(101, "/start"));
      assert.equal(duplicate.status, 200);
      assert.deepEqual(await duplicate.json(), { ok: true, duplicate: true });
      assert.equal(sent.length, 1);

      const status = await post(updatePayload(102, "/status"));
      assert.equal(status.status, 200);
      assert.equal(sent.length, 2);
      assert.match(sent[1].text, /Status Absensi Hari Ini/);
      assert.equal(state.loginCalls, 1);

      const longText = (char) => char.repeat(MIN_CHARS);
      const absenText = [
        "/absen",
        `Uraian: ${longText("a")}`,
        `Pembelajaran: ${longText("b")}`,
        `Kendala: ${longText("c")}`,
      ].join("\n");
      const absen = await post(updatePayload(103, absenText));
      assert.equal(absen.status, 200);
      assert.equal(state.loginCalls, 1, "klien Monev harus dipakai ulang");
      assert.equal(state.submissions.length, 1);
      assert.equal(state.submissions[0].dryRun, false);
      assert.equal(state.submissions[0].activity, longText("a"));
      assert.match(sent[2].text, /Absensi berhasil dikirim/);

      const wrongUser = await post(
        updatePayload(104, "/status", { from: { id: 999 } }),
      );
      assert.equal(wrongUser.status, 200);
      assert.equal(sent.length, 3, "user tidak diizinkan harus diabaikan");

      const wrongChat = await post(
        updatePayload(105, "/status", { chat: { id: 999, type: "private" } }),
      );
      assert.equal(wrongChat.status, 200);
      assert.equal(sent.length, 3, "chat tidak diizinkan harus diabaikan");

      const oldMessage = await post(
        updatePayload(106, "/absen", {
          date: Math.floor(Date.now() / 1000) - 13 * 3600,
        }),
      );
      assert.equal(oldMessage.status, 200);
      assert.match(sent[3].text, /Pesan ini sudah terlalu lama/);
      assert.equal(state.submissions.length, 1);
    },
  );
});

test("API membaca DRY_RUN dari environment dan tidak mengirim laporan", async () => {
  const previous = process.env.DRY_RUN;
  const sent = [];
  const state = { loginCalls: 0, submissions: [] };
  try {
    delete process.env.DRY_RUN;
    await withApiServer(
      {
        telegram: makeFakeTelegram(sent),
        webhookSecret: "",
        allowedChat: "111",
        clientFactory: () => makeFakeClient(state),
      },
      async (base) => {
        const health = await (await fetch(`${base}/health`)).json();
        assert.equal(health.dry_run, false);
      },
    );

    process.env.DRY_RUN = "true";
    const longText = (char) => char.repeat(MIN_CHARS);
    const absenText = [
      "/absen",
      `Uraian: ${longText("a")}`,
      `Pembelajaran: ${longText("b")}`,
      `Kendala: ${longText("c")}`,
    ].join("\n");
    await withApiServer(
      {
        telegram: makeFakeTelegram(sent),
        webhookSecret: "",
        allowedChat: "111",
        clientFactory: () => makeFakeClient(state),
      },
      async (base) => {
        const health = await (await fetch(`${base}/health`)).json();
        assert.equal(health.dry_run, true);
        const res = await fetch(`${base}/telegram/webhook`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(updatePayload(201, absenText)),
        });
        assert.equal(res.status, 200);
        assert.equal(state.submissions.length, 1);
        assert.equal(state.submissions[0].dryRun, true);
        assert.match(sent[0].text, /MODE UJI/);
        assert.match(sent[0].text, /laporan TIDAK dikirim/);
      },
    );
  } finally {
    if (previous === undefined) delete process.env.DRY_RUN;
    else process.env.DRY_RUN = previous;
  }
});

test("resolvePort memvalidasi PORT", () => {
  assert.equal(resolvePort(undefined), 3000);
  assert.equal(resolvePort(null), 3000);
  assert.equal(resolvePort(""), 3000);
  assert.equal(resolvePort("8080"), 8080);
  assert.equal(resolvePort(0), 0);
  assert.throws(() => resolvePort("abc"), /PORT tidak valid/);
  assert.throws(() => resolvePort(-1), /PORT tidak valid/);
  assert.throws(() => resolvePort(70000), /PORT tidak valid/);
});

test("API webhook tanpa secret tetap berjalan untuk pengembangan", async () => {
  const sent = [];
  const state = { loginCalls: 0, submissions: [] };
  await withApiServer(
    {
      telegram: makeFakeTelegram(sent),
      dryRun: false,
      webhookSecret: "",
      allowedChat: "",
      clientFactory: () => makeFakeClient(state),
    },
    async (base) => {
      const health = await (await fetch(`${base}/health`)).json();
      assert.equal(health.webhook_secret_configured, false);

      const res = await fetch(`${base}/telegram/webhook`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(updatePayload(1, "/id")),
      });
      assert.equal(res.status, 200);
      assert.match(sent[0].text, /Chat ID: <code>111<\/code>/);
    },
  );
});
