/**
 * Implementasi perintah CLI bot (reminder, poll, status, test, dll).
 */

import process from "node:process";

import {
  APP_BASE,
  DEFAULT_SLOT,
  VALID_SLOTS,
  intEnv,
  isWeekend,
  localDateFromTimestamp,
  needEnv,
  now,
  skipIfDone,
  skipWeekend,
  slotFromClock,
  todayDate,
} from "./config.js";
import { HttpError, MonevError, TelegramError } from "./errors.js";
import {
  absenAlreadyText,
  absenOkText,
  dryRunText,
  esc,
  helpText,
  holidayText,
  monevButton,
  parseAbsen,
  reminderText,
  statusText,
  validateFields,
  validationText,
} from "./format.js";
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

  const allowedChat = (process.env.TELEGRAM_CHAT_ID || "").trim();
  const allowedUser = (process.env.TELEGRAM_ALLOWED_USER_ID || "").trim();
  let client = null;
  let lastId = 0;

  async function getClient() {
    if (client === null) {
      client = newClient();
      await client.login();
    }
    return client;
  }

  for (const update of updates) {
    lastId = Math.max(lastId, Number.parseInt(update.update_id || 0, 10) || 0);
    const message = update.message || {};
    const chat = message.chat || {};
    const chatId = chat.id;
    const text = String(message.text || "").trim();
    if (chatId === null || chatId === undefined || !text) continue;

    const command = text.split(/\s+/)[0].split("@")[0].toLowerCase();

    if (allowedChat && String(chatId) !== allowedChat) continue;
    if (
      allowedUser &&
      String((message.from || {}).id) !== allowedUser
    ) {
      continue;
    }

    if (!allowedChat && command !== "/start" && command !== "/id") {
      try {
        await tg.send(
          chatId,
          "🔒 Bot belum dikonfigurasi. Kirim /start untuk melihat Chat ID.",
        );
      } catch (exc) {
        const messageText = exc instanceof Error ? exc.message : String(exc);
        console.log(`WARN: gagal kirim pesan onboarding: ${messageText}`);
      }
      continue;
    }

    let safeMessage = "";
    try {
      if (command === "/start" || command === "/help") {
        await tg.send(chatId, helpText(allowedChat ? null : chatId));
      } else if (command === "/id") {
        const userId = (message.from || {}).id;
        await tg.send(
          chatId,
          `Chat ID: <code>${esc(chatId)}</code>\n` +
            `User ID: <code>${esc(userId)}</code>`,
        );
      } else if (command === "/status") {
        const home = await (await getClient()).home();
        await tg.send(chatId, statusText(home));
      } else if (command === "/absen") {
        // Jangan kirim laporan untuk hari yang salah kalau pesan
        // baru diproses setelah tengah malam.
        const sentAt = message.date;
        if (sentAt) {
          const parsedTs = Number(sentAt);
          const sentTs = Number.isFinite(parsedTs) ? Math.trunc(parsedTs) : 0;
          if (!sentTs) {
            await tg.send(chatId, helpText());
            continue;
          }
          const maxAge = intEnv("MAX_MESSAGE_AGE_HOURS", 12);
          if (now().getTime() / 1000 - sentTs > maxAge * 3600) {
            await tg.send(
              chatId,
              "⌛ <b>Pesan ini sudah terlalu lama.</b>\n" +
                "Bot tidak mengirimnya agar tidak salah tanggal. " +
                "Kirim ulang <code>/absen</code>; bot memeriksa " +
                "pesan setiap 2 menit sepanjang hari.",
            );
            continue;
          }
          const sentDay = localDateFromTimestamp(sentTs);
          if (sentDay !== todayDate()) {
            await tg.send(
              chatId,
              "⌛ <b>Pesan ini bukan untuk hari ini.</b>\n" +
                "Batas pengisian adalah 23:59 WIB. " +
                "Silakan isi laporan hari ini sebelum batas waktu.",
            );
            continue;
          }
        }

        const { values, state } = parseAbsen(text);
        if (state === "empty") {
          await tg.send(chatId, helpText());
          continue;
        }
        const errors = validateFields(values);
        if (errors.length) {
          await tg.send(chatId, validationText(errors));
          continue;
        }

        const result = await (await getClient()).submitToday(
          values.activity,
          values.lesson,
          values.obstacle,
          dryRun,
        );
        if (result.reason === "submitted") {
          await tg.send(chatId, absenOkText(result));
        } else if (result.reason === "dry_run") {
          await tg.send(chatId, dryRunText(result));
        } else if (result.reason === "already") {
          await tg.send(chatId, absenAlreadyText(result.home));
        } else {
          await tg.send(chatId, holidayText(result.home));
        }
      } else {
        await tg.send(chatId, helpText());
      }
    } catch (exc) {
      safeMessage = exc instanceof Error ? exc.message : String(exc);
      console.error(`ERROR memproses ${command}: ${safeMessage}`);
      console.error(exc);
      try {
        await tg.send(
          chatId,
          `❌ <b>Gagal</b>\n${esc(safeMessage)}\n\n` +
            `Coba lagi atau isi manual di <a href="${APP_BASE}">Monev</a>.`,
        );
      } catch (sendExc) {
        const sendMessage =
          sendExc instanceof Error ? sendExc.message : String(sendExc);
        console.log(`WARN: gagal kirim pesan error: ${sendMessage}`);
      }
    }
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

// ---------------------------------------------------------------------- CLI
const USAGE =
  "usage: monev_bot.js [-h] {reminder,poll,status,test-login,send-test,get-chat-id} ...\n" +
  "\n" +
  "Bot absensi MagangHub Monev + pengingat Telegram.\n" +
  "\n" +
  "perintah:\n" +
  "  reminder     Kirim pengingat ke Telegram.\n" +
  "  poll         Proses pesan Telegram yang masuk.\n" +
  "  status       Cetak status absensi hari ini.\n" +
  "  test-login   Tes login dan akses API Monev.\n" +
  "  send-test    Kirim pesan tes ke Telegram.\n" +
  "  get-chat-id  Lihat Chat ID dari pesan terbaru.\n";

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
