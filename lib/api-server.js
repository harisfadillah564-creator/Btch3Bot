/**
 * HTTP API realtime untuk chat bot Telegram (webhook).
 *
 * Berjalan sebagai proses Node.js biasa (tanpa Cloudflare Worker).
 * Endpoint:
 *   GET  /health
 *   POST /telegram/webhook
 */

import { timingSafeEqual } from "node:crypto";
import http from "node:http";
import process from "node:process";

import { createBotRuntime, handleTelegramUpdate } from "./bot-service.js";
import { envBool, localParts, needEnv } from "./config.js";
import { newClient } from "./monev.js";
import { Telegram } from "./telegram.js";

const DEFAULT_PORT = 3000;
const DEFAULT_HOST = "0.0.0.0";
const DEFAULT_MAX_BODY_BYTES = 1024 * 1024;
const DEFAULT_MAX_PROCESSED_UPDATES = 1000;

class PayloadTooLargeError extends Error {}

function sendJson(res, status, payload, extraHeaders = {}) {
  if (res.headersSent) return;
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "Content-Length": Buffer.byteLength(body),
    ...extraHeaders,
  });
  res.end(body);
}

function safeEqual(provided, expected) {
  const a = Buffer.from(String(provided));
  const b = Buffer.from(String(expected));
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

function readBody(req, limit) {
  return new Promise((resolve, reject) => {
    let size = 0;
    let settled = false;
    const chunks = [];
    const finish = (callback, value) => {
      if (settled) return;
      settled = true;
      callback(value);
    };
    req.on("data", (chunk) => {
      if (settled) return;
      size += chunk.length;
      if (size > limit) {
        chunks.length = 0;
        finish(reject, new PayloadTooLargeError("payload too large"));
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      finish(resolve, Buffer.concat(chunks).toString("utf8"));
    });
    req.on("aborted", () => finish(reject, new Error("request aborted")));
    req.on("error", (err) => finish(reject, err));
  });
}

export function resolvePort(raw) {
  const value =
    raw === undefined || raw === null || String(raw).trim() === ""
      ? DEFAULT_PORT
      : Number(raw);
  if (!Number.isInteger(value) || value < 0 || value > 65535) {
    throw new Error(`PORT tidak valid: ${raw}`);
  }
  return value;
}

export function createApiServer(options = {}) {
  const {
    telegram = new Telegram(needEnv("TELEGRAM_BOT_TOKEN")),
    dryRun = envBool("DRY_RUN", "false"),
    allowedChat = (process.env.TELEGRAM_CHAT_ID || "").trim(),
    allowedUser = (process.env.TELEGRAM_ALLOWED_USER_ID || "").trim(),
    webhookSecret = (process.env.TELEGRAM_WEBHOOK_SECRET || "").trim(),
    clientFactory = newClient,
    maxBodyBytes = DEFAULT_MAX_BODY_BYTES,
    maxProcessedUpdates = DEFAULT_MAX_PROCESSED_UPDATES,
  } = options;

  const runtime = createBotRuntime({
    telegram,
    dryRun,
    allowedChat,
    allowedUser,
    clientFactory,
  });
  const bodyLimit =
    Number.isFinite(Number(maxBodyBytes)) && Number(maxBodyBytes) >= 0
      ? Math.trunc(Number(maxBodyBytes))
      : DEFAULT_MAX_BODY_BYTES;
  const processedLimit =
    Number.isFinite(Number(maxProcessedUpdates)) &&
    Number(maxProcessedUpdates) >= 1
      ? Math.trunc(Number(maxProcessedUpdates))
      : DEFAULT_MAX_PROCESSED_UPDATES;
  const startedAt = Date.now();
  const processedUpdates = new Set();
  const processedOrder = [];
  let queue = Promise.resolve();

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

  const server = http.createServer(async (req, res) => {
    try {
      let pathname;
      try {
        pathname = new URL(req.url || "/", "http://localhost").pathname;
      } catch {
        sendJson(res, 400, { ok: false, error: "invalid url" });
        return;
      }

      if (pathname === "/health") {
        if (req.method !== "GET") {
          sendJson(
            res,
            405,
            { ok: false, error: "method not allowed" },
            { Allow: "GET" },
          );
          return;
        }
        const t = localParts();
        const wib =
          `${String(t.hour).padStart(2, "0")}:` +
          `${String(t.minute).padStart(2, "0")}`;
        sendJson(res, 200, {
          ok: true,
          service: "monev-absensi-bot-api",
          wib,
          webhook_path: "/telegram/webhook",
          webhook_secret_configured: Boolean(webhookSecret),
          dry_run: runtime.dryRun,
          uptime_seconds: Math.floor((Date.now() - startedAt) / 1000),
        });
        return;
      }

      if (pathname === "/telegram/webhook") {
        if (req.method !== "POST") {
          sendJson(
            res,
            405,
            { ok: false, error: "method not allowed" },
            { Allow: "POST" },
          );
          return;
        }

        if (webhookSecret) {
          const provided = req.headers["x-telegram-bot-api-secret-token"];
          if (
            typeof provided !== "string" ||
            !safeEqual(provided, webhookSecret)
          ) {
            sendJson(res, 401, { ok: false, error: "unauthorized" });
            return;
          }
        }

        let raw;
        try {
          raw = await readBody(req, bodyLimit);
        } catch (err) {
          if (err instanceof PayloadTooLargeError) {
            sendJson(
              res,
              413,
              { ok: false, error: "payload too large" },
              { Connection: "close" },
            );
          } else {
            sendJson(res, 400, { ok: false, error: "invalid request body" });
          }
          return;
        }

        let update;
        try {
          update = JSON.parse(raw);
        } catch {
          sendJson(res, 400, { ok: false, error: "invalid json" });
          return;
        }
        if (
          !update ||
          typeof update !== "object" ||
          Array.isArray(update)
        ) {
          sendJson(res, 200, { ok: true, ignored: true });
          return;
        }

        if (isDuplicateUpdate(update.update_id)) {
          sendJson(res, 200, { ok: true, duplicate: true });
          return;
        }

        try {
          await enqueue(() => handleTelegramUpdate(update, runtime));
        } catch (err) {
          const detail = err instanceof Error ? err.message : String(err);
          console.error(
            `ERROR webhook update ${update.update_id ?? "-"}: ${detail}`,
          );
        }
        sendJson(res, 200, { ok: true });
        return;
      }

      sendJson(res, 404, { ok: false, error: "not found" });
    } catch (err) {
      const detail = err instanceof Error ? err.message : String(err);
      console.error(`ERROR API: ${detail}`);
      if (!res.headersSent) {
        sendJson(res, 500, { ok: false, error: "internal error" });
      } else if (!res.writableEnded) {
        res.end();
      }
    }
  });

  return server;
}

export async function startApiServer(options = {}) {
  const rawPort =
    options.port !== undefined
      ? options.port
      : process.env.PORT || DEFAULT_PORT;
  const port = resolvePort(rawPort);
  const rawHost =
    options.host !== undefined
      ? options.host
      : process.env.HOST || DEFAULT_HOST;
  const host = String(rawHost).trim() || DEFAULT_HOST;
  const server = options.server || createApiServer(options);

  await new Promise((resolve, reject) => {
    const onError = (err) => {
      server.off("listening", onListening);
      reject(err);
    };
    const onListening = () => {
      server.off("error", onError);
      resolve();
    };
    server.once("error", onError);
    server.once("listening", onListening);
    server.listen(port, host);
  });

  const address = server.address();
  const actualPort =
    address && typeof address === "object" ? address.port : port;
  return { server, host, port: actualPort };
}
