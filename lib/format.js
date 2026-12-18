/**
 * Format pesan Telegram, parsing /absen, dan validasi laporan.
 *
 * Gaya pesan: judul singkat, meta satu baris, aksi di akhir.
 */

import {
  DEFAULT_OPENCODE_MODEL,
  MIN_CHARS,
  SLOT_HEADLINE,
  charLength,
  createConfig,
  parseDate,
  tanggalId,
} from "./config.js";

export const FIELD_LABELS = {
  activity: "Uraian aktivitas",
  lesson: "Pembelajaran yang diperoleh",
  obstacle: "Kendala yang dialami",
};

export const LABEL_RE =
  /^\s*(uraian(?:\s+(?:aktivitas|kegiatan))?|aktivitas|kegiatan|activity|pembelajaran(?:\s+yang\s+(?:diperoleh|didapat))?|lesson(?:\s+learned)?|kendala(?:\s+yang\s+(?:dialami|dihadapi))?|obstacles?)\s*[:\-]\s*(.*)$/i;

const FENCE_RE = /^`{3,}[A-Za-z0-9_-]*$/;

const ABSEN_FORMAT = [
  "/absen",
  "Uraian: ...",
  "Pembelajaran: ...",
  "Kendala: ...",
].join("\n");

export function esc(value) {
  return String(value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

export function statusLine(home) {
  if (!home || (typeof home === "object" && Object.keys(home).length === 0)) {
    return "❔ belum bisa dicek";
  }
  if (home.is_holiday || home.is_scheduled_off_day) {
    return "🎉 libur / off-day";
  }
  if (home.has_attendance || home.has_daily_log) {
    return "✅ sudah tercatat";
  }
  return "❌ belum tercatat";
}

export function helpText(
  chatId = null,
  currentModel = DEFAULT_OPENCODE_MODEL,
) {
  const model = esc(currentModel || DEFAULT_OPENCODE_MODEL);
  const lines = [
    "🤖 <b>Bot Absensi Monev</b>",
    "",
    "<b>📝 Manual</b>",
    `<pre>${ABSEN_FORMAT}</pre>`,
    `Min. <b>${MIN_CHARS} karakter</b>/kolom · batas <b>23:59 WIB</b>`,
    "",
    "<b>🤖 AI</b>",
    "<code>/ai catatan hari ini</code> → pratinjau",
    "Balas untuk revisi · <code>/kirim</code> · <code>/batal</code>",
    "",
    "<b>⚙️ Menu</b>",
    "<code>/status</code> · <code>/models</code> · <code>/model</code> · <code>/id</code>",
    "",
    `Model: <code>${model}</code>`,
  ];
  if (chatId !== null && chatId !== undefined) {
    lines.push(
      `🆔 Chat ID: <code>${esc(chatId)}</code> · set sebagai <code>TELEGRAM_CHAT_ID</code>`,
    );
  }
  return lines.join("\n");
}

export function absenHintText() {
  return (
    "📝 <b>Format /absen</b>\n" +
    `<pre>${ABSEN_FORMAT}</pre>\n` +
    `Min. <b>${MIN_CHARS} karakter</b>/kolom · batas <b>23:59 WIB</b>`
  );
}

export function parseAbsen(text) {
  const split = /^\s*(\S+)(?:\s+([\s\S]*))?$/.exec(text);
  const body = split && split[2] !== undefined ? split[2] : "";
  if (!body.trim()) return { values: {}, state: "empty" };

  let normalized = body;
  const hasPipe = body.includes("|");
  // Dukung satu baris: Uraian: ... | Pembelajaran: ... | Kendala: ...
  if (!normalized.includes("\n") && hasPipe) {
    normalized = normalized
      .split("|")
      .map((part) => part.trim())
      .join("\n");
  }

  const buckets = { activity: [], lesson: [], obstacle: [] };
  let current = null;
  for (const raw of normalized.split(/\r\n|\r|\n/)) {
    if (FENCE_RE.test(raw.trim())) continue;
    const match = LABEL_RE.exec(raw);
    if (match) {
      const label = match[1].toLowerCase();
      if (
        ["uraian", "aktivitas", "kegiatan", "activity"].some((prefix) =>
          label.startsWith(prefix),
        )
      ) {
        current = "activity";
      } else if (
        ["pembelajaran", "lesson"].some((prefix) => label.startsWith(prefix))
      ) {
        current = "lesson";
      } else {
        current = "obstacle";
      }
      const value = match[2].trim();
      if (value) buckets[current].push(value);
    } else if (current !== null) {
      buckets[current].push(raw.replace(/\s+$/, ""));
    }
  }

  const values = {};
  for (const [key, parts] of Object.entries(buckets)) {
    values[key] = parts.join("\n").trim();
  }
  if (allValuesFilled(values)) {
    return { values, state: "ok" };
  }

  // Fallback: tiga bagian dipisah tanda pipa tanpa label.
  if (hasPipe) {
    const chunks = body.split("|").map((chunk) => chunk.trim());
    if (chunks.length === 3 && chunks.every(Boolean)) {
      return {
        values: {
          activity: chunks[0],
          lesson: chunks[1],
          obstacle: chunks[2],
        },
        state: "ok",
      };
    }
  }

  return { values, state: "partial" };
}

function allValuesFilled(values) {
  return ["activity", "lesson", "obstacle"].every(
    (key) => (values[key] || "").trim().length > 0,
  );
}

export function validateFields(values) {
  const errors = [];
  for (const [key, label] of Object.entries(FIELD_LABELS)) {
    const length = charLength((values[key] || "").trim());
    if (length < MIN_CHARS) {
      errors.push({ label, length });
    }
  }
  return errors;
}

export function validationText(errors) {
  const lines = [
    "❌ <b>Belum bisa dikirim</b>",
    `Min. <b>${MIN_CHARS} karakter</b> per kolom.`,
    "",
  ];
  for (const { label, length } of errors) {
    lines.push(`• ${esc(label)}: <b>${length}</b>/${MIN_CHARS}`);
  }
  lines.push("", "Kirim ulang <code>/absen</code>.");
  return lines.join("\n");
}

export function reminderText(slot, home, config = createConfig()) {
  const headline = SLOT_HEADLINE[slot] || "Jangan lupa isi laporan harian.";
  const day = parseDate(home ? home.date : null, config.timeZone);
  return (
    "⏰ <b>Pengingat Absensi</b>\n" +
    `📅 ${esc(tanggalId(day, config.timeZone))} · <b>${esc(slot)} WIB</b>\n\n` +
    `${esc(headline)}\n` +
    `Status: ${statusLine(home)} · batas <b>23:59 WIB</b>\n\n` +
    "<code>/absen</code> manual · <code>/ai catatan</code>"
  );
}

export function aiPreviewText(draft, { model, date }, config = createConfig()) {
  const day = parseDate(date, config.timeZone);
  return (
    "🤖 <b>Pratinjau Logbook AI</b>\n" +
    `📅 ${esc(tanggalId(day, config.timeZone))} · <code>${esc(model)}</code>\n\n` +
    `<b>1 · Uraian</b>\n${esc(preview(draft.activity, 1000))}\n\n` +
    `<b>2 · Pembelajaran</b>\n${esc(preview(draft.lesson, 1000))}\n\n` +
    `<b>3 · Kendala</b>\n${esc(preview(draft.obstacle, 1000))}\n\n` +
    "Balas untuk revisi · <code>/kirim</code> · <code>/batal</code>"
  );
}

export function statusText(home, config = createConfig()) {
  const day = parseDate(home ? home.date : null, config.timeZone);
  const lines = [
    "📊 <b>Status Hari Ini</b>",
    `📅 ${esc(tanggalId(day, config.timeZone))}`,
    "",
  ];
  if (!home || (typeof home === "object" && Object.keys(home).length === 0)) {
    lines.push("❔ <b>Belum bisa dicek</b>");
  } else if (home.is_holiday || home.is_scheduled_off_day) {
    lines.push("🎉 <b>Libur / off-day</b>", "Tidak perlu isi laporan.");
  } else if (home.has_attendance || home.has_daily_log) {
    lines.push("✅ <b>Sudah tercatat</b>");
  } else {
    lines.push(
      "❌ <b>Belum tercatat</b>",
      "<code>/absen</code> manual · <code>/ai catatan</code>",
    );
  }
  return lines.join("\n");
}

export function absenOkText(result, config = createConfig()) {
  const day = parseDate(
    result.date || (result.home && result.home.date) || null,
    config.timeZone,
  );
  return (
    "✅ <b>Absensi terkirim</b>\n" +
    `📅 ${esc(tanggalId(day, config.timeZone))} · <b>Hadir</b>`
  );
}

export function preview(value, limit = 1000) {
  const chars = [...String(value)];
  if (chars.length <= limit) return String(value);
  return `${chars.slice(0, limit).join("")}…`;
}

export function dryRunText(result, config = createConfig()) {
  const payload = result.payload || {};
  const day = parseDate(result.date, config.timeZone);
  const section = (label, value) =>
    `<b>${label}</b> · ${charLength(value)} kar.\n${esc(preview(value))}`;
  return (
    "🧪 <b>Mode uji — tidak dikirim</b>\n" +
    `📅 ${esc(tanggalId(day, config.timeZone))}\n\n` +
    `${section("Uraian", String(payload.activity_log || ""))}\n\n` +
    `${section("Pembelajaran", String(payload.lesson_learned || ""))}\n\n` +
    `${section("Kendala", String(payload.obstacles || ""))}\n\n` +
    "Matikan mode uji untuk mengirim."
  );
}

export function absenAlreadyText(home, config = createConfig()) {
  const day = parseDate(home ? home.date : null, config.timeZone);
  return (
    "ℹ️ <b>Sudah tercatat hari ini</b>\n" +
    `📅 ${esc(tanggalId(day, config.timeZone))}\n` +
    `Tidak dikirim ulang · <a href="${config.appBase}/dashboard/riwayat?action=today">revisi di Monev</a>`
  );
}

export function holidayText(home, config = createConfig()) {
  const day = parseDate(home ? home.date : null, config.timeZone);
  return (
    "🎉 <b>Libur / off-day</b>\n" +
    `📅 ${esc(tanggalId(day, config.timeZone))}\n` +
    "Tidak perlu isi laporan."
  );
}

// ------------------------------------------------------------ pesan pendek
export function notConfiguredText() {
  return "🔒 <b>Bot belum aktif</b>\nKirim <code>/start</code>.";
}

export function staleMessageText(problem, resendCommand = "/absen") {
  const title =
    problem === "not_today" ? "Bukan pesan hari ini" : "Pesan kedaluwarsa";
  return `⌛ <b>${title}</b>\nKirim ulang <code>${esc(resendCommand)}</code>.`;
}

export function idText(chatId, userId) {
  return (
    `🆔 Chat ID: <code>${esc(chatId)}</code>\n` +
    `👤 User ID: <code>${esc(userId)}</code>`
  );
}

export function noAiSessionText() {
  return "ℹ️ Belum ada sesi AI · mulai <code>/ai catatan</code>";
}

export function revisionHintText() {
  return "✏️ Contoh: <code>/revisi tambahkan detail kendala</code>";
}

export function aiErrorText(message) {
  return `❌ <b>AI gagal</b>\n${esc(message)}`;
}

export function noModelsText(query) {
  return query
    ? `🔍 Tidak ada model cocok "<code>${esc(query)}</code>"`
    : "🔍 Tidak ada model tersedia";
}

export function modelListHeader(count, active) {
  return `🗂️ <b>Model AI</b> · ${count}\nAktif: <code>${esc(active)}</code>`;
}

export function modelListFooter() {
  return "Pilih: <code>/model &lt;nomor&gt;</code>";
}

export function modelInfoText(current, fallback) {
  const lines = [
    "🤖 <b>Model AI</b>",
    `Aktif: <code>${esc(current)}</code>`,
  ];
  if (fallback && String(fallback) !== String(current)) {
    lines.push(`Default: <code>${esc(fallback)}</code>`);
  }
  lines.push("", "Ganti: <code>/model &lt;nomor&gt;</code>");
  return lines.join("\n");
}

export function modelChangedText(modelId, running = false) {
  return (
    `✅ Model aktif: <code>${esc(modelId)}</code>` +
    (running ? "\nℹ️ Sesi berjalan tetap memakai model lama." : "")
  );
}

export function cancelText(hadSession) {
  return hadSession ? "🗑️ Sesi AI dibatalkan." : "ℹ️ Tidak ada sesi AI aktif.";
}

export function noPreviewText() {
  return "ℹ️ Belum ada pratinjau · mulai <code>/ai catatan</code>";
}

export function aiHintText(hasSession) {
  return hasSession
    ? "ℹ️ Sesi AI aktif · balas untuk revisi, atau <code>/kirim</code> · <code>/batal</code>"
    : "Format: <code>/ai catatan aktivitas</code>";
}

export function unknownCommandText() {
  return "❔ Perintah tidak dikenal · <code>/help</code>";
}

export function errorText(message) {
  return `❌ <b>Gagal</b>\n${esc(message)}`;
}

function monevUrl(config) {
  return `${config.appBase}/dashboard/riwayat?action=today`;
}

export function monevButton(config = createConfig()) {
  return {
    inline_keyboard: [[{ text: "📝 Buka Monev", url: monevUrl(config) }]],
  };
}

export function statusKeyboard(config = createConfig()) {
  return {
    inline_keyboard: [
      [
        { text: "📝 Buka Monev", url: monevUrl(config) },
        { text: "🔄 Cek status", callback_data: "status:refresh" },
      ],
    ],
  };
}

export function helpKeyboard(config = createConfig()) {
  return {
    inline_keyboard: [
      [
        { text: "📝 Format", callback_data: "menu:absen" },
        { text: "🤖 AI", callback_data: "menu:ai" },
        { text: "📊 Status", callback_data: "status:refresh" },
      ],
      [
        { text: "⚙️ Model", callback_data: "menu:model" },
        { text: "🆔 ID", callback_data: "menu:id" },
        { text: "📝 Buka Monev", url: monevUrl(config) },
      ],
    ],
  };
}

export function menuBackKeyboard() {
  return {
    inline_keyboard: [[{ text: "⬅️ Kembali", callback_data: "menu:home" }]],
  };
}

export function aiPreviewKeyboard() {
  return {
    inline_keyboard: [
      [
        { text: "✅ Kirim", callback_data: "ai:send" },
        { text: "🗑️ Batal", callback_data: "ai:cancel" },
      ],
    ],
  };
}
