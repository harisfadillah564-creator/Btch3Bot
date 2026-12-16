/**
 * Implementasi perintah CLI bot (reminder, poll, status, test, dll).
 */

import process from "node:process";

import { createBotRuntime, handleTelegramUpdate } from "./bot-service.js";
import {
  DEFAULT_SLOT,
  VALID_SLOTS,
  isWeekend,
  needEnv,
  skipIfDone,
  skipWeekend,
  slotFromClock,
  todayDate,
} from "./config.js";
import { HttpError, MonevError, TelegramError } from "./errors.js";
import { monevButton, reminderText, statusText } from "./format.js";
import { newClient } from "./monev.js";
import { Telegram } from "./telegram.js";

export async function cmdReminder(args) {
  let slot = args.slot || slotFromClock();
  if (!VALID_SLOTS.includes(slot)) slot = DEFAULT_SLOT;

  if (!args.force && skipWeekend() && isWeekend(todayDate())) {
    console.log("Weekend: pengingat dilewati (SKIP_WEEKEND=true).");
    return 0;
  }

  let home = null;
  if (
    (process.env.MONEV_USERNAME || "").trim() &&
    process.env.MONEV_PASSWORD
  ) {
    try {
      const client = newClient();
      await client.login();
      home = await client.home();
    } catch (exc) {
      // fail-open: pengingat tetap dikirim
      const message = exc instanceof Error ? exc.message : String(exc);
      console.log(`WARN: gagal cek status Monev: ${message}`);
    }
  } else {
    console.log("WARN: kredensial Monev kosong; kirim pengingat generik.");
  }

  const homeHasData = home && Object.keys(home).length > 0;
  if (homeHasData && !args.force) {
    if (home.is_holiday || home.is_scheduled_off_day) {
      console.log("Hari libur/off-day: pengingat dilewati.");
      return 0;
    }
    if (
      skipIfDone() &&
      (home.has_attendance || home.has_daily_log)
    ) {
      console.log("Sudah absen: pengingat dilewati.");
      return 0;
    }
  }

  const token = needEnv("TELEGRAM_BOT_TOKEN");
  const chatId = needEnv("TELEGRAM_CHAT_ID");
  await new Telegram(token).send(chatId, reminderText(slot, home), {
    reply_markup: monevButton(),
  });
  console.log(`Pengingat ${slot} WIB terkirim.`);
  return 0;
}

export async function cmdPoll(args) {
  const dryRun = Boolean(args.dryRun);
  if (dryRun) {
    console.log(
      "MODE UJI: /absen hanya divalidasi, tidak dikirim ke Monev.",
    );
  }
  const tg = new Telegram(needEnv("TELEGRAM_BOT_TOKEN"));
  const updates = await tg.updates();
  if (!updates.length) {
    console.log("Tidak ada pesan baru.");
    return 0;
  }

  const runtime = createBotRuntime({
    telegram: tg,
    dryRun,
    allowedChat: (process.env.TELEGRAM_CHAT_ID || "").trim(),
    allowedUser: (process.env.TELEGRAM_ALLOWED_USER_ID || "").trim(),
  });
  let lastId = 0;

  for (const update of updates) {
    lastId = Math.max(lastId, Number.parseInt(update.update_id || 0, 10) || 0);
    await handleTelegramUpdate(update, runtime);
  }

  if (lastId) {
    try {
      await tg.confirm(lastId + 1);
    } catch (exc) {
      const message = exc instanceof Error ? exc.message : String(exc);
      console.log(`WARN: gagal konfirmasi update Telegram: ${message}`);
    }
  }

  return 0;
}

export async function cmdStatus() {
  const client = newClient();
  await client.login();
  console.log(statusText(await client.home()));
  return 0;
}

export function safeHome(home) {
  const safe = {};
  for (const key of [
    "date",
    "has_attendance",
    "has_daily_log",
    "is_holiday",
    "is_scheduled_off_day",
  ]) {
    if (Object.hasOwn(home, key)) safe[key] = home[key];
  }
  const attendance = home.attendance;
  if (
    attendance &&
    typeof attendance === "object" &&
    !Array.isArray(attendance)
  ) {
    safe.attendance = {};
    for (const key of [
      "id",
      "status",
      "approval_status",
      "daily_log_state",
    ]) {
      if (Object.hasOwn(attendance, key)) {
        safe.attendance[key] = attendance[key];
      }
    }
  }
  const log = home.log;
  if (log && typeof log === "object" && !Array.isArray(log)) {
    safe.log = {};
    for (const key of ["id", "state"]) {
      if (Object.hasOwn(log, key)) safe.log[key] = log[key];
    }
  }
  return safe;
}

export async function cmdTestLogin(args) {
  const client = newClient({ debug: Boolean(args.debug) });
  await client.login();
  const home = await client.home();
  let me = {};
  try {
    me = await client.me();
  } catch (exc) {
    const message = exc instanceof Error ? exc.message : String(exc);
    console.log(`WARN: /users/me gagal diakses: ${message}`);
  }
  const safeUser = {};
  for (const key of [
    "id",
    "user_type",
    "internship_start_date",
    "internship_end_date",
  ]) {
    if (Object.hasOwn(me, key)) safeUser[key] = me[key];
  }
  console.log("✅ Login Monev berhasil.");
  console.log(
    JSON.stringify(
      { user: safeUser, home: safeHome(home) },
      null,
      2,
    ),
  );
  return 0;
}

export async function cmdSendTest() {
  const tg = new Telegram(needEnv("TELEGRAM_BOT_TOKEN"));
  await tg.send(
    needEnv("TELEGRAM_CHAT_ID"),
    "✅ <b>Tes bot berhasil.</b>\n\n" +
      "Bot siap menerima <code>/absen</code> dan <code>/status</code>.",
    { reply_markup: monevButton() },
  );
  console.log("Pesan tes terkirim.");
  return 0;
}

export async function cmdGetChatId() {
  const tg = new Telegram(needEnv("TELEGRAM_BOT_TOKEN"));
  const updates = await tg.updates();
  if (!updates.length) {
    console.log(
      "Belum ada pesan. Kirim /start ke bot, lalu jalankan lagi.",
    );
    return 0;
  }
  const seen = new Set();
  for (const update of updates) {
    const message = update.message || {};
    const chat = message.chat || {};
    const chatId = chat.id;
    if (chatId === null || chatId === undefined) continue;
    const key = JSON.stringify([
      chatId,
      chat.type ?? null,
      chat.title || chat.username || null,
    ]);
    if (seen.has(key)) continue;
    seen.add(key);
    const name =
      chat.title || chat.first_name || chat.username || "";
    console.log(
      `chat_id=${chatId} type=${chat.type} name=${name}`,
    );
  }
  return 0;
}

export async function cmdSetWebhook(args) {
  const url = String(args.url || process.env.WEBHOOK_URL || "").trim();
  if (!url) {
    throw new MonevError(
      "URL webhook belum diisi. Gunakan --url https://domain/telegram/webhook atau env WEBHOOK_URL.",
    );
  }
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    throw new MonevError("URL webhook tidak valid.");
  }
  if (parsed.protocol !== "https:") {
    throw new MonevError(
      "URL webhook Telegram harus menggunakan HTTPS.",
    );
  }
  const secretToken = (process.env.TELEGRAM_WEBHOOK_SECRET || "").trim();
  if (
    secretToken &&
    !/^[A-Za-z0-9_-]{1,256}$/.test(secretToken)
  ) {
    throw new MonevError(
      "TELEGRAM_WEBHOOK_SECRET harus 1-256 karakter A-Za-z0-9_-.",
    );
  }
  const tg = new Telegram(needEnv("TELEGRAM_BOT_TOKEN"));
  await tg.setWebhook(url, { secretToken: secretToken || undefined });
  console.log(`✅ Webhook Telegram terdaftar: ${url}`);
  const info = await tg.webhookInfo();
  if (info && typeof info === "object") {
    console.log(`URL aktif: ${info.url || "-"}`);
    if (info.pending_update_count !== undefined) {
      console.log(`Pending update: ${info.pending_update_count}`);
    }
    if (info.last_error_message) {
      console.log(`Error terakhir: ${info.last_error_message}`);
    }
  }
  return 0;
}

export async function cmdDeleteWebhook() {
  const tg = new Telegram(needEnv("TELEGRAM_BOT_TOKEN"));
  await tg.deleteWebhook();
  console.log("Webhook Telegram dihapus.");
  return 0;
}

export async function cmdWebhookInfo() {
  const tg = new Telegram(needEnv("TELEGRAM_BOT_TOKEN"));
  const info = await tg.webhookInfo();
  console.log(JSON.stringify(info, null, 2));
  return 0;
}

// ---------------------------------------------------------------------- CLI
const USAGE =
  "usage: monev_bot.js [-h] {reminder,poll,status,test-login,send-test,get-chat-id,set-webhook,delete-webhook,webhook-info} ...\n" +
  "\n" +
  "Bot absensi MagangHub Monev + pengingat Telegram.\n" +
  "\n" +
  "perintah:\n" +
  "  reminder       Kirim pengingat ke Telegram.\n" +
  "  poll           Proses pesan Telegram yang masuk (fallback manual).\n" +
  "  status         Cetak status absensi hari ini.\n" +
  "  test-login     Tes login dan akses API Monev.\n" +
  "  send-test      Kirim pesan tes ke Telegram.\n" +
  "  get-chat-id    Lihat Chat ID dari pesan terbaru.\n" +
  "  set-webhook    Daftarkan webhook Telegram ke API realtime.\n" +
  "  delete-webhook Hapus webhook Telegram.\n" +
  "  webhook-info   Lihat info webhook Telegram.\n";

class CliError extends Error {}

function parseFlags(rest, spec) {
  const args = { ...spec.defaults };
  for (let index = 0; index < rest.length; index += 1) {
    const token = rest[index];
    if (token === "-h" || token === "--help") {
      return { help: true };
    }
    if (spec.booleans.includes(token)) {
      args[spec.booleanKeys[token]] = true;
      continue;
    }
    const matched = spec.options.find(
      (option) => token === option.flag || token.startsWith(`${option.flag}=`),
    );
    if (!matched) {
      throw new CliError(`argumen tidak dikenal: ${token}`);
    }
    if (token.startsWith(`${matched.flag}=`)) {
      args[matched.key] = token.slice(matched.flag.length + 1);
    } else {
      if (index + 1 >= rest.length) {
        throw new CliError(`argumen ${matched.flag} membutuhkan nilai`);
      }
      args[matched.key] = rest[index + 1];
      index += 1;
    }
  }
  return args;
}

export function parseArgs(argv) {
  if (!argv.length) throw new CliError("perintah wajib diisi");
  if (argv[0] === "-h" || argv[0] === "--help") return { help: true };
  const [command, ...rest] = argv;
  if (command === "reminder") {
    const args = parseFlags(rest, {
      defaults: { slot: null, force: false },
      booleans: ["--force"],
      booleanKeys: { "--force": "force" },
      options: [{ flag: "--slot", key: "slot" }],
    });
    if (args.help) return args;
    return { ...args, command, func: cmdReminder };
  }
  if (command === "poll") {
    const args = parseFlags(rest, {
      defaults: { dryRun: false },
      booleans: ["--dry-run"],
      booleanKeys: { "--dry-run": "dryRun" },
      options: [],
    });
    if (args.help) return args;
    return { ...args, command, func: cmdPoll };
  }
  if (command === "status") {
    const args = parseFlags(rest, {
      defaults: {},
      booleans: [],
      booleanKeys: {},
      options: [],
    });
    if (args.help) return args;
    return { ...args, command, func: cmdStatus };
  }
  if (command === "test-login") {
    const args = parseFlags(rest, {
      defaults: { debug: false },
      booleans: ["--debug"],
      booleanKeys: { "--debug": "debug" },
      options: [],
    });
    if (args.help) return args;
    return { ...args, command, func: cmdTestLogin };
  }
  if (command === "send-test") {
    const args = parseFlags(rest, {
      defaults: {},
      booleans: [],
      booleanKeys: {},
      options: [],
    });
    if (args.help) return args;
    return { ...args, command, func: cmdSendTest };
  }
  if (command === "get-chat-id") {
    const args = parseFlags(rest, {
      defaults: {},
      booleans: [],
      booleanKeys: {},
      options: [],
    });
    if (args.help) return args;
    return { ...args, command, func: cmdGetChatId };
  }
  if (command === "set-webhook") {
    const args = parseFlags(rest, {
      defaults: { url: null },
      booleans: [],
      booleanKeys: {},
      options: [{ flag: "--url", key: "url" }],
    });
    if (args.help) return args;
    return { ...args, command, func: cmdSetWebhook };
  }
  if (command === "delete-webhook") {
    const args = parseFlags(rest, {
      defaults: {},
      booleans: [],
      booleanKeys: {},
      options: [],
    });
    if (args.help) return args;
    return { ...args, command, func: cmdDeleteWebhook };
  }
  if (command === "webhook-info") {
    const args = parseFlags(rest, {
      defaults: {},
      booleans: [],
      booleanKeys: {},
      options: [],
    });
    if (args.help) return args;
    return { ...args, command, func: cmdWebhookInfo };
  }
  throw new CliError(`perintah tidak dikenal: ${command}`);
}

export async function main(argv = process.argv.slice(2)) {
  let args;
  try {
    args = parseArgs(argv);
  } catch (exc) {
    if (exc instanceof CliError) {
      console.error(USAGE);
      console.error(`monev_bot.js: error: ${exc.message}`);
      return 2;
    }
    throw exc;
  }
  if (args.help) {
    console.log(USAGE);
    return 0;
  }
  try {
    return Number((await args.func(args)) || 0);
  } catch (exc) {
    if (exc instanceof MonevError) {
      console.error(`ERROR: ${exc.message}`);
      return 1;
    }
    if (exc instanceof TelegramError) {
      console.error(`ERROR Telegram: ${exc.message}`);
      return 1;
    }
    if (exc instanceof HttpError) {
      console.error(`ERROR jaringan: ${exc.message}`);
      return 1;
    }
    throw exc;
  }
}
