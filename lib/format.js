/**
 * Format pesan Telegram, parsing /absen, dan validasi laporan.
 */

import {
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
  "Uraian:",
  "```",
  "[isi uraian]",
  "```",
  "Pembelajaran:",
  "```",
  "[isi pembelajaran]",
  "```",
  "Kendala:",
  "```",
  "[isi kendala]",
  "```",
].join("\n");

export function esc(value) {
  return String(value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

export function statusLine(home) {
  if (!home || (typeof home === "object" && Object.keys(home).length === 0)) {
    return "❔ belum bisa dicek otomatis";
  }
  if (home.is_holiday || home.is_scheduled_off_day) {
    return "🎉 hari libur / off-day";
  }
  if (home.has_attendance || home.has_daily_log) {
    return "✅ sudah tercatat";
  }
  return "❌ belum tercatat";
}

export function helpText(chatId = null) {
  let extra = "";
  if (chatId !== null && chatId !== undefined) {
    extra =
      `\n\nChat ID kamu: <code>${esc(chatId)}</code>\n` +
      "Simpan sebagai secret <code>TELEGRAM_CHAT_ID</code>.";
  }
  return (
    "🤖 <b>Bot Absensi Monev MagangHub</b>\n" +
    "<i>Laporan harian Monev langsung dari Telegram.</i>\n\n" +
    "<b>📝 Format /absen</b>\n" +
    `<pre>${ABSEN_FORMAT}</pre>\n` +
    `• Minimal <b>${MIN_CHARS} karakter</b> per kolom.\n` +
    "• Kirim sebelum <b>23:59 WIB</b>.\n\n" +
    "<b>⚡ Perintah</b>\n" +
    "/absen — kirim laporan hari ini\n" +
    "/status — cek status absensi hari ini\n" +
    "/form — buka form Monev\n" +
    "/id — lihat Chat ID &amp; User ID\n" +
    "/help — tampilkan bantuan ini\n\n" +
    "<i>Bot hanya mengirim teks yang kamu tulis sendiri. " +
    "Pastikan isinya benar sebelum dikirim.</i>" +
    extra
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
  const lines = ["❌ <b>Belum bisa dikirim.</b>", ""];
  for (const { label, length } of errors) {
    lines.push(`• ${esc(label)}: <b>${length}</b>/${MIN_CHARS} karakter`);
  }
  lines.push(
    "",
    "Kirim ulang dengan format:",
    `<pre>${ABSEN_FORMAT}</pre>`,
  );
  return lines.join("\n");
}

export function reminderText(slot, home, config = createConfig()) {
  const day = parseDate(home ? home.date : null, config.timeZone);
  const headline = SLOT_HEADLINE[slot] || "Jangan lupa isi laporan harian.";
  return (
    "⏰ <b>Pengingat Absensi MagangHub</b>\n" +
    `📅 ${esc(tanggalId(day, config.timeZone))} · <b>${esc(slot)} WIB</b>\n\n` +
    `${esc(headline)}\n` +
    `Status: ${statusLine(home)}\n` +
    "Batas: <b>23:59 WIB</b>\n\n" +
    "<b>Isi lewat bot:</b>\n" +
    `<pre>${ABSEN_FORMAT}</pre>\n` +
    `(min. ${MIN_CHARS} karakter per kolom)\n\n` +
    `<a href="${config.appBase}/dashboard/riwayat?action=today">Buka form Monev</a>`
  );
}

export function formText(config = createConfig()) {
  return (
    "📝 <b>Form Monev</b>\n" +
    "Buka laporan atau riwayat absensi hari ini lewat tautan berikut.\n\n" +
    `🔗 <a href="${config.appBase}/dashboard/riwayat?action=today">Buka form Monev</a>\n\n` +
    "<i>Tombol di bawah juga bisa dipakai.</i>"
  );
}

export function statusText(home, config = createConfig()) {
  const day = parseDate(home ? home.date : null, config.timeZone);
  const lines = [
    "📊 <b>Status Absensi Hari Ini</b>",
    `📅 ${esc(tanggalId(day, config.timeZone))}`,
    `Kehadiran: ${statusLine(home)}`,
  ];
  if (home && home.is_holiday) {
    lines.push("Keterangan: hari libur nasional / cuti bersama.");
  }
  if (home && home.is_scheduled_off_day) {
    lines.push("Keterangan: hari libur jadwal magang.");
  }
  lines.push(
    `\n<a href="${config.appBase}/dashboard/riwayat?action=today">Buka Monev</a>`,
  );
  return lines.join("\n");
}

export function absenOkText(result, config = createConfig()) {
  const day = parseDate(
    result.date || (result.home && result.home.date) || null,
    config.timeZone,
  );
  return (
    "✅ <b>Absensi berhasil dikirim</b>\n" +
    `📅 ${esc(tanggalId(day, config.timeZone))}\n` +
    "Status: <b>Hadir</b>\n" +
    "Laporan: menunggu peninjauan mentor.\n\n" +
    "Cek kembali di Monev untuk memastikan."
  );
}

function preview(value, limit = 1000) {
  const chars = [...String(value)];
  if (chars.length <= limit) return String(value);
  return `${chars.slice(0, limit).join("")}…`;
}

export function dryRunText(result, config = createConfig()) {
  const payload = result.payload || {};
  const day = parseDate(result.date, config.timeZone);
  const activity = String(payload.activity_log || "");
  const lesson = String(payload.lesson_learned || "");
  const obstacle = String(payload.obstacles || "");
  return (
    "🧪 <b>MODE UJI — laporan TIDAK dikirim.</b>\n" +
    `📅 ${esc(tanggalId(day, config.timeZone))}\n` +
    "Status: <b>Hadir (PRESENT)</b>\n\n" +
    `<b>Uraian aktivitas</b> (${charLength(activity)} karakter):\n` +
    `${esc(preview(activity))}\n\n` +
    `<b>Pembelajaran</b> (${charLength(lesson)} karakter):\n` +
    `${esc(preview(lesson))}\n\n` +
    `<b>Kendala</b> (${charLength(obstacle)} karakter):\n` +
    `${esc(preview(obstacle))}\n\n` +
    "Tidak ada request POST ke Monev. Pesan uji ini sudah diproses; " +
    "untuk mengirim sungguhan, matikan mode uji lalu <b>kirim ulang</b> " +
    "<code>/absen</code>."
  );
}

export function absenAlreadyText(home, config = createConfig()) {
  const day = parseDate(home ? home.date : null, config.timeZone);
  return (
    "ℹ️ <b>Kehadiran hari ini sudah tercatat.</b>\n" +
    `📅 ${esc(tanggalId(day, config.timeZone))}\n` +
    "Tidak dikirim ulang agar tidak dobel.\n\n" +
    "Kalau laporan harian belum lengkap atau perlu revisi, " +
    `buka <a href="${config.appBase}/dashboard/riwayat?action=today">Monev → Riwayat</a>.`
  );
}

export function holidayText(home, config = createConfig()) {
  const day = parseDate(home ? home.date : null, config.timeZone);
  return (
    "🎉 <b>Hari ini libur / off-day.</b>\n" +
    `📅 ${esc(tanggalId(day, config.timeZone))}\n` +
    "Tidak perlu mengisi laporan harian."
  );
}

export function monevButton(config = createConfig()) {
  return {
    inline_keyboard: [
      [
        {
          text: "📝 Buka form Monev",
          url: `${config.appBase}/dashboard/riwayat?action=today`,
        },
      ],
    ],
  };
}
