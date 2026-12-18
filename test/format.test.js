import assert from "node:assert/strict";
import test from "node:test";

import {
  DEFAULT_APP_BASE,
  MIN_CHARS,
  absenAlreadyText,
  absenOkText,
  aiPreviewText,
  dryRunText,
  esc,
  helpText,
  holidayText,
  monevButton,
  parseAbsen,
  parseDate,
  reminderText,
  statusLine,
  statusText,
  tanggalId,
  validateFields,
  validationText,
} from "../monev_bot.js";

const long = (char = "a") => char.repeat(MIN_CHARS);

test("tanggalId memakai nama hari dan bulan Indonesia", () => {
  assert.equal(tanggalId("2026-12-16"), "Rabu, 16 Desember 2026");
  assert.equal(tanggalId("2026-12-20"), "Minggu, 20 Desember 2026");
});

test("parseDate memvalidasi tanggal ISO dan fallback ke hari ini", () => {
  assert.equal(parseDate("2026-12-16T08:00:00Z"), "2026-12-16");
  assert.match(parseDate("bukan-tanggal"), /^\d{4}-\d{2}-\d{2}$/);
  assert.notEqual(parseDate("2026-02-31"), "2026-02-31");
});

test("esc hanya meng-escape karakter HTML yang perlu", () => {
  assert.equal(esc("<b>& \"x\"</b>"), "&lt;b&gt;&amp; \"x\"&lt;/b&gt;");
});

test("parseAbsen format multi-baris", () => {
  const text = [
    "/absen",
    "Uraian: Mengerjakan laporan",
    "lanjutan baris",
    "Pembelajaran: Belajar API",
    "Kendala: Jaringan lambat",
  ].join("\n");
  const result = parseAbsen(text);
  assert.equal(result.state, "ok");
  assert.equal(result.values.activity, "Mengerjakan laporan\nlanjutan baris");
  assert.equal(result.values.lesson, "Belajar API");
  assert.equal(result.values.obstacle, "Jaringan lambat");
});

test("parseAbsen format blok kode sesuai template /help", () => {
  const text = [
    "/absen",
    "Uraian:",
    "```",
    "Mengerjakan laporan",
    "lanjutan baris",
    "```",
    "Pembelajaran:",
    "```",
    "Belajar API",
    "```",
    "Kendala:",
    "```",
    "Jaringan lambat",
    "```",
  ].join("\n");
  const result = parseAbsen(text);
  assert.equal(result.state, "ok");
  assert.deepEqual(result.values, {
    activity: "Mengerjakan laporan\nlanjutan baris",
    lesson: "Belajar API",
    obstacle: "Jaringan lambat",
  });
});

test("parseAbsen format satu baris dengan pemisah pipa", () => {
  const result = parseAbsen(
    "/absen Uraian: Aktivitas A | Pembelajaran: Lesson B | Kendala: Obstacle C",
  );
  assert.equal(result.state, "ok");
  assert.deepEqual(result.values, {
    activity: "Aktivitas A",
    lesson: "Lesson B",
    obstacle: "Obstacle C",
  });
});

test("parseAbsen fallback tiga bagian pipa tanpa label", () => {
  const result = parseAbsen("/absen isi aktivitas | isi pembelajaran | isi kendala");
  assert.equal(result.state, "ok");
  assert.deepEqual(result.values, {
    activity: "isi aktivitas",
    lesson: "isi pembelajaran",
    obstacle: "isi kendala",
  });
});

test("parseAbsen alias label dan status partial/empty", () => {
  const aliases = parseAbsen(
    "/absen\nActivity: kerja\nLesson Learned: belajar\nKendala yang dialami: macet",
  );
  assert.equal(aliases.state, "ok");
  assert.equal(aliases.values.activity, "kerja");

  assert.equal(parseAbsen("/absen").state, "empty");
  assert.equal(parseAbsen("/absen   ").state, "empty");
  const partial = parseAbsen("/absen\nUraian: hanya ini");
  assert.equal(partial.state, "partial");
  assert.equal(partial.values.lesson, "");
  assert.equal(partial.values.obstacle, "");
});

test("validateFields menghitung panjang tiap kolom", () => {
  const errors = validateFields({ activity: "pendek", lesson: "", obstacle: long() });
  assert.equal(errors.length, 2);
  assert.equal(errors[0].label, "Uraian aktivitas");
  assert.equal(errors[0].length, 6);
  assert.equal(errors[1].label, "Pembelajaran yang diperoleh");
  assert.equal(errors[1].length, 0);
  assert.equal(validateFields({ activity: long(), lesson: long(), obstacle: long() }).length, 0);
  const validation = validationText(errors);
  assert.match(validation, /6<\/b>\/100/);
  assert.match(validation, /Min\. <b>100 karakter<\/b>/);
  assert.match(validation, /Kirim ulang/);
});

test("helpText menampilkan chat ID hanya bila diberikan", () => {
  const withId = helpText(12345, "model-pilihan");
  assert.match(withId, /Chat ID: <code>12345<\/code>/);
  assert.match(withId, /TELEGRAM_CHAT_ID/);
  assert.match(withId, /Model: <code>model-pilihan<\/code>/);
  const withoutId = helpText();
  assert.doesNotMatch(withoutId, /Chat ID:/);
  assert.doesNotMatch(withoutId, /TELEGRAM_CHAT_ID/);
  assert.match(withoutId, /Min\. <b>100 karakter<\/b>/);
  assert.match(withoutId, /<pre>\/absen\nUraian: \.\.\./);
  assert.doesNotMatch(withoutId, /\/form/);
  assert.match(withoutId, /\/ai catatan hari ini/);
  assert.match(withoutId, /\/models/);
  assert.match(withoutId, /\/model/);
  assert.match(withoutId, /\/status/);
});

test("statusLine mengenali libur, sudah tercatat, belum, dan kosong", () => {
  assert.match(statusLine(null), /belum bisa dicek/);
  assert.match(statusLine({}), /belum bisa dicek/);
  assert.match(statusLine({ is_holiday: true }), /libur/);
  assert.match(statusLine({ is_scheduled_off_day: true }), /libur/);
  assert.match(statusLine({ has_attendance: true }), /sudah tercatat/);
  assert.match(statusLine({ has_daily_log: true }), /sudah tercatat/);
  assert.match(statusLine({ date: "2026-12-16" }), /belum tercatat/);
});

test("reminderText memuat slot, status, dan tombol Monev", () => {
  const text = reminderText("20:00", { date: "2026-12-16", has_attendance: false });
  assert.match(text, /Pengingat Absensi/);
  assert.match(text, /Rabu, 16 Desember 2026/);
  assert.match(text, /20:00 WIB/);
  assert.match(text, /Masih ada waktu/);
  assert.match(text, /belum tercatat/);
  assert.match(text, /\/absen/);
  assert.match(text, /\/ai catatan/);
  assert.match(text, /batas <b>23:59 WIB<\/b>/);
  assert.equal(monevButton().inline_keyboard[0][0].url, `${DEFAULT_APP_BASE}/dashboard/riwayat?action=today`);
  assert.equal(monevButton().inline_keyboard[0][0].text, "📝 Buka Monev");
});

test("aiPreviewText menampilkan tiga kolom dan instruksi aksi", () => {
  const text = aiPreviewText(
    {
      activity: "<aktivitas>",
      lesson: "pelajaran",
      obstacle: "kendala",
    },
    { model: "deepseek-v4.1-flash", date: "2026-12-17" },
  );
  assert.match(text, /Pratinjau Logbook AI/);
  assert.match(text, /Kamis, 17 Desember 2026/);
  assert.match(text, /deepseek-v4\.1-flash/);
  assert.match(text, /&lt;aktivitas&gt;/);
  assert.match(text, /1 · Uraian/);
  assert.match(text, /2 · Pembelajaran/);
  assert.match(text, /3 · Kendala/);
  assert.match(text, /\/kirim/);
  assert.match(text, /\/batal/);
});

test("statusText menampilkan status libur/off-day dan belum tercatat", () => {
  const text = statusText({
    date: "2026-12-16",
    is_holiday: true,
    is_scheduled_off_day: true,
  });
  assert.match(text, /Status Hari Ini/);
  assert.match(text, /Libur \/ off-day/);
  assert.match(text, /Tidak perlu isi laporan/);

  const pending = statusText({ date: "2026-12-16" });
  assert.match(pending, /Belum tercatat/);
  assert.match(pending, /\/absen/);
  assert.match(pending, /\/ai catatan/);
});

test("pesan hasil absen dan dry-run", () => {
  const ok = absenOkText({ date: "2026-12-16" });
  assert.match(ok, /Absensi terkirim/);
  assert.match(ok, /Rabu, 16 Desember 2026/);

  const previewText = "x".repeat(1200);
  const dry = dryRunText({
    date: "2026-12-16",
    payload: {
      activity_log: previewText,
      lesson_learned: "pelajaran",
      obstacles: "kendala",
    },
  });
  assert.match(dry, /Mode uji/);
  assert.match(dry, /1200 kar\./);
  assert.match(dry, /x{1000}…/);
  assert.ok(!dry.includes("x".repeat(1001)));

  assert.match(absenAlreadyText({ date: "2026-12-16" }), /Sudah tercatat/);
  assert.match(holidayText({ date: "2026-12-16" }), /Libur \/ off-day/);
});
