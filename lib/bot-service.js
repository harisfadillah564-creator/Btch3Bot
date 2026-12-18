/**
 * Logika pemrosesan update Telegram yang dipakai bersama oleh:
 * - webhook Cloudflare Worker, dan
 * - CLI `poll` (fallback manual / debugging).
 */

import {
  createConfig,
  localDateFromTimestamp,
  now,
  todayDate,
} from "./config.js";
import {
  absenAlreadyText,
  absenOkText,
  dryRunText,
  esc,
  formText,
  helpText,
  holidayText,
  monevButton,
  parseAbsen,
  statusText,
  validateFields,
  validationText,
} from "./format.js";
import { newClient } from "./monev.js";

export function createBotRuntime({
  telegram,
  config = createConfig(),
  dryRun = config.dryRun,
  allowedChat = config.telegramChatId,
  allowedUser = config.telegramAllowedUserId,
  clientFactory = (cfg) => newClient({ config: cfg }),
} = {}) {
  if (!telegram) {
    throw new Error("createBotRuntime membutuhkan telegram client");
  }
  let client = null;
  let clientPromise = null;

  async function getClient() {
    if (client) return client;
    if (!clientPromise) {
      clientPromise = (async () => {
        const candidate = clientFactory(config);
        if (!candidate || typeof candidate.login !== "function") {
          throw new Error("client Monev tidak valid");
        }
        await candidate.login();
        client = candidate;
        return candidate;
      })().finally(() => {
        clientPromise = null;
      });
    }
    return clientPromise;
  }

  return {
    telegram,
    config,
    dryRun: Boolean(dryRun),
    allowedChat: String(allowedChat || "").trim(),
    allowedUser: String(allowedUser || "").trim(),
    getClient,
  };
}

/**
 * Proses satu update Telegram. Error per-perintah ditangkap dan dibalas ke
 * chat; error di luar itu dilempar ke pemanggil (untuk logging).
 */
export async function handleTelegramUpdate(update, runtime) {
  const { telegram: tg, config, dryRun, allowedChat, allowedUser, getClient } =
    runtime;
  const message = (update && update.message) || {};
  const chat = message.chat || {};
  const chatId = chat.id;
  const text = String(message.text || "").trim();
  if (chatId === null || chatId === undefined || !text) {
    return { handled: false, reason: "ignored" };
  }

  const command = text.split(/\s+/)[0].split("@")[0].toLowerCase();

  if (allowedChat && String(chatId) !== allowedChat) {
    return { handled: false, reason: "chat_not_allowed" };
  }
  if (allowedUser && String((message.from || {}).id) !== allowedUser) {
    return { handled: false, reason: "user_not_allowed" };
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
    return { handled: false, reason: "not_configured" };
  }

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
      await tg.send(chatId, statusText(home, config));
    } else if (command === "/form") {
      await tg.send(chatId, formText(config), {
        reply_markup: monevButton(config),
      });
    } else if (command === "/absen") {
      // Jangan kirim laporan untuk hari yang salah kalau pesan
      // baru diproses setelah tengah malam.
      const sentAt = message.date;
      if (sentAt) {
        const parsedTs = Number(sentAt);
        const sentTs = Number.isFinite(parsedTs) ? Math.trunc(parsedTs) : 0;
        if (!sentTs) {
          await tg.send(chatId, helpText());
          return { handled: true, command, chatId };
        }
        const maxAge = config.maxMessageAgeHours;
        if (now().getTime() / 1000 - sentTs > maxAge * 3600) {
          await tg.send(
            chatId,
            "⌛ <b>Pesan ini sudah terlalu lama.</b>\n" +
              "Bot tidak mengirimnya agar tidak salah tanggal. " +
              "Kirim ulang <code>/absen</code>; bot memproses pesan " +
              "secara realtime.",
          );
          return { handled: true, command, chatId };
        }
        const sentDay = localDateFromTimestamp(sentTs, config.timeZone);
        if (sentDay !== todayDate(now(), config.timeZone)) {
          await tg.send(
            chatId,
            "⌛ <b>Pesan ini bukan untuk hari ini.</b>\n" +
              "Batas pengisian adalah 23:59 WIB. " +
              "Silakan isi laporan hari ini sebelum batas waktu.",
          );
          return { handled: true, command, chatId };
        }
      }

      const { values, state } = parseAbsen(text);
      if (state === "empty") {
        await tg.send(chatId, helpText());
        return { handled: true, command, chatId };
      }
      const errors = validateFields(values);
      if (errors.length) {
        await tg.send(chatId, validationText(errors));
        return { handled: true, command, chatId };
      }

      const result = await (await getClient()).submitToday(
        values.activity,
        values.lesson,
        values.obstacle,
        dryRun,
      );
      if (result.reason === "submitted") {
        await tg.send(chatId, absenOkText(result, config));
      } else if (result.reason === "dry_run") {
        await tg.send(chatId, dryRunText(result, config));
      } else if (result.reason === "already") {
        await tg.send(chatId, absenAlreadyText(result.home, config));
      } else {
        await tg.send(chatId, holidayText(result.home, config));
      }
    } else {
      await tg.send(chatId, helpText());
    }
    return { handled: true, command, chatId };
  } catch (exc) {
    const safeMessage = exc instanceof Error ? exc.message : String(exc);
    console.error(`ERROR memproses ${command}: ${safeMessage}`);
    console.error(exc);
    try {
      await tg.send(
        chatId,
        `❌ <b>Gagal</b>\n${esc(safeMessage)}\n\n` +
          `Coba lagi atau isi manual di <a href="${config.appBase}">Monev</a>.`,
      );
    } catch (sendExc) {
      const sendMessage =
        sendExc instanceof Error ? sendExc.message : String(sendExc);
      console.log(`WARN: gagal kirim pesan error: ${sendMessage}`);
    }
    return { handled: true, command, chatId, ok: false };
  }
}
