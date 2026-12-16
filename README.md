# Bot Absensi MagangHub Monev + Reminder Telegram

Bot ini menjalankan dua hal dari **GitHub Actions** (tanpa server/VPS):

1. **Reminder** ke Telegram setiap **16:00, 17:00, 19:00, 20:00, 21:00 WIB**.
2. **Input absensi lewat Telegram** dengan perintah `/absen` (dan cek `/status`),
   tersedia **24 jam**, lalu dikirim ke Monev memakai API yang sama dengan
   website.

Pemicunya **Cloudflare Worker** (gratis), bukan cron GitHub Actions. Cron
GitHub di repo ini tidak pernah berjalan (0 run otomatis selama >22 jam).
Worker memanggil `workflow_dispatch` tiap 2 menit untuk perintah, dan tepat
pada jam pengingat. Setup ada di
[bagian 4](#4-pasang-cloudflare-worker-pemicu).

Reminder otomatis **dilewati** kalau hari itu libur/off-day atau kamu sudah
absen. Jadi kamu tidak dibanjiri pesan kalau sudah selesai lebih awal.

> **Penting:** ini bukan API resmi. Bot memakai endpoint yang dipakai website
> Monev. Kalau Kemnaker mengubah API, bot bisa berhenti bekerja. Selalu cek
> hasilnya di website Monev. Jangan gunakan bot untuk memalsukan laporan,
> kehadiran, atau lokasi.

**Isi:** [Arsitektur](#arsitektur) · [Persiapan](#yang-perlu-disiapkan) ·
[1. Bot Telegram](#1-buat-bot-telegram) ·
[2. Repo GitHub](#2-siapkan-repository-github) · [3. Secrets](#3-isi-secrets) ·
[4. Cloudflare Worker](#4-pasang-cloudflare-worker-pemicu) ·
[5. Tes](#5-tes-bertahap-wajib) · [6. Pakai](#6-cara-pakai-sehari-hari) ·
[7. Jadwal](#7-jadwal-dan-cara-kerja) · [8. Troubleshooting](#8-troubleshooting) ·
[9. Keamanan](#9-keamanan-dan-batasan) ·
[10. Tes lokal](#10-struktur-file-dan-tes-lokal) ·
[11. Endpoint](#11-endpoint-yang-dipakai-transparansi) · [Checklist](#checklist-cepat)

---

## Arsitektur

```
Telegram  ──►  GitHub Actions  ──►  API Monev  ──►  SSO SIAPkerja
   ▲                 ▲
   │                 │ workflow_dispatch (tiap 2 menit / jam reminder)
   │          Cloudflare Worker (cron tiap menit)
   └──────────  balasan sukses/gagal  ──────────┘
```

- **Cloudflare Worker** adalah pemicu: satu cron `* * * * *`, lalu Worker
  memutuskan memicu `bot.yml` (poll) atau `reminder.yml` (slot).
- **Reminder** dipicu tepat pada 16:00, 17:00, 19:00, 20:00, 21:00 WIB.
- **Bot** mengecek pesan Telegram tiap 2 menit, **24 jam sehari**. Login ke
  Monev hanya dilakukan kalau ada `/absen` atau `/status`, jadi SSO tidak
  dibanjiri login saat tidak ada perintah.
- Tidak ada database. Status "sudah absen" dibaca langsung dari Monev.

---

## Yang perlu disiapkan

- Akun GitHub (gratis). Kalau belum punya: daftar di
  `https://github.com/signup`.
- Akun Cloudflare (gratis). Kalau belum punya: daftar di
  `https://dash.cloudflare.com/sign-up`. Tidak perlu domain dan tidak perlu
  kartu kredit.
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
   - Atau jalankan lokal: `node monev_bot.js get-chat-id`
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
24 jam (repo private dibatasi 2.000 menit/bulan; lihat bagian 7). Jangan
pernah men-commit `.env` atau kredensial; GitHub Secrets tetap aman meski repo
public. Buat repo baru, misalnya `monev-absensi-bot`, lalu upload semua file
ini dengan struktur:

> Kalau kamu mengunduh `monev-absensi-bot.zip`, **ekstrak dulu**. Yang
> di-upload adalah isi foldernya (`.github/`, `monev_bot.js`, dst.), bukan
> file zip-nya.

```
.
├── .github/
│   └── workflows/
│       ├── reminder.yml
│       └── bot.yml
├── cloudflare-worker/
│   ├── worker.js
│   ├── worker.test.mjs
│   └── README.md
├── lib/
│   ├── config.js
│   ├── errors.js
│   ├── format.js
│   ├── http.js
│   ├── monev.js
│   ├── telegram.js
│   └── commands.js
├── test/
│   ├── format.test.js
│   ├── http.test.js
│   ├── monev.test.js
│   ├── monev-mock.js
│   └── telegram-commands.test.js
├── package.json
├── wrangler.toml
├── monev_bot.js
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

> **Penting:** Worker memicu workflow di branch **`main`**. Pastikan folder
> `.github/workflows/` dan semua file ada di branch `main`, bukan hanya di
> branch lain.

**Jangan** menaruh password/token di file `.env` yang di-commit, di README,
atau di chat. GitHub Secrets terenkripsi dan tidak muncul di log.

---

## 4. Pasang Cloudflare Worker (pemicu)

Tanpa langkah ini tidak ada yang memicu bot, karena cron GitHub Actions di
repo ini tidak berjalan. Worker gratis, hanya butuh **satu** cron tiap menit.
Panduan lengkap + troubleshooting: [`cloudflare-worker/README.md`](cloudflare-worker/README.md).

### 4a. Buat token GitHub

1. Buka `https://github.com/settings/tokens?type=beta`
   (**Settings → Developer settings → Personal access tokens → Fine-grained
   tokens**).
2. **Generate new token**, isi:
   - **Token name:** `monev-worker-dispatch`
   - **Expiration:** 90 days
   - **Resource owner:** `suryaagung-Z`
   - **Repository access:** *Only select repositories* → `monev-absensi-bot`
   - **Repository permissions → Actions:** `Read and write`
3. **Generate token**, salin `github_pat_...` (hanya ditampilkan sekali).
   Jangan tempel di chat, README, atau commit.

### 4b. Hubungkan repo (Workers Builds)

1. Buka `https://dash.cloudflare.com` → **Workers & Pages** → **Create**.
2. Pilih **Workers** → **Connect to Git** → **Connect GitHub**, izinkan
   Cloudflare GitHub App, pilih repo `monev-absensi-bot`.
3. Isi:

   | Kolom | Nilai |
   |---|---|
   | Project name | `monev-absensi-bot` |
   | Production branch | `main` |
   | Build command | `npm install` |
   | Deploy command | `npm run deploy` |
   | Preview command | `npx wrangler versions upload` |
   | Enable Preview Build | **off** |
   | Protect with Cloudflare Access | **off** |

   `Project name` harus **sama** dengan `name` di `wrangler.toml`
   (saat ini `monev-absensi-bot`). `wrangler.toml` dan `package.json` ada di
   root repo, jadi **Root directory tidak perlu diisi**.

4. **Deploy** dan tunggu sampai **“Deployed monev-absensi-bot”**.

Setiap push ke `main` otomatis men-deploy ulang Worker.

### 4c. Simpan token sebagai secret

Worker → **Settings** → **Variables and Secrets** → **Add**:

| Kolom | Isi |
|---|---|
| Type | `Secret` |
| Name | `GITHUB_TOKEN` |
| Value | token `github_pat_...` dari 4a |

Lalu **Save and deploy**. Secret tidak bisa dibaca lagi setelah disimpan.

### 4d. Pastikan cron aktif

Cron `* * * * *` sudah ada di `cloudflare-worker/wrangler.toml`, jadi ikut
dibuat saat deploy. Cek di Worker → **Settings** → **Triggers** →
**Cron Triggers**: harus ada satu baris `* * * * *`.

Kalau belum ada, tambahkan manual. Cukup satu trigger; Worker sendiri yang
menghitung WIB dan memilih poll atau reminder.

### 4e. Verifikasi

Buka `https://monev-absensi-bot.<subdomain>.workers.dev/health`. Hasil yang
diharapkan:

```json
{
  "ok": true,
  "wib": "08:45",
  "poll_every_minutes": 2,
  "reminder_slots": ["16:00", "17:00", "19:00", "20:00", "21:00"],
  "github_token_configured": true,
  "github_token_ok": true
}
```

- `github_token_configured: false` → secret belum tersimpan / namanya salah.
- `github_token_ok: false` → token salah, kedaluwarsa, atau izinnya kurang.

Lalu tunggu 1–3 menit dan buka tab **Actions**: harus muncul run
**Bot Absensi Telegram** dengan event `workflow_dispatch`.

---

## 5. Tes bertahap (wajib)

Buka tab **Actions**. Jalankan berurutan:

### 5a. Tes login Monev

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
`node monev_bot.js test-login --debug` secara lokal.

### 5b. Tes pesan Telegram

1. Workflow yang sama → **Run workflow** → mode **test-telegram**.
2. Cek Telegram; harus masuk pesan “Tes bot berhasil.”

### 5c. Tes reminder

1. Buka workflow **Reminder Absensi** → **Run workflow**.
2. Pilih slot (`16:00`, `17:00`, `19:00`, `20:00`, atau `21:00`), centang
   **force** (agar tetap kirim meski sudah absen).
3. Cek Telegram.

### 5d. Tes `/status`

1. Kirim `/status` ke bot.
2. Tunggu maksimal ±2–3 menit (Worker memicu `poll` tiap 2 menit), atau
   jalankan **Bot Absensi Telegram** → mode **poll** untuk tes langsung.
3. Bot membalas status hari ini.

### 5e. Tes `/absen` (aman, tanpa mengirim)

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

### 5f. Urutan pengiriman pertama (saat benar-benar siap)

1. Kirim `/status`; pastikan hari ini **belum tercatat**.
2. Kirim `/absen` dengan laporan asli (min. 100 karakter per kolom).
3. Jalankan mode **poll-dry-run**; periksa tanggal, status, dan pratinjau.
4. **Kirim ulang** `/absen` karena pesan dry-run sudah diproses.
5. Jalankan mode **poll**; tunggu balasan “Absensi berhasil dikirim.”
6. Buka Monev → Riwayat hari ini dan pastikan datanya muncul.
7. Kalau muncul error, **cek Monev dulu** sebelum mengirim ulang, supaya tidak
   dobel.

---

## 6. Cara pakai sehari-hari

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
- Bot memeriksa pesan Telegram **24 jam** setiap 2 menit. `/status` dan
  `/absen` bisa dikirim kapan saja.
- Untuk `/absen`, kirim sebelum **23:45 WIB** agar tidak melewati tengah
  malam. Pesan yang baru diproses setelah tengah malam akan ditolak dengan
  pesan “Pesan ini bukan untuk hari ini” — ini sengaja, supaya tidak salah
  tanggal.

---

## 7. Jadwal dan cara kerja

Cron Cloudflare memakai **UTC** (`* * * * *`), tetapi Worker menggeser waktu ke
WIB (UTC+7) sebelum memutuskan aksi. Tidak ada DST.

| Waktu WIB | Yang dipicu |
|---|---|
| 16:00, 17:00, 19:00, 20:00, 21:00 | `reminder.yml` dengan slot sesuai jam |
| Menit genap lainnya, 24 jam | `bot.yml` mode `poll` |

- Poll tiap **2 menit** → `/status` dan `/absen` biasanya dibalas dalam
  2–3 menit (termasuk antrean GitHub). Ubah `POLL_EVERY_MINUTES` di
  `cloudflare-worker/worker.js` kalau mau lain.
- Cron Cloudflare **tidak dijamin tepat detik**; reminder biasanya masuk
  beberapa detik sampai ~1 menit setelah jamnya.
- Kuota Cloudflare gratis: 100.000 request/hari. Cron tiap menit = 1.440
  request/hari, jauh di bawah batas.
- Repo **public**: menit GitHub Actions untuk runner standar gratis, jadi
  polling 24 jam tidak memakai kuota. Kode dan log bisa dilihat publik, tetapi
  GitHub Secrets dan `.env` tidak ikut terlihat (`.env` ada di `.gitignore`).
- Repo **private** dibatasi 2.000 menit/bulan. Poll tiap 2 menit (±720
  run/hari, ±30 detik/run) sudah ±10.800 menit/bulan. Untuk private, ubah
  `POLL_EVERY_MINUTES` menjadi `15` atau `30`, atau pakai repo public.
- Reminder otomatis berhenti kalau sudah absen (bisa diubah lewat
  `SKIP_IF_DONE=false`), libur, atau off-day. Untuk memaksa kirim sekali,
  jalankan manual dengan `force`.
- Kalau login ke Monev gagal, reminder tetap dikirim dengan status "belum bisa
  dicek otomatis" (fail-open), supaya kamu tidak lupa. Cek manual di Monev.
- Poll dan reminder memakai grup `concurrency` terpisah, jadi reminder tidak
  mengantre di belakang poll.
- Jangan menjalankan `node monev_bot.js poll` lokal saat Worker aktif;
  Telegram bisa membalas `409 Conflict`.

---

## 8. Troubleshooting

| Gejala | Kemungkinan | Solusi |
|---|---|---|
| `Secret/env ... belum diisi` | Secret belum dibuat atau namanya salah | Buat secret persis sesuai tabel; cek ejaan nama |
| `Login SIAPkerja ditolak: ...` | Username/password salah | Coba login manual di `https://account.kemnaker.go.id`; gunakan NIK/email/HP yang benar |
| `chat not found` / `bot can't initiate conversation` | Chat ID salah atau bot belum di-`/start` | Kirim `/start` ke bot, lalu ambil Chat ID ulang |
| `Tanggal server ... berbeda` | Zona waktu server dan WIB tidak sama | Coba lagi di jam normal; kalau tetap, isi manual di Monev |
| `HTTP 403` / `HTTP 503` / halaman “Just a moment” | WAF/Cloudflare memblokir IP GitHub | Coba run ulang; kalau terus, jalankan bot dari VPS/self-hosted runner |
| `tidak ada redirect OAuth` | Consent OAuth belum pernah disetujui | Login manual sekali ke Monev di browser, setujui akses, lalu run ulang |
| `Tidak bisa menyelesaikan OAuth SSO (...)` | Alur consent/OTP berubah, atau halaman SSO bukan JSON | Jalankan lokal `node monev_bot.js test-login --debug`; kirim baris `[debug]` yang relevan (tanpa nilai rahasia) |
| Diminta OTP/2FA | Akun memakai verifikasi tambahan | Bot HTTP tidak bisa melewati OTP. Gunakan self-hosted runner dengan browser persisten, atau isi manual |
| Bot diam saja | Worker belum memicu / token atau chat ID salah | Buka `/health` Worker; cek tab Actions ada run `workflow_dispatch`; cek secrets |
| `409 Conflict` saat poll | Ada webhook Telegram aktif | Buka `https://api.telegram.org/bot<TOKEN>/getWebhookInfo`; kalau ada, `deleteWebhook` |
| Workflow tidak jalan sesuai jam | Trigger Worker belum aktif / cron belum tersimpan | Cek **Triggers → Cron Triggers** berisi `* * * * *`; lihat log Worker |
| Reminder/tombol berhenti tiba-tiba | Token GitHub Worker kedaluwarsa (default 90 hari) | Buat token baru, ganti secret `GITHUB_TOKEN`; `/health` akan menunjukkan `github_token_ok: false` |
| `Pesan ini bukan untuk hari ini` | Pesan diproses setelah tengah malam | Kirim ulang sebelum 23:45 |
| `Pesan ini sudah terlalu lama` | Pesan tertunda lama (mis. Actions sedang delay) | Kirim ulang `/absen`; bot poll 24 jam tiap 2 menit |
| `Hari ini libur / off-day` | Server menganggap hari libur | Kalau kamu tetap magang, ubah `SKIP_WEEKEND` atau isi manual di website |
| Absensi gagal karena lokasi | Monev mewajibkan GPS | Bot tidak memalsukan lokasi. Isi lewat HP/website |
| Laporan sudah ada tetapi perlu revisi | Bot tidak mengedit laporan | Buka Monev → Riwayat → perbaiki |
| API berubah | Endpoint tidak lagi cocok | Cek error, sesuaikan `lib/monev.js` |
| `/health` → `github_token_ok: false` | Token salah/kedaluwarsa/izin kurang | Buat fine-grained PAT baru: repo ini + `Actions: Read and write` |
| Reminder dobel | Ada 2 cron trigger atau 2 Worker | Sisakan satu trigger dan satu Worker |

Kalau perlu debug, log Actions menampilkan pesan error tanpa password dan
tanpa isi laporan.

---

## 9. Keamanan dan batasan

- **Gunakan repo public** agar polling 24 jam gratis, atau repo private kalau
  kuota menit cukup. Password SIAPkerja disimpan di GitHub Secrets, bukan di
  kode; `.env` ada di `.gitignore` dan tidak pernah ikut ter-commit.
- Token GitHub untuk Worker adalah **fine-grained PAT** yang hanya bisa
  memicu Actions di repo ini. Simpan sebagai Secret Cloudflare; jangan pernah
  di-commit. Ganti sebelum kedaluwarsa (default 90 hari).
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

## 10. Struktur file dan tes lokal

```
monev_bot.js          # entry point CLI (Node.js 20+)
lib/                  # modul: config, HTTP+cookie, login Monev, Telegram, format, perintah
test/                 # tes unit/integrasi dengan mock fetch
cloudflare-worker/    # pemicu cron (Worker + dokumentasi)
.github/workflows/
  reminder.yml        # dipicu Worker 5x sehari
  bot.yml             # polling Telegram + tes manual
.env.example          # contoh variabel lokal
```

Tidak ada dependency runtime (memakai `fetch` bawaan Node.js 20+). Tes lokal:

```bash
cp .env.example .env
# edit .env, isi kredensial (jangan kirim isinya ke chat)
node monev_bot.js test-login --debug
node monev_bot.js send-test
node monev_bot.js get-chat-id
node monev_bot.js status
node monev_bot.js poll
npm test
```

Script otomatis membaca `.env` di folder yang sama dengan `monev_bot.js`;
kamu tidak perlu `source .env`. Variabel environment yang sudah ada tidak
ditimpa. Semua perintah juga tersedia lewat `npm run reminder`, `npm run poll`,
`npm run status`, `npm run test-login`, `npm run send-test`, dan
`npm run get-chat-id`.

`--debug` hanya mencetak **alur** OAuth: status HTTP, host/path, nama parameter,
dan ada/tidaknya token. Nilai `code`, `state`, password, token, cookie, dan isi
laporan tidak pernah dicetak.

Jangan commit `.env`. File itu sudah masuk `.gitignore`.

---

## 11. Endpoint yang dipakai (transparansi)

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
- [ ] 4 secrets Actions diisi.
- [ ] Fine-grained PAT dibuat (repo ini, `Actions: Read and write`).
- [ ] Worker `monev-absensi-bot` deploy + secret `GITHUB_TOKEN` + cron
      `* * * * *`.
- [ ] `/health` Worker: `github_token_configured` dan `github_token_ok` = true.
- [ ] Tab Actions muncul run `workflow_dispatch` dalam ±3 menit.
- [ ] `test-login` hijau.
- [ ] `test-telegram` masuk.
- [ ] Reminder manual masuk.
- [ ] `/status` dibalas dalam ±3 menit.
- [ ] `/absen` mode `poll-dry-run` menampilkan pratinjau.
- [ ] `/absen` sungguhan berhasil dan muncul di Monev.
- [ ] Reminder otomatis masuk di jam berikutnya (16/17/19/20/21 WIB).
