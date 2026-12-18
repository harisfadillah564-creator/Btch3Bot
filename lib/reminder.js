/**
 * Logika pengingat absensi yang dipakai bersama oleh:
 * - cron Cloudflare Worker (scheduled), dan
 * - CLI `reminder` (tes manual / fallback).
 */

import {
  DEFAULT_SLOT,
  VALID_SLOTS,
  createConfig,
  isWeekend,
  requireConfigValue,
  slotFromClock,
  todayDate,
} from "./config.js";
import { reminderText, statusKeyboard } from "./format.js";
import { newClient } from "./monev.js";
import { Telegram } from "./telegram.js";

function errorMessage(exc) {
  return exc instanceof Error ? exc.message : String(exc);
}

export async function runReminder({
  slot = null,
  force = false,
  config = createConfig(),
  telegram = null,
  telegramFactory = (_cfg, token) => new Telegram(token),
  clientFactory = (cfg) => newClient({ config: cfg }),
  logger = console,
  nowDate = new Date(),
} = {}) {
  let chosenSlot = String(
    slot || slotFromClock(config.timeZone, nowDate),
  ).trim();
  if (!VALID_SLOTS.includes(chosenSlot)) chosenSlot = DEFAULT_SLOT;

  if (
    !force &&
    config.skipWeekend &&
    isWeekend(todayDate(nowDate, config.timeZone))
  ) {
    logger.log("Weekend: pengingat dilewati (SKIP_WEEKEND=true).");
    return { status: "skipped_weekend", slot: chosenSlot };
  }

  let home = null;
  if (config.monevUsername && config.monevPassword) {
    try {
      const client = clientFactory(config);
      await client.login();
      home = await client.home();
    } catch (exc) {
      // fail-open: pengingat tetap dikirim
      logger.log(`WARN: gagal cek status Monev: ${errorMessage(exc)}`);
    }
  } else {
    logger.log("WARN: kredensial Monev kosong; kirim pengingat generik.");
  }

  const homeHasData =
    home &&
    typeof home === "object" &&
    !Array.isArray(home) &&
    Object.keys(home).length > 0;
  if (homeHasData && !force) {
    if (home.is_holiday || home.is_scheduled_off_day) {
      logger.log("Hari libur/off-day: pengingat dilewati.");
      return { status: "skipped_holiday", slot: chosenSlot, home };
    }
    if (config.skipIfDone && (home.has_attendance || home.has_daily_log)) {
      logger.log("Sudah absen: pengingat dilewati.");
      return { status: "skipped_done", slot: chosenSlot, home };
    }
  }

  const token = requireConfigValue(
    config.telegramBotToken,
    "TELEGRAM_BOT_TOKEN",
  );
  const chatId = requireConfigValue(config.telegramChatId, "TELEGRAM_CHAT_ID");
  const tg = telegram || telegramFactory(config, token);
  await tg.send(chatId, reminderText(chosenSlot, home, config), {
    reply_markup: statusKeyboard(config),
  });
  logger.log(`Pengingat ${chosenSlot} WIB terkirim.`);
  return { status: "sent", slot: chosenSlot, home };
}
