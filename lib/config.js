/**
 * Konfigurasi, pembaca .env, util waktu WIB, dan helper environment.
 */

import fs from "node:fs";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

import { MonevError } from "./errors.js";

// ------------------------------------------------------------------- dotenv
function loadDotenv() {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const envPath = path.resolve(here, "..", ".env");
  let raw;
  try {
    raw = fs.readFileSync(envPath, "utf8");
  } catch {
    return;
  }
  for (const rawLine of raw.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#") || !line.includes("=")) continue;
    const index = line.indexOf("=");
    let key = line.slice(0, index).trim();
    let value = line.slice(index + 1).trim();
    if (key.startsWith("export ")) key = key.slice(7).trim();
    if (
      value.length >= 2 &&
      value[0] === value[value.length - 1] &&
      (value[0] === '"' || value[0] === "'")
    ) {
      value = value.slice(1, -1);
    }
    if (key && process.env[key] === undefined) {
      process.env[key] = value;
    }
  }
}

loadDotenv();

// ------------------------------------------------------------------- config
const trimSlash = (value) => value.replace(/\/+$/, "");

export const API_BASE = trimSlash(
  process.env.MONEV_API_BASE ||
    "https://monev-api.maganghub.kemnaker.go.id/api/v1",
);
export const APP_BASE = trimSlash(
  process.env.MONEV_APP_BASE || "https://monev.maganghub.kemnaker.go.id",
);
export const SSO_BASE = trimSlash(
  process.env.MONEV_SSO_BASE || "https://account.kemnaker.go.id",
);
export const TZ_NAME = process.env.TZ_NAME || "Asia/Jakarta";
export const USER_AGENT =
  process.env.USER_AGENT ||
  "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 " +
    "(KHTML, like Gecko) Chrome/131.0 Safari/537.36";

export const MIN_CHARS = 100;
export const DEFAULT_SLOT = "17:00";
export const VALID_SLOTS = ["16:00", "17:00", "19:00", "20:00", "21:00"];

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
  "16:00": "Pengingat: siapkan laporan harian hari ini.",
  "17:00": "Saatnya pulang. Sudah isi laporan harian hari ini?",
  "19:00": "Pengingat: laporan harianmu belum tercatat.",
  "20:00": "Masih ada waktu. Jangan tunggu sampai 23:59.",
  "21:00": "Sisa ±3 jam sebelum batas 23:59 WIB.",
};

// --------------------------------------------------------------------- waktu
const FORMATTER = new Intl.DateTimeFormat("en-US", {
  timeZone: TZ_NAME,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hourCycle: "h23",
});

export function localParts(date = new Date()) {
  const parts = {};
  for (const part of FORMATTER.formatToParts(date)) {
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

export function now() {
  return new Date();
}

export function todayDate() {
  return localParts().date;
}

export function localDateFromTimestamp(timestampSeconds) {
  return localParts(new Date(timestampSeconds * 1000)).date;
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

export function parseDate(value) {
  if (typeof value === "string" && value.length >= 10) {
    const candidate = value.slice(0, 10);
    if (isValidIsoDate(candidate)) return candidate;
  }
  return todayDate();
}

function dateToUtcDate(dateStr) {
  const [year, month, day] = dateStr.split("-").map(Number);
  return new Date(Date.UTC(year, month - 1, day));
}

export function tanggalId(value) {
  const dateStr = typeof value === "string" ? value : todayDate();
  const [year, month, day] = dateStr.split("-").map(Number);
  const weekday = dateToUtcDate(dateStr).getUTCDay();
  return `${HARI[(weekday + 6) % 7]}, ${day} ${BULAN[month - 1]} ${year}`;
}

export function isWeekend(value) {
  const weekday = dateToUtcDate(value).getUTCDay();
  return weekday === 0 || weekday === 6;
}

// --------------------------------------------------------------------- env
export function needEnv(name) {
  const value = (process.env[name] || "").trim();
  if (!value) {
    throw new MonevError(`Secret/env ${name} belum diisi.`);
  }
  return value;
}

export function envBool(name, defaultVal = "true") {
  const raw = process.env[name] || defaultVal;
  return !["0", "false", "no", "off"].includes(
    String(raw).trim().toLowerCase(),
  );
}

export function skipWeekend() {
  return envBool("SKIP_WEEKEND", "true");
}

export function skipIfDone() {
  return envBool("SKIP_IF_DONE", "true");
}

export function slotFromClock() {
  const hour = localParts(now()).hour;
  if (hour <= 16) return "16:00";
  if (hour <= 17) return "17:00";
  if (hour <= 19) return "19:00";
  if (hour <= 20) return "20:00";
  return "21:00";
}

export function intEnv(name, defaultVal) {
  const raw = process.env[name];
  if (raw === undefined || raw === null || String(raw).trim() === "") {
    return defaultVal;
  }
  const parsed = Number.parseInt(String(raw), 10);
  return Number.isNaN(parsed) ? defaultVal : parsed;
}

export function charLength(value) {
  return [...String(value)].length;
}
