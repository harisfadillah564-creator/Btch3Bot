/**
 * Konfigurasi runtime portabel (Cloudflare Workers + Node.js), util waktu,
 * dan helper environment.
 *
 * Modul ini tidak mengimpor modul bawaan Node.js agar aman dipakai di Worker.
 * Entry point CLI memuat file .env terlebih dahulu lewat lib/load-env.js.
 */

import { MonevError } from "./errors.js";

export const DEFAULT_API_BASE =
  "https://monev-api.maganghub.kemnaker.go.id/api/v1";
export const DEFAULT_APP_BASE = "https://monev.maganghub.kemnaker.go.id";
export const DEFAULT_SSO_BASE = "https://account.kemnaker.go.id";
export const DEFAULT_TIME_ZONE = "Asia/Jakarta";
export const DEFAULT_OPENCODE_MODEL = "deepseek-v4.1-flash";
export const DEFAULT_OPENCODE_MODELS_URL =
  "https://opencode.ai/inference/v1/models";
export const DEFAULT_OPENCODE_INFERENCE_BASE =
  "https://opencode.ai/inference";
export const DEFAULT_OPENCODE_GO_MODELS_URL =
  "https://opencode.ai/inference/go/v1/models";
export const DEFAULT_OPENCODE_GO_INFERENCE_BASE =
  "https://opencode.ai/inference/go";
export const DEFAULT_OPENCODE_USER_AGENT = "monev-absensi-bot/1.0";
export const DEFAULT_OPENCODE_MAX_OUTPUT_TOKENS = 2048;
export const DEFAULT_USER_AGENT =
  "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 " +
  "(KHTML, like Gecko) Chrome/131.0 Safari/537.36";

export const MIN_CHARS = 100;
export const DEFAULT_SLOT = "17:00";
export const VALID_SLOTS = ["16:00", "17:00", "19:00", "20:00", "21:00"];
export const REMINDER_CRONS_UTC = [
  "0 9 * * *",
  "0 10 * * *",
  "0 12 * * *",
  "0 13 * * *",
  "0 14 * * *",
];
export const WEBHOOK_PATH = "/telegram/webhook";
export const WEBHOOK_SECRET_RE = /^[A-Za-z0-9_-]{1,256}$/;

export const HARI = [
  "Senin",
  "Selasa",
  "Rabu",
  "Kamis",
  "Jumat",
  "Sabtu",
  "Minggu",
];
export const BULAN = [
  "Januari",
  "Februari",
  "Maret",
  "April",
  "Mei",
  "Juni",
  "Juli",
  "Agustus",
  "September",
  "Oktober",
  "November",
  "Desember",
];

export const SLOT_HEADLINE = {
  "16:00": "Siapkan laporan harian hari ini.",
  "17:00": "Saatnya pulang. Sudah isi laporan?",
  "19:00": "Isi laporan harian sebelum batas.",
  "20:00": "Masih ada waktu. Segera isi.",
  "21:00": "Sisa ±3 jam sebelum batas.",
};

const trim = (value) => String(value ?? "").trim();
const trimSlash = (value) => String(value || "").replace(/\/+$/, "");

function envRaw(env, name) {
  if (!env || typeof env !== "object") return undefined;
  const value = env[name];
  if (value === undefined || value === null) return undefined;
  return String(value);
}

export function parseBool(value, defaultValue = false) {
  if (value === undefined || value === null || String(value).trim() === "") {
    return defaultValue;
  }
  return !["0", "false", "no", "off"].includes(
    String(value).trim().toLowerCase(),
  );
}

function parseInteger(value, defaultValue) {
  if (value === undefined || value === null || String(value).trim() === "") {
    return defaultValue;
  }
  const parsed = Number.parseInt(String(value), 10);
  return Number.isNaN(parsed) ? defaultValue : parsed;
}

/**
 * Buat konfigurasi runtime dari objek environment (process.env di Node atau
 * env binding di Cloudflare Worker).
 */
export function createConfig(env = {}) {
  const get = (name, fallback = "") => {
    const value = envRaw(env, name);
    return value === undefined ? fallback : value;
  };
  const timeZone = trim(get("TZ_NAME")) || DEFAULT_TIME_ZONE;
  const opencodeMaxOutputTokens = parseInteger(
    get("OPENCODE_MAX_OUTPUT_TOKENS"),
    DEFAULT_OPENCODE_MAX_OUTPUT_TOKENS,
  );
  return {
    apiBase: trimSlash(trim(get("MONEV_API_BASE")) || DEFAULT_API_BASE),
    appBase: trimSlash(trim(get("MONEV_APP_BASE")) || DEFAULT_APP_BASE),
    ssoBase: trimSlash(trim(get("MONEV_SSO_BASE")) || DEFAULT_SSO_BASE),
    timeZone,
    userAgent: trim(get("USER_AGENT")) || DEFAULT_USER_AGENT,
    monevUsername: trim(get("MONEV_USERNAME")),
    monevPassword: get("MONEV_PASSWORD"),
    telegramBotToken: trim(get("TELEGRAM_BOT_TOKEN")),
    telegramChatId: trim(get("TELEGRAM_CHAT_ID")),
    telegramAllowedUserId: trim(get("TELEGRAM_ALLOWED_USER_ID")),
    webhookSecret: trim(get("TELEGRAM_WEBHOOK_SECRET")),
    webhookUrl: trim(get("WEBHOOK_URL")),
    dryRun: parseBool(get("DRY_RUN"), false),
    maxMessageAgeHours: parseInteger(get("MAX_MESSAGE_AGE_HOURS"), 12),
    skipWeekend: parseBool(get("SKIP_WEEKEND"), true),
    skipIfDone: parseBool(get("SKIP_IF_DONE"), true),
    opencodeApiKey: trim(get("OPENCODE_API_KEY")),
    opencodeModel: trim(get("OPENCODE_MODEL")) || DEFAULT_OPENCODE_MODEL,
    opencodeModelsUrl:
      trim(get("OPENCODE_MODELS_URL")) || DEFAULT_OPENCODE_MODELS_URL,
    opencodeInferenceBase:
      trimSlash(trim(get("OPENCODE_INFERENCE_BASE"))) ||
      DEFAULT_OPENCODE_INFERENCE_BASE,
    opencodeGoModelsUrl:
      trim(get("OPENCODE_GO_MODELS_URL")) ||
      DEFAULT_OPENCODE_GO_MODELS_URL,
    opencodeGoInferenceBase:
      trimSlash(trim(get("OPENCODE_GO_INFERENCE_BASE"))) ||
      DEFAULT_OPENCODE_GO_INFERENCE_BASE,
    opencodeUserAgent:
      trim(get("OPENCODE_USER_AGENT")) || DEFAULT_OPENCODE_USER_AGENT,
    opencodeMaxOutputTokens:
      opencodeMaxOutputTokens > 0
        ? opencodeMaxOutputTokens
        : DEFAULT_OPENCODE_MAX_OUTPUT_TOKENS,
  };
}

// --------------------------------------------------------------------- waktu
const FORMATTERS = new Map();

function formatterFor(timeZone) {
  let formatter = FORMATTERS.get(timeZone);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat("en-US", {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hourCycle: "h23",
    });
    FORMATTERS.set(timeZone, formatter);
  }
  return formatter;
}

export function localParts(date = new Date(), timeZone = DEFAULT_TIME_ZONE) {
  const parts = {};
  for (const part of formatterFor(timeZone).formatToParts(date)) {
    if (part.type !== "literal") parts[part.type] = part.value;
  }
  const year = Number(parts.year);
  const month = Number(parts.month);
  const day = Number(parts.day);
  return {
    year,
    month,
    day,
    hour: Number(parts.hour),
    minute: Number(parts.minute),
    second: Number(parts.second),
    date: `${parts.year}-${parts.month}-${parts.day}`,
  };
}

export function formatClock(parts) {
  return (
    `${String(parts.hour).padStart(2, "0")}:` +
    `${String(parts.minute).padStart(2, "0")}`
  );
}

export function now() {
  return new Date();
}

export function todayDate(date = new Date(), timeZone = DEFAULT_TIME_ZONE) {
  return localParts(date, timeZone).date;
}

export function localDateFromTimestamp(
  timestampSeconds,
  timeZone = DEFAULT_TIME_ZONE,
) {
  return localParts(new Date(timestampSeconds * 1000), timeZone).date;
}

function isValidIsoDate(value) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [year, month, day] = value.split("-").map(Number);
  const parsed = new Date(Date.UTC(year, month - 1, day));
  return (
    parsed.getUTCFullYear() === year &&
    parsed.getUTCMonth() === month - 1 &&
    parsed.getUTCDate() === day
  );
}

export function parseDate(value, timeZone = DEFAULT_TIME_ZONE) {
  if (typeof value === "string" && value.length >= 10) {
    const candidate = value.slice(0, 10);
    if (isValidIsoDate(candidate)) return candidate;
  }
  return todayDate(new Date(), timeZone);
}

function dateToUtcDate(dateStr) {
  const [year, month, day] = dateStr.split("-").map(Number);
  return new Date(Date.UTC(year, month - 1, day));
}

export function tanggalId(value, timeZone = DEFAULT_TIME_ZONE) {
  const dateStr =
    typeof value === "string" && isValidIsoDate(value.slice(0, 10))
      ? value.slice(0, 10)
      : todayDate(new Date(), timeZone);
  const [year, month, day] = dateStr.split("-").map(Number);
  const weekday = dateToUtcDate(dateStr).getUTCDay();
  return `${HARI[(weekday + 6) % 7]}, ${day} ${BULAN[month - 1]} ${year}`;
}

export function isWeekend(value) {
  const weekday = dateToUtcDate(value).getUTCDay();
  return weekday === 0 || weekday === 6;
}

export function slotFromClock(
  timeZone = DEFAULT_TIME_ZONE,
  date = new Date(),
) {
  const hour = localParts(date, timeZone).hour;
  if (hour <= 16) return "16:00";
  if (hour <= 17) return "17:00";
  if (hour <= 19) return "19:00";
  if (hour <= 20) return "20:00";
  return "21:00";
}

// --------------------------------------------------------------------- env
export function requireConfigValue(value, name) {
  const normalized = trim(value);
  if (!normalized) {
    throw new MonevError(`Secret/env ${name} belum diisi.`);
  }
  return normalized;
}

export function needEnv(name, env = {}) {
  return requireConfigValue(envRaw(env, name), name);
}

export function envBool(name, defaultVal = "true", env = {}) {
  const fallback =
    typeof defaultVal === "boolean" ? defaultVal : parseBool(defaultVal, true);
  return parseBool(envRaw(env, name), fallback);
}

export function intEnv(name, defaultValue, env = {}) {
  return parseInteger(envRaw(env, name), defaultValue);
}

export function isValidWebhookSecret(value) {
  return WEBHOOK_SECRET_RE.test(String(value || ""));
}

export function charLength(value) {
  return [...String(value)].length;
}
