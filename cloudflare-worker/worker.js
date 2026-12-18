/**
 * Cloudflare Worker — penangkap webhook Telegram realtime + cron reminder
 * absensi Monev.
 *
 * fetch():
 *   GET  /health
 *   POST /telegram/webhook
 *
 * scheduled():
 *   Cron di wrangler.toml aktif 5x sehari pada slot WIB (UTC+7):
 *     09:00 UTC = 16:00 WIB
 *     10:00 UTC = 17:00 WIB
 *     12:00 UTC = 19:00 WIB
 *     13:00 UTC = 20:00 WIB
 *     14:00 UTC = 21:00 WIB
 *
 * Worker langsung mengirim reminder ke Telegram pada tiap slot.
 * Semua secret/konfigurasi dibaca dari env binding Cloudflare:
 *   MONEV_USERNAME, MONEV_PASSWORD, TELEGRAM_BOT_TOKEN, TELEGRAM_CHAT_ID,
 *   TELEGRAM_WEBHOOK_SECRET, opsional TELEGRAM_ALLOWED_USER_ID,
 *   SKIP_WEEKEND, SKIP_IF_DONE, DRY_RUN, MAX_MESSAGE_AGE_HOURS.
 */

import { createBotRuntime, handleTelegramUpdate } from "../lib/bot-service.js";
import {
  REMINDER_CRONS_UTC,
  VALID_SLOTS,
  WEBHOOK_PATH,
  createConfig,
  formatClock,
  localParts,
} from "../lib/config.js";
import { newClient } from "../lib/monev.js";
import { newOpenCodeClient } from "../lib/opencode.js";
import { runReminder } from "../lib/reminder.js";
import { constantTimeEqual } from "../lib/security.js";
import { Telegram } from "../lib/telegram.js";
import { browserSsoLogin } from "./browser-sso.js";

const DEFAULT_MAX_BODY_BYTES = 1024 * 1024;
const DEFAULT_MAX_PROCESSED_UPDATES = 1000;

function errorMessage(exc) {
  return exc instanceof Error ? exc.message : String(exc);
}

function jsonResponse(payload, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      ...extraHeaders,
    },
  });
}

async function readBodyText(request, limit) {
  const declaredHeader = request.headers.get("content-length");
  if (declaredHeader !== null && declaredHeader !== "") {
    const declared = Number(declaredHeader);
    if (Number.isFinite(declared) && declared > limit) {
      return { tooLarge: true };
    }
  }
  if (!request.body) return { text: "" };

  const reader = request.body.getReader();
  const chunks = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      total += value.byteLength;
      if (total > limit) {
        try {
          await reader.cancel();
        } catch {
          // Abaikan error saat membatalkan stream.
        }
        return { tooLarge: true };
      }
      chunks.push(value);
    }
  } catch {
    return { error: "invalid request body" };
  }

  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return { text: new TextDecoder().decode(merged) };
}

export function createWorkerApp({
  telegramFactory = (config) => new Telegram(config.telegramBotToken),
  clientFactory = (config, env) =>
    newClient({
      config,
      ssoLogin:
        env && env.MYBROWSER
          ? (args) => browserSsoLogin(env.MYBROWSER, args)
          : null,
    }),
  aiClientFactory = (config) => newOpenCodeClient({ config }),
  logger = console,
  now = () => new Date(),
  maxBodyBytes = DEFAULT_MAX_BODY_BYTES,
  maxProcessedUpdates = DEFAULT_MAX_PROCESSED_UPDATES,
} = {}) {
  const bodyLimit =
    Number.isFinite(Number(maxBodyBytes)) && Number(maxBodyBytes) >= 0
      ? Math.trunc(Number(maxBodyBytes))
      : DEFAULT_MAX_BODY_BYTES;
  const processedLimit =
    Number.isFinite(Number(maxProcessedUpdates)) &&
    Number(maxProcessedUpdates) >= 1
      ? Math.trunc(Number(maxProcessedUpdates))
      : DEFAULT_MAX_PROCESSED_UPDATES;

  const processedUpdates = new Set();
  const processedOrder = [];
  let queue = Promise.resolve();
  let cachedRuntime = null;
  let cachedRuntimeKey = null;

  function enqueue(task) {
    const result = queue.then(task, task);
    queue = result.catch(() => {});
    return result;
  }

  function isDuplicateUpdate(updateId) {
    if (updateId === undefined || updateId === null) return false;
    const key = String(updateId);
    if (processedUpdates.has(key)) return true;
    processedUpdates.add(key);
    processedOrder.push(key);
    while (processedOrder.length > processedLimit) {
      const oldest = processedOrder.shift();
      processedUpdates.delete(oldest);
    }
    return false;
  }

  function runtimeKeyFor(config, env) {
    return JSON.stringify([
      config.apiBase,
      config.appBase,
      config.ssoBase,
      config.timeZone,
      config.userAgent,
      config.monevUsername,
      config.monevPassword,
      config.telegramBotToken,
      config.telegramChatId,
      config.telegramAllowedUserId,
      config.dryRun,
      config.maxMessageAgeHours,
      config.opencodeApiKey,
      config.opencodeModel,
      config.opencodeModelsUrl,
      config.opencodeInferenceBase,
      config.opencodeGoModelsUrl,
      config.opencodeGoInferenceBase,
      config.opencodeUserAgent,
      config.opencodeMaxOutputTokens,
      Boolean(env && env.STATE_KV),
    ]);
  }

  function getRuntime(config, env) {
    const key = runtimeKeyFor(config, env);
    if (cachedRuntime && cachedRuntimeKey === key) return cachedRuntime;
    const runtime = createBotRuntime({
      telegram: telegramFactory(config),
      config,
      clientFactory: (cfg) => clientFactory(cfg, env),
      aiClientFactory: (cfg) => aiClientFactory(cfg, env),
      stateKv: env && env.STATE_KV ? env.STATE_KV : null,
    });
    cachedRuntime = runtime;
    cachedRuntimeKey = key;
    return runtime;
  }

  async function fetchHandler(request, env, ctx) {
    try {
      const config = createConfig(env || {});
      let url;
      try {
        url = new URL(request.url);
      } catch {
        return jsonResponse({ ok: false, error: "invalid url" }, 400);
      }

      if (url.pathname === "/health") {
        if (request.method !== "GET") {
          return jsonResponse(
            { ok: false, error: "method not allowed" },
            405,
            { Allow: "GET" },
          );
        }
        const time = localParts(now(), config.timeZone);
        return jsonResponse({
          ok: true,
          service: "monev-absensi-bot",
          mode: "webhook+reminder",
          wib: formatClock(time),
          webhook_path: WEBHOOK_PATH,
          webhook_secret_configured: Boolean(config.webhookSecret),
          dry_run: config.dryRun,
          telegram_configured: Boolean(
            config.telegramBotToken && config.telegramChatId,
          ),
          monev_configured: Boolean(
            config.monevUsername && config.monevPassword,
          ),
          ai_configured: Boolean(config.opencodeApiKey),
          default_ai_model: config.opencodeModel,
          state_kv_configured: Boolean(env && env.STATE_KV),
          reminder_slots: VALID_SLOTS,
          reminder_crons_utc: REMINDER_CRONS_UTC,
        });
      }

      if (url.pathname === WEBHOOK_PATH) {
        if (request.method !== "POST") {
          return jsonResponse(
            { ok: false, error: "method not allowed" },
            405,
            { Allow: "POST" },
          );
        }

        if (config.webhookSecret) {
          const provided = request.headers.get(
            "x-telegram-bot-api-secret-token",
          );
          if (
            provided === null ||
            !constantTimeEqual(provided, config.webhookSecret)
          ) {
            return jsonResponse({ ok: false, error: "unauthorized" }, 401);
          }
        }

        const body = await readBodyText(request, bodyLimit);
        if (body.tooLarge) {
          return jsonResponse(
            { ok: false, error: "payload too large" },
            413,
          );
        }
        if (body.error) {
          return jsonResponse({ ok: false, error: body.error }, 400);
        }

        let update;
        try {
          update = JSON.parse(body.text);
        } catch {
          return jsonResponse({ ok: false, error: "invalid json" }, 400);
        }
        if (!update || typeof update !== "object" || Array.isArray(update)) {
          return jsonResponse({ ok: true, ignored: true });
        }

        if (isDuplicateUpdate(update.update_id)) {
          return jsonResponse({ ok: true, duplicate: true });
        }

        const task = enqueue(async () => {
          try {
            const runtime = getRuntime(config, env);
            await handleTelegramUpdate(update, runtime);
          } catch (err) {
            logger.error(
              `ERROR webhook update ${update.update_id ?? "-"}: ${errorMessage(err)}`,
            );
          }
        });

        if (ctx && typeof ctx.waitUntil === "function") {
          ctx.waitUntil(task);
          return jsonResponse({ ok: true });
        }
        await task;
        return jsonResponse({ ok: true });
      }

      return jsonResponse({ ok: false, error: "not found" }, 404);
    } catch (err) {
      logger.error(`ERROR Worker fetch: ${errorMessage(err)}`);
      return jsonResponse({ ok: false, error: "internal error" }, 500);
    }
  }

  async function scheduledHandler(controller, env) {
    const config = createConfig(env || {});
    const rawTime = controller && controller.scheduledTime;
    const scheduledDate =
      rawTime === undefined || rawTime === null
        ? now()
        : new Date(Number(rawTime));
    if (Number.isNaN(scheduledDate.getTime())) {
      logger.error("ERROR scheduled: scheduledTime tidak valid");
      throw new Error("scheduledTime tidak valid");
    }

    const parts = localParts(scheduledDate, config.timeZone);
    const slot = formatClock(parts);
    if (!VALID_SLOTS.includes(slot)) return;

    try {
      return await runReminder({
        slot,
        force: false,
        config,
        clientFactory: (cfg) => clientFactory(cfg, env),
        telegramFactory: (cfg, token) => telegramFactory(cfg, token),
        logger,
        nowDate: scheduledDate,
      });
    } catch (err) {
      logger.error(`ERROR reminder ${slot} WIB: ${errorMessage(err)}`);
      throw err;
    }
  }

  return {
    fetch: fetchHandler,
    scheduled: scheduledHandler,
  };
}

const defaultApp = createWorkerApp();

export default defaultApp;
