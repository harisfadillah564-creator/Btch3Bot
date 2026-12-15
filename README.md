# Bot Absensi MagangHub Monev + Reminder Telegram

Bot ini menjalankan dua hal dari **GitHub Actions** (tanpa server/VPS):

1. **Reminder** ke Telegram setiap **16:00, 17:00, 19:00, 20:00, 21:00 WIB**.
2. **Input absensi lewat Telegram** dengan perintah `/absen` (dan cek `/status`),
   tersedia **24 jam**, lalu dikirim ke Monev memakai API yang sama dengan
   website.

Reminder otomatis **dilewati** kalau hari itu libur/off-day atau kamu sudah
absen. Jadi kamu tidak dibanjiri pesan kalau sudah selesai lebih awal.

> **Penting:** ini bukan API resmi. Bot memakai endpoint yang dipakai website
> Monev. Kalau Kemnaker mengubah API, bot bisa berhenti bekerja. Selalu cek
> hasilnya di website Monev. Jangan gunakan bot untuk memalsukan laporan,
> kehadiran, atau lokasi.

**Isi:** [Arsitektur](#arsitektur) · [Persiapan](#yang-perlu-disiapkan) ·
[1. Bot Telegram](#1-buat-bot-telegram) ·
[2. Repo GitHub](#2-siapkan-repository-github) · [3. Secrets](#3-isi-secrets) ·
[4. Tes](#4-tes-bertahap-wajib) · [5. Pakai](#5-cara-pakai-sehari-hari) ·
[6. Jadwal](#6-jadwal-dan-cara-kerja) · [7. Troubleshooting](#7-troubleshooting) ·
[8. Keamanan](#8-keamanan-dan-batasan) ·
[9. Tes lokal](#9-struktur-file-dan-tes-lokal) ·
[10. Endpoint](#10-endpoint-yang-dipakai) · [Checklist](#checklist-cepat)

---

## Arsitektur

```
Telegram  ──►  GitHub Actions (cron)  ──►  API Monev  ──►  SSO SIAPkerja
   ▲                    │
   │                    └─ login, cek /users/me/home, POST absensi
   └──────────── balasan sukses/gagal ────────────────────┘
```

- **Reminder** dijalankan 5 cron terpisah.
- **Bot** mengecek pesan Telegram tiap 5 menit, **24 jam sehari**. Login ke
  Monev hanya dilakukan kalau ada `/absen` atau `/status`, jadi SSO tidak
  dibanjiri login saat tidak ada perintah.
- Tidak ada database. Status "sudah absen" dibaca langsung dari Monev.

---

## Yang perlu disiapkan

- Akun GitHub (gratis). Kalau belum punya: daftar di
  `https://github.com/signup`.
- Akun Telegram (HP/desktop).
- Akun MagangHub/SIAPkerja yang biasa kamu pakai di Monev.
- Password SIAPkerja. **Jangan kirim password ke chat mana pun.**
- Waktu setup ±30–45 menit.

---

## 1. Buat bot Telegram

1. Buka Telegram, cari **@BotFather**.
2. Kirim `/newbot`, ikuti instruksi:
   - Nama bot: bebas, misalnya `Absen Monev Saya`.
   - Username: harus berakhiran `bot`, misalnya `absenmonev_bot`.
3. BotFather memberi **token** seperti:
   `123456789:AAH...` — simpan, ini secret.
4. Buka bot barumu, tekan **Start** / kirim `/start`.
5. Ambil **Chat ID** dengan salah satu cara:
   - Buka di browser:
     `https://api.telegram.org/bot<TOKEN>/getUpdates`
     Cari `"chat":{"id":123456789,...}`.
   - Atau kirim pesan ke **@userinfobot**; untuk chat pribadi, User ID =
     Chat ID.
   - Atau jalankan lokal: `python monev_bot.py get-chat-id`
     (butuh `TELEGRAM_BOT_TOKEN` di environment).
   - Atau setelah repo dibuat: workflow **Bot Absensi Telegram** →
     **Run workflow** → mode **get-chat-id**.

Contoh hasil `getUpdates`:

```json
"chat": {
  "id": 123456789,
  "first_name": "Nama",
  "type": "private"
}
```

`123456789` itulah `TELEGRAM_CHAT_ID`.

> Jangan pernah membagikan token bot. Kalau bocor, revoke lewat BotFather
> (`/revoke`) dan buat token baru.

---

## 2. Siapkan repository GitHub

Disarankan **public repository** agar menit GitHub Actions gratis untuk polling
24 jam (repo private dibatasi 2.000 menit/bulan; lihat bagian 6). Jangan
pernah men-commit `.env` atau kredensial; GitHub Secrets tetap aman meski repo
public. Buat repo baru, misalnya `monev-absensi-bot`, lalu upload semua file
ini dengan struktur:

> Kalau kamu mengunduh `monev-absensi-bot.zip`, **ekstrak dulu**. Yang
> di-upload adalah isi foldernya (`.github/`, `monev_bot.py`, dst.), bukan
> file zip-nya.

```
.
├── .github/
│   └── workflows/
│       ├── reminder.yml
│       └── bot.yml
├── monev_bot.py
├── requirements.txt
├── .gitignore
├── .env.example
└── README.md
```

Pastikan folder `.github/workflows/` ada di root repo. Kalau lewat web GitHub:
**Add file → Upload files**, drag semua file/folder, lalu **Commit changes**.

Alternatif lewat terminal:

```bash
git init
git add .
git commit -m "Bot absensi MagangHub"
git branch -M main
git remote add origin https://github.com/USERNAME/monev-absensi-bot.git
git push -u origin main
```

Kalau muncul peringatan, aktifkan **Actions** di tab Actions.

---

## 3. Isi Secrets

Buka repo → **Settings → Secrets and variables → Actions → New repository
secret**. Tambahkan:

| Nama | Isi | Wajib |
|---|---|---|
| `MONEV_USERNAME` | NIK / email / no. HP untuk login SIAPkerja | Ya, untuk `/absen` + cek status |
| `MONEV_PASSWORD` | Password SIAPkerja | Ya, untuk `/absen` + cek status |
| `TELEGRAM_BOT_TOKEN` | Token dari BotFather | Ya |
| `TELEGRAM_CHAT_ID` | Chat ID angka dari langkah 1 | Ya |
| `TELEGRAM_ALLOWED_USER_ID` | User ID Telegram kamu (opsional, pengaman tambahan) | Tidak |

Opsional, buat **repository variable** (tab **Variables**):

| Nama | Nilai | Arti |
|---|---|---|
| `SKIP_WEEKEND` | `true` / `false` | Default `true`: reminder tidak dikirim Sabtu/Minggu. Set `false` kalau kamu magang di weekend. |
| `SKIP_IF_DONE` | `true` / `false` | Default `true`: reminder berhenti setelah absensi hari itu tercatat. Set `false` kalau mau tetap menerima kelima reminder. |

> **Penting:** workflow `schedule` hanya berjalan dari **branch default**
> (biasanya `main`). Pastikan folder `.github/workflows/` dan semua file ada
> di branch default, bukan hanya di branch lain.

**Jangan** menaruh password/token di file `.env` yang di-commit, di README,
atau di chat. GitHub Secrets terenkripsi dan tidak muncul di log.

---

## 4. Tes bertahap (wajib)

Buka tab **Actions**. Jalankan berurutan:

### 4a. Tes login Monev

1. Pilih workflow **Bot Absensi Telegram** → **Run workflow**.
2. Mode: **test-login** → **Run**.
3. Buka run, cek log. Kalau berhasil akan muncul:

```
✅ Login Monev berhasil.
{
  "user": {...},
  "home": {
    "date": "2026-12-15",
    "has_attendance": false,
    "is_holiday": false,
    "is_scheduled_off_day": false
  }
}
```

Kalau gagal, lihat bagian **Troubleshooting**. Jangan lanjut sebelum tes ini
hijau. Untuk melihat langkah OAuth yang gagal, pilih mode
**test-login-debug** (lognya tidak memuat password/token), atau jalankan
`python monev_bot.py test-login --debug` secara lokal.

### 4b. Tes pesan Telegram

1. Workflow yang sama → **Run workflow** → mode **test-telegram**.
2. Cek Telegram; harus masuk pesan “Tes bot berhasil.”

### 4c. Tes reminder

1. Buka workflow **Reminder Absensi** → **Run workflow**.
2. Pilih slot (`16:00`, `17:00`, `19:00`, `20:00`, atau `21:00`), centang
   **force** (agar tetap kirim meski sudah absen).
3. Cek Telegram.

### 4d. Tes `/status`

1. Kirim `/status` ke bot.
2. Jalankan **Bot Absensi Telegram** → mode **poll** (atau tunggu jadwal
   berikutnya, maksimal ±5–20 menit).
3. Bot membalas status hari ini.

### 4e. Tes `/absen` (aman, tanpa mengirim)

Kirim satu pesan (boleh multi-baris):

```
/absen
Uraian: Hari ini saya mengerjakan ...
Pembelajaran: Saya mempelajari ...
Kendala: Kendala yang saya hadapi ...
```

Setiap kolom **minimal 100 karakter**. Lalu jalankan **Bot Absensi Telegram**
→ mode **poll-dry-run**.

Bot akan membalas:

```
🧪 MODE UJI — laporan TIDAK dikirim.
```

beserta tanggal, status, dan pratinjau isi laporan. Tidak ada request `POST`
ke Monev pada mode ini. Periksa tanggal dan isinya.

Pesan uji itu **sudah diproses** oleh bot. Kalau pratinjau sudah benar dan
kamu siap mengirim laporan **asli**, **kirim ulang** `/absen` dengan isi yang
sama, lalu jalankan mode **poll** (tanpa `dry-run`). Bot membalas “Absensi
berhasil dikirim” dan data muncul di Monev.

> Untuk pengiriman pertama, gunakan laporan yang benar-benar kamu kerjakan.
> Jangan mengirim data palsu. Kalau Monev menolak karena lokasi/GPS, isi lewat
> HP/website; bot tidak memalsukan lokasi.

### 4f. Urutan pengiriman pertama (saat benar-benar siap)

1. Kirim `/status`; pastikan hari ini **belum tercatat**.
2. Kirim `/absen` dengan laporan asli (min. 100 karakter per kolom).
3. Jalankan mode **poll-dry-run**; periksa tanggal, status, dan pratinjau.
4. **Kirim ulang** `/absen` karena pesan dry-run sudah diproses.
5. Jalankan mode **poll**; tunggu balasan “Absensi berhasil dikirim.”
6. Buka Monev → Riwayat hari ini dan pastikan datanya muncul.
7. Kalau muncul error, **cek Monev dulu** sebelum mengirim ulang, supaya tidak
   dobel.

---

## 5. Cara pakai sehari-hari

### Kirim absensi

```
/absen
Uraian: <min. 100 karakter>
Pembelajaran: <min. 100 karakter>
Kendala: <min. 100 karakter>
```

- Harus satu pesan; boleh multi-baris.
- Bisa juga satu baris dengan pemisah `|`:
  `/absen Uraian: ... | Pembelajaran: ... | Kendala: ...`
- Bot memvalidasi panjang tiap kolom. Kalau kurang, bot membalas jumlah
  karakter dan kamu tinggal kirim ulang.
- Kalau hari itu sudah tercatat, bot **tidak** mengirim ulang. Untuk revisi,
  buka website Monev.
- Bot hanya mengirim status **Hadir (PRESENT)**. Untuk izin/sakit/tidak hadir,
  gunakan website.

### Perintah lain

| Perintah | Fungsi |
|---|---|
| `/status` | Cek sudah/belum absen hari ini |
| `/help` | Bantuan dan format |
| `/id` | Lihat Chat ID/User ID |
| `/absen` | Kirim laporan hari ini |

### Batas waktu

- Batas pengisian di Monev: **23:59 WIB**.
- Bot memeriksa pesan Telegram **24 jam** setiap 5 menit. `/status` dan
  `/absen` bisa dikirim kapan saja.
- Untuk `/absen`, kirim sebelum **23:45 WIB** agar tidak melewati tengah
  malam. Pesan yang baru diproses setelah tengah malam akan ditolak dengan
  pesan “Pesan ini bukan untuk hari ini” — ini sengaja, supaya tidak salah
  tanggal.

---

## 6. Jadwal dan cara kerja

GitHub Actions memakai **UTC**, bukan WIB. WIB = UTC+7 dan tidak ada DST.

| WIB | UTC | Cron di `reminder.yml` |
|---|---|---|
| 16:00 | 09:00 | `0 9 * * *` |
| 17:00 | 10:00 | `0 10 * * *` |
| 19:00 | 12:00 | `0 12 * * *` |
| 20:00 | 13:00 | `0 13 * * *` |
| 21:00 | 14:00 | `0 14 * * *` |

Bot polling: `*/5 * * * *` = setiap 5 menit, 24 jam sehari. Ini interval
tercepat yang didukung `schedule` GitHub Actions (minimum resmi 5 menit).
Karena GitHub bisa terlambat, balasan bot tidak real-time; biasanya beberapa
menit, tapi bisa sampai ±20 menit saat antrean ramai.

**Hal yang perlu diketahui:**

- GitHub Actions **tidak menjamin tepat waktu**. Saat ramai, cron bisa
  terlambat 5–20 menit. Kalau butuh tepat detik, gunakan VPS/layanan
  always-on dengan webhook Telegram—di luar cakupan GitHub Actions.
- Reminder otomatis berhenti kalau sudah absen (bisa diubah lewat
  `SKIP_IF_DONE=false`), libur, atau off-day. Untuk memaksa kirim sekali,
  jalankan manual dengan `force`.
- Kalau login ke Monev gagal, reminder tetap dikirim dengan status “belum bisa
  dicek otomatis” (fail-open), supaya kamu tidak lupa. Cek manual di Monev.
- Workflow terjadwal **dinonaktifkan GitHub setelah 60 hari tanpa aktivitas
  commit**. Buat commit kecil setiap ±50 hari. Kalau sudah nonaktif,
  jalankan manual sekali untuk mengaktifkan lagi.
- Repo **public**: menit GitHub Actions untuk runner standar gratis, jadi
  polling 24 jam tiap 5 menit (288 run/hari) tidak memakai kuota. Kode dan
  log bisa dilihat publik, tetapi GitHub Secrets dan `.env` tidak ikut terlihat
  (`.env` ada di `.gitignore`).
- Repo **private** dibatasi kuota 2.000 menit/bulan. Polling 24 jam tiap 5
  menit (288 run/hari) + 5 reminder butuh ±8.790 menit/bulan, jauh melebihi
  kuota. Untuk private, longgarkan cron polling menjadi `*/30 * * * *`
  (48 run/hari, ±1.590 menit/bulan termasuk reminder).
- Kalau cron dan polling bertabrakan, `concurrency` membuat antrean, tidak
  berjalan bersamaan. Jangan menjalankan `poll` lokal saat workflow Actions
  sedang poll; Telegram bisa membalas `409 Conflict`.

---

## 7. Troubleshooting

| Gejala | Kemungkinan | Solusi |
|---|---|---|
| `Secret/env ... belum diisi` | Secret belum dibuat atau namanya salah | Buat secret persis sesuai tabel; cek ejaan nama |
| `Login SIAPkerja ditolak: ...` | Username/password salah | Coba login manual di `https://account.kemnaker.go.id`; gunakan NIK/email/HP yang benar |
| `chat not found` / `bot can't initiate conversation` | Chat ID salah atau bot belum di-`/start` | Kirim `/start` ke bot, lalu ambil Chat ID ulang |
| `Tanggal server ... berbeda` | Zona waktu server dan WIB tidak sama | Coba lagi di jam normal; kalau tetap, isi manual di Monev |
| `HTTP 403` / `HTTP 503` / halaman “Just a moment” | WAF/Cloudflare memblokir IP GitHub | Coba run ulang; kalau terus, jalankan bot dari VPS/self-hosted runner |
| `tidak ada redirect OAuth` | Consent OAuth belum pernah disetujui | Login manual sekali ke Monev di browser, setujui akses, lalu run ulang |
| `Tidak bisa menyelesaikan OAuth SSO (...)` | Alur consent/OTP berubah, atau halaman SSO bukan JSON | Jalankan lokal `python monev_bot.py test-login --debug`; kirim baris `[debug]` yang relevan (tanpa nilai rahasia) |
| Diminta OTP/2FA | Akun memakai verifikasi tambahan | Bot HTTP tidak bisa melewati OTP. Gunakan self-hosted runner dengan browser persisten, atau isi manual |
| Bot diam saja | Token/chat ID salah, atau belum `/start` | Cek secrets, kirim `/start`, jalankan mode `poll` manual |
| `409 Conflict` saat poll | Ada webhook Telegram aktif | Buka `https://api.telegram.org/bot<TOKEN>/getWebhookInfo`; kalau ada, `deleteWebhook` |
| Workflow tidak jalan sesuai jam | Cron UTC / GitHub delay | Cek tabel UTC; tunggu; jalankan manual untuk memastikan |
| Workflow mati setelah 2 bulan | GitHub menonaktifkan schedule karena repo tidak aktif | Jalankan manual, atau commit perubahan kecil |
| `Pesan ini bukan untuk hari ini` | Pesan diproses setelah tengah malam | Kirim ulang sebelum 23:45 |
| `Pesan ini sudah terlalu lama` | Pesan tertunda lama (mis. GitHub Actions sedang delay) | Kirim ulang `/absen`; bot poll 24 jam tiap 5 menit |
| `Hari ini libur / off-day` | Server menganggap hari libur | Kalau kamu tetap magang, ubah `SKIP_WEEKEND` atau isi manual di website |
| Absensi gagal karena lokasi | Monev mewajibkan GPS | Bot tidak memalsukan lokasi. Isi lewat HP/website |
| Laporan sudah ada tetapi perlu revisi | Bot tidak mengedit laporan | Buka Monev → Riwayat → perbaiki |
| API berubah | Endpoint tidak lagi cocok | Cek error, sesuaikan `monev_bot.py` |

Kalau perlu debug, log Actions menampilkan pesan error tanpa password dan
tanpa isi laporan.

---

## 8. Keamanan dan batasan

- **Gunakan repo public** agar polling 24 jam gratis, atau repo private kalau
  kuota menit cukup. Password SIAPkerja disimpan di GitHub Secrets, bukan di
  kode; `.env` ada di `.gitignore` dan tidak pernah ikut ter-commit.
- **Jangan kirim password/token ke chat.** Isi langsung di GitHub.
- Bot hanya menerima pesan dari `TELEGRAM_CHAT_ID` (dan
  `TELEGRAM_ALLOWED_USER_ID` kalau diisi).
- Script tidak mencetak password, token, atau isi laporan ke log.
- Bot login ulang setiap kali mengecek status. Kalau SSO mengirim notifikasi
  “login baru”, kamu akan menerimanya beberapa kali sehari. Jangan membuat
  polling terlalu sering atau menjalankan beberapa instance sekaligus agar
  tidak memicu rate limit.
- Kalau belum nyaman menyimpan password SIAPkerja, kosongkan
  `MONEV_USERNAME`/`MONEV_PASSWORD`: reminder tetap jalan (generik), tetapi
  `/absen` tidak bisa. Isi absensi manual di Monev.
- Ini memakai endpoint **tidak resmi**. Perubahan API, WAF, atau kebijakan
  akun bisa membuat bot berhenti. Tidak ada jaminan.
- Aktivitas otomatis bisa melanggar ketentuan platform. Risiko ditanggung
  pengguna. Isi laporan harus benar dan ditulis sendiri.
- Bot tidak mengirim koordinat GPS. Kalau Monev mewajibkan lokasi, gunakan
  website/HP.
- Bot tidak menangani izin, sakit, cuti, atau revisi laporan.

---

## 9. Struktur file dan tes lokal

```
monev_bot.py          # semua logika: login, API, Telegram, parsing
requirements.txt      # requests
reminder.yml          # cron 4x + manual
bot.yml               # polling Telegram + tes manual
.env.example          # contoh variabel lokal
```

Tes lokal:

```bash
python3 -m venv .venv
source .venv/bin/activate
pip install -r requirements.txt
cp .env.example .env
# edit .env, isi kredensial (jangan kirim isinya ke chat)
python monev_bot.py test-login --debug
python monev_bot.py send-test
python monev_bot.py get-chat-id
python monev_bot.py status
python monev_bot.py poll
```

Script otomatis membaca `.env` di folder yang sama dengan `monev_bot.py`;
kamu tidak perlu `source .env`. Variabel environment yang sudah ada tidak
ditimpa.

`--debug` hanya mencetak **alur** OAuth: status HTTP, host/path, nama parameter,
dan ada/tidaknya token. Nilai `code`, `state`, password, token, cookie, dan isi
laporan tidak pernah dicetak.

Jangan commit `.env`. File itu sudah masuk `.gitignore`.

---

## 10. Endpoint yang dipakai (transparansi)

| Tujuan | Request |
|---|---|
| Mulai login SSO | `GET https://monev-api.maganghub.kemnaker.go.id/api/v1/auth/login` |
| Login SIAPkerja | `POST https://account.kemnaker.go.id/auth/login` |
| Halaman consent (kalau diminta) | `GET https://account.kemnaker.go.id/auth?...` lalu `POST https://account.kemnaker.go.id/auth` |
| Tukar kode OAuth | `GET .../api/v1/auth/login/callback?code=...&state=...` |
| Cek status hari ini | `GET .../api/v1/users/me/home` |
| Kirim absensi + laporan | `POST .../api/v1/attendances/with-daily-log` |

Payload absensi yang dikirim:

```json
{
  "date": "2026-12-15",
  "status": "PRESENT",
  "activity_log": "…",
  "lesson_learned": "…",
  "obstacles": "…"
}
```

Kalau suatu saat domain API berubah, kamu bisa override tanpa mengedit kode:
set env `MONEV_API_BASE`, `MONEV_APP_BASE`, dan `MONEV_SSO_BASE` di workflow.

Field ini sama dengan tiga kolom di form Monev:

1. `activity_log` — Uraian aktivitas (min. 100 karakter)
2. `lesson_learned` — Pembelajaran yang diperoleh (min. 100 karakter)
3. `obstacles` — Kendala yang dialami (min. 100 karakter)

Catatan pengaman:

- Payload di atas sama dengan yang dibangun frontend Monev untuk
  `POST /attendances/with-daily-log`. Frontend hanya menambahkan
  `latitude`/`longitude` **jika** izin lokasi diberikan; bot sengaja tidak
  mengirim koordinat dan tidak memalsukan lokasi.
- Bot tidak mengirim `participant_id`; API menentukan peserta dari Bearer token.
- Sebelum POST, bot memeriksa `is_holiday`, `is_scheduled_off_day`,
  `has_attendance`, `has_daily_log`, dan memastikan tanggal server sama dengan
  tanggal WIB. Kalau salah satu tidak cocok, bot tidak mengirim.
- Mode `poll-dry-run` menjalankan semua validasi di atas **tanpa** POST, jadi
  kamu bisa memeriksa payload dan tanggal sebelum pengiriman pertama.

---

## Checklist cepat

- [ ] Bot Telegram dibuat, token disimpan.
- [ ] Chat ID didapat, bot sudah di-`/start`.
- [ ] Repo dibuat (public agar polling 24 jam gratis), semua file di-upload.
- [ ] 4 secrets diisi.
- [ ] `test-login` hijau.
- [ ] `test-telegram` masuk.
- [ ] Reminder manual masuk.
- [ ] `/status` dibalas.
- [ ] `/absen` mode `poll-dry-run` menampilkan pratinjau.
- [ ] `/absen` sungguhan berhasil dan muncul di Monev.
- [ ] Cek jadwal Actions besok.
