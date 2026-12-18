#!/usr/bin/env node
/**
 * CLI bot absensi MagangHub Monev + pengingat Telegram.
 *
 * Perintah:
 *   node monev_bot.js reminder --slot 17:00
 *   node monev_bot.js poll
 *   node monev_bot.js status
 *   node monev_bot.js test-login
 *   node monev_bot.js send-test
 *   node monev_bot.js get-chat-id
 *   node monev_bot.js set-webhook --url https://.../telegram/webhook
 *
 * Semua kredensial dibaca dari environment variable / file .env lokal.
 * Tidak ada kredensial yang ditulis ke file atau log.
 */

import "./lib/load-env.js";

import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

import { main } from "./lib/commands.js";

export * from "./lib/bot-service.js";
export * from "./lib/config.js";
export * from "./lib/errors.js";
export * from "./lib/format.js";
export * from "./lib/http.js";
export * from "./lib/logbook.js";
export * from "./lib/monev.js";
export * from "./lib/opencode.js";
export * from "./lib/reminder.js";
export * from "./lib/security.js";
export * from "./lib/state-store.js";
export * from "./lib/telegram.js";
export * from "./lib/commands.js";

const isMain =
  Boolean(process.argv[1]) &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isMain) {
  main()
    .then((code) => {
      process.exitCode = code;
    })
    .catch((err) => {
      console.error(err);
      process.exitCode = 1;
    });
}
