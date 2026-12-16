#!/usr/bin/env node
/**
 * API realtime untuk chat bot Telegram.
 *
 * Jalankan:
 *   node api.js
 *
 * Environment:
 *   TELEGRAM_BOT_TOKEN          wajib
 *   TELEGRAM_CHAT_ID            chat yang diizinkan
 *   TELEGRAM_ALLOWED_USER_ID    opsional, pengaman tambahan
 *   TELEGRAM_WEBHOOK_SECRET     secret header webhook (sangat disarankan)
 *   MONEV_USERNAME / MONEV_PASSWORD
 *   PORT (default 3000), HOST (default 0.0.0.0)
 */

import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

import { startApiServer } from "./lib/api-server.js";
import { envBool, needEnv } from "./lib/config.js";
import { MonevError } from "./lib/errors.js";

export * from "./lib/api-server.js";
export * from "./lib/bot-service.js";
export * from "./lib/errors.js";
export * from "./lib/config.js";

async function run() {
  needEnv("TELEGRAM_BOT_TOKEN");
  const secret = (process.env.TELEGRAM_WEBHOOK_SECRET || "").trim();
  if (secret && !/^[A-Za-z0-9_-]{1,256}$/.test(secret)) {
    throw new MonevError(
      "TELEGRAM_WEBHOOK_SECRET harus 1-256 karakter A-Za-z0-9_-.",
    );
  }
  if (!secret) {
    console.warn(
      "WARN: TELEGRAM_WEBHOOK_SECRET belum diisi; endpoint webhook terbuka tanpa verifikasi secret.",
    );
  }
  if (!(process.env.TELEGRAM_CHAT_ID || "").trim()) {
    console.warn(
      "WARN: TELEGRAM_CHAT_ID belum diisi; bot hanya melayani /start dan /id.",
    );
  }
  if (
    !(process.env.MONEV_USERNAME || "").trim() ||
    !process.env.MONEV_PASSWORD
  ) {
    console.warn(
      "WARN: MONEV_USERNAME / MONEV_PASSWORD belum diisi; /status dan /absen akan gagal.",
    );
  }
  if (envBool("DRY_RUN", "false")) {
    console.log(
      "MODE UJI (DRY_RUN=true): /absen hanya divalidasi, tidak dikirim ke Monev.",
    );
  }

  const { server, host, port } = await startApiServer();
  console.log(`API bot realtime berjalan di http://${host}:${port}`);
  console.log("Webhook endpoint: POST /telegram/webhook");
  console.log("Health check: GET /health");

  let shuttingDown = false;
  const shutdown = (signal) => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`Menerima ${signal}, menutup API...`);
    server.close(() => process.exit(0));
    if (typeof server.closeIdleConnections === "function") {
      server.closeIdleConnections();
    }
    setTimeout(() => {
      if (typeof server.closeAllConnections === "function") {
        server.closeAllConnections();
      }
      process.exit(0);
    }, 10000).unref();
  };
  process.on("SIGTERM", () => shutdown("SIGTERM"));
  process.on("SIGINT", () => shutdown("SIGINT"));
}

const isMain =
  Boolean(process.argv[1]) &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isMain) {
  run().catch((err) => {
    const detail = err instanceof Error ? err.message : String(err);
    console.error(`ERROR: ${detail}`);
    process.exitCode = 1;
  });
}
