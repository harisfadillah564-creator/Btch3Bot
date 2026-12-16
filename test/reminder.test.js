import assert from "node:assert/strict";
import test from "node:test";

import { createConfig, runReminder } from "../monev_bot.js";

function wibDate(year, month, day, hour, minute = 0) {
  return new Date(Date.UTC(year, month - 1, day, hour - 7, minute, 0));
}

function makeLogger() {
  const logs = [];
  return {
    logs,
    log(message) {
      logs.push(String(message));
    },
    error(message) {
      logs.push(String(message));
    },
  };
}

function makeTelegram(sent) {
  return {
    async send(chatId, text, extra = {}) {
      sent.push({ chatId, text, extra });
      return { message_id: sent.length };
    },
  };
}

function makeClientFactory(state, options = {}) {
  const day = options.day || "2026-12-16";
  return (config) => {
    state.configs.push(config);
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
    };
  };
}

function makeState() {
  return { loginCalls: 0, homeCalls: 0, configs: [] };
}

const BASE_ENV = {
  MONEV_USERNAME: "user",
  MONEV_PASSWORD: "pass",
  TELEGRAM_BOT_TOKEN: "tg-token",
  TELEGRAM_CHAT_ID: "555",
};

test("runReminder mengirim pengingat memakai status Monev", async () => {
  const sent = [];
  const state = makeState();
  const logger = makeLogger();
  const config = { ...BASE_ENV };
  const result = await runReminder({
    slot: "17:00",
    config: createConfig(config),
    telegram: makeTelegram(sent),
    clientFactory: makeClientFactory(state),
    logger,
    nowDate: wibDate(2026, 12, 16, 17, 0),
  });
  assert.equal(result.status, "sent");
  assert.equal(result.slot, "17:00");
  assert.equal(state.loginCalls, 1);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].chatId, "555");
  assert.match(sent[0].text, /Pengingat Absensi MagangHub/);
  assert.match(sent[0].text, /17:00 WIB/);
  assert.match(sent[0].text, /Saatnya pulang/);
  assert.match(sent[0].text, /belum tercatat/);
  assert.match(sent[0].extra.reply_markup.inline_keyboard[0][0].url, /dashboard\/riwayat/);
  assert.match(logger.logs.join("\n"), /Pengingat 17:00 WIB terkirim/);
});

test("runReminder melewati weekend dan libur, force tetap mengirim", async () => {

  const weekendSent = [];
  const weekendState = makeState();
  const weekendLogger = makeLogger();
  const weekend = await runReminder({
    slot: "16:00",
    config: createConfig({ ...BASE_ENV, SKIP_WEEKEND: "true" }),
    telegram: makeTelegram(weekendSent),
    clientFactory: makeClientFactory(weekendState, { day: "2026-12-19" }),
    logger: weekendLogger,
    nowDate: wibDate(2026, 12, 19, 16, 0),
  });
  assert.equal(weekend.status, "skipped_weekend");
  assert.equal(weekendState.loginCalls, 0);
  assert.equal(weekendSent.length, 0);
  assert.match(weekendLogger.logs.join("\n"), /Weekend: pengingat dilewati/);

  const forcedSent = [];
  const forcedState = makeState();
  const forced = await runReminder({
    slot: "16:00",
    force: true,
    config: createConfig({ ...BASE_ENV, SKIP_WEEKEND: "true" }),
    telegram: makeTelegram(forcedSent),
    clientFactory: makeClientFactory(forcedState, {
      day: "2026-12-19",
      home: { has_attendance: true },
    }),
    logger: makeLogger(),
    nowDate: wibDate(2026, 12, 19, 16, 0),
  });
  assert.equal(forced.status, "sent");
  assert.equal(forcedState.loginCalls, 1);
  assert.equal(forcedSent.length, 1);

  const holidaySent = [];
  const holiday = await runReminder({
    slot: "19:00",
    config: createConfig({ ...BASE_ENV, SKIP_WEEKEND: "false" }),
    telegram: makeTelegram(holidaySent),
    clientFactory: makeClientFactory(makeState(), {
      day: "2026-12-16",
      home: { is_holiday: true },
    }),
    logger: makeLogger(),
    nowDate: wibDate(2026, 12, 16, 19, 0),
  });
  assert.equal(holiday.status, "skipped_holiday");
  assert.equal(holidaySent.length, 0);

  const offDaySent = [];
  const offDay = await runReminder({
    slot: "19:00",
    config: createConfig({ ...BASE_ENV, SKIP_WEEKEND: "false" }),
    telegram: makeTelegram(offDaySent),
    clientFactory: makeClientFactory(makeState(), {
      day: "2026-12-16",
      home: { is_scheduled_off_day: true },
    }),
    logger: makeLogger(),
    nowDate: wibDate(2026, 12, 16, 19, 0),
  });
  assert.equal(offDay.status, "skipped_holiday");
  assert.equal(offDaySent.length, 0);
});

test("runReminder menghormati SKIP_IF_DONE", async () => {
  const sent = [];
  const skipped = await runReminder({
    slot: "19:00",
    config: createConfig({ ...BASE_ENV, SKIP_WEEKEND: "false", SKIP_IF_DONE: "true" }),
    telegram: makeTelegram(sent),
    clientFactory: makeClientFactory(makeState(), {
      day: "2026-12-16",
      home: { has_attendance: true },
    }),
    logger: makeLogger(),
    nowDate: wibDate(2026, 12, 16, 19, 0),
  });
  assert.equal(skipped.status, "skipped_done");
  assert.equal(sent.length, 0);

  const sentList = [];
  const noSkip = await runReminder({
    slot: "19:00",
    config: createConfig({ ...BASE_ENV, SKIP_WEEKEND: "false", SKIP_IF_DONE: "false" }),
    telegram: makeTelegram(sentList),
    clientFactory: makeClientFactory(makeState(), {
      day: "2026-12-16",
      home: { has_daily_log: true },
    }),
    logger: makeLogger(),
    nowDate: wibDate(2026, 12, 16, 19, 0),
  });
  assert.equal(noSkip.status, "sent");
  assert.equal(sentList.length, 1);
});

test("runReminder fail-open saat Monev error atau kredensial kosong", async () => {
  const sentError = [];
  const loggerError = makeLogger();
  const failed = await runReminder({
    slot: "17:00",
    config: createConfig({ ...BASE_ENV, SKIP_WEEKEND: "false" }),
    telegram: makeTelegram(sentError),
    clientFactory: makeClientFactory(makeState(), {
      loginError: "SSO sedang down",
    }),
    logger: loggerError,
    nowDate: wibDate(2026, 12, 16, 17, 0),
  });
  assert.equal(failed.status, "sent");
  assert.equal(sentError.length, 1);
  assert.match(sentError[0].text, /belum bisa dicek otomatis/);
  assert.match(loggerError.logs.join("\n"), /gagal cek status Monev: SSO sedang down/);

  const sentGeneric = [];
  const loggerGeneric = makeLogger();
  let factoryCalled = false;
  const generic = await runReminder({
    slot: "17:00",
    config: createConfig({
      TELEGRAM_BOT_TOKEN: "tg-token",
      TELEGRAM_CHAT_ID: "555",
      SKIP_WEEKEND: "false",
    }),
    telegram: makeTelegram(sentGeneric),
    clientFactory: () => {
      factoryCalled = true;
      throw new Error("tidak boleh dipanggil");
    },
    logger: loggerGeneric,
    nowDate: wibDate(2026, 12, 16, 17, 0),
  });
  assert.equal(generic.status, "sent");
  assert.equal(factoryCalled, false);
  assert.equal(sentGeneric.length, 1);
  assert.match(sentGeneric[0].text, /belum bisa dicek otomatis/);
  assert.match(loggerGeneric.logs.join("\n"), /kredensial Monev kosong/);
});

test("runReminder memvalidasi slot dan Telegram env", async () => {
  const sent = [];
  const fallback = await runReminder({
    slot: "99:99",
    config: createConfig({
      TELEGRAM_BOT_TOKEN: "tg-token",
      TELEGRAM_CHAT_ID: "555",
      SKIP_WEEKEND: "false",
    }),
    telegram: makeTelegram(sent),
    logger: makeLogger(),
    nowDate: wibDate(2026, 12, 16, 17, 0),
  });
  assert.equal(fallback.status, "sent");
  assert.equal(fallback.slot, "17:00");
  assert.match(sent[0].text, /17:00 WIB/);

  await assert.rejects(
    () =>
      runReminder({
        slot: "17:00",
        config: createConfig({
          SKIP_WEEKEND: "false",
          TELEGRAM_CHAT_ID: "555",
        }),
        telegram: makeTelegram([]),
        logger: makeLogger(),
        nowDate: wibDate(2026, 12, 16, 17, 0),
      }),
    /TELEGRAM_BOT_TOKEN belum diisi/,
  );
  await assert.rejects(
    () =>
      runReminder({
        slot: "17:00",
        config: createConfig({
          SKIP_WEEKEND: "false",
          TELEGRAM_BOT_TOKEN: "tg-token",
        }),
        telegram: makeTelegram([]),
        logger: makeLogger(),
        nowDate: wibDate(2026, 12, 16, 17, 0),
      }),
    /TELEGRAM_CHAT_ID belum diisi/,
  );
});
