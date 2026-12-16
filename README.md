# Bot Absensi MagangHub Monev + Reminder Telegram

Bot ini sekarang dipisah menjadi **dua layanan independen**:

1. **API realtime (Node.js)** — menerima pesan Telegram lewat **webhook**,
   memproses `/absen` dan `/status` saat itu juga, lalu mengirim laporan ke
   Monev. Tidak memakai Cloudflare Worker dan tidak melakukan polling.
2. **Reminder (Cloudflare Worker + GitHub Actions)** — Worker hanya bangun
   **5 kali sehari** pada jam pengingat, lalu memicu workflow `reminder.yml`
   untuk mengirim pengingat ke Telegram.

Dengan pemisahan ini:

- Chat bot realtime tidak bergantung pada GitHub Actions maupun cron tiap menit.
- Worker tidak lagi berjalan tiap menit dan tidak lagi memicu `poll`.
- Reminder tetap berjalan otomatis pada **16:00, 17:00, 19:00, 20:00, 21:00
  WIB**.
- Reminder otomatis **dilewati** kalau hari itu libur/off-day atau kamu sudah
  absen. Jadi kamu tidak dibanjiri pesan kalau sudah selesai lebih awal.

> **Penting:** ini bukan API resmi. Bot memakai endpoint yang dipakai website
> Monev. Kalau Kemnaker mengubah API, bot bisa berhenti bekerja. Selalu cek
> hasilnya di website Monev. Jangan gunakan bot untuk memalsukan laporan,
> kehadiran, atau lokasi.

**Isi:** [Arsitektur](#arsitektur) · [Persiapan](#yang-perlu-disiapkan) ·
[1. Bot Telegram](#1-buat-bot-telegram) ·
[2. Repo GitHub](#2-siapkan-repository-github) ·
[3. Secrets](#3-isi-secrets-actions) ·
[4. API realtime](#4-deploy-api-realtime) ·
[5. Cloudflare Worker](#5-pasang-cloudflare-worker-reminder) ·
[6. Tes bertahap](#6-tes-bertahap-wajib) · [7. Pakai](#7-cara-pakai-sehari-hari) ·
[8. Jadwal](#8-jadwal-dan-cara-kerja) · [9. Troubleshooting](#9-troubleshooting) ·
[10. Keamanan](#10-keamanan-dan-batasan) ·
[11. Struktur & tes lokal](#11-struktur-file-dan-tes-lokal) ·
[12. Endpoint](#12-endpoint-yang-dipakai-transparansi) · [Checklist](#checklist-cepat)

---

## Arsitektur

```
Telegram ──webhook HTTPS──► API Node.js (api.js) ──► API Monev ──► SSO SIAPkerja
   ▲                            (login di-cache; balasan realtime)
   │
   └── reminder ── GitHub Actions (reminder.yml) ◄── Cloudflare Worker
                                                     (cron 5x sehari WIB)
```

- **API Node.js** (`api.js`) menerima `POST /telegram/webhook` dari Telegram.
  Proses berjalan terus di server/VPS/PaaS dan membalas `/status` maupun
  `/absen` dalam hitungan detik.
- **Cloudflare Worker** (`cloudflare-worker/worker.js`) hanya punya 5 cron
  harian (UTC): `09:00`, `10:00`, `12:00`, `13:00`, `14:00` = `16:00`, `17:00`,
  `19:00`, `20:00`, `21:00` WIB. Worker memanggil `workflow_dispatch`
  `reminder.yml` dengan slot sesuai jam.
- **GitHub Actions** hanya dipakai untuk reminder manual/otomatis dan tes
  manual (`test-login`, `test-telegram`, fallback `poll`).
- Tidak ada database. Status "sudah absen" dibaca langsung dari Monev.

---

## Yang perlu disiapkan

- Akun GitHub (gratis).
- Akun Cloudflare (gratis) untuk reminder.
- Akun Telegram (HP/desktop).
- Akun MagangHub/SIAPkerja yang biasa kamu pakai di Monev.
- Password SIAPkerja. **Jangan kirim password ke chat mana pun.**
- **Server untuk API realtime**: VPS kecil, atau PaaS (Railway/Render/Fly.io/
  Koyeb, dan sejenisnya) dengan **Node.js 20+** dan **HTTPS publik**.
  Telegram mewajibkan URL webhook HTTPS dengan sertifikat valid. Bisa juga
  server rumah + Cloudflare Tunnel/Caddy/Nginx.
- Akun Cloudflare: tidak perlu domain dan tidak perlu kartu kredit untuk
  Workers Builds.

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
     (butuh `TELEGRAM_BOT_TOKEN`; cara ini memakai `getUpdates`, jadi hanya
     bisa sebelum webhook terpasang atau setelah `delete-webhook`).
   - Kalau API sudah berjalan dan webhook sudah terpasang: kirim `/id` ke bot.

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

Repo bisa **public atau private**; reminder hanya berjalan beberapa kali sehari
sehingga kuota Actions tidak menjadi masalah. Jangan pernah men-commit `.env`
atau kredensial. Buat repo baru, misalnya `monev-absensi-bot`, lalu upload
semua file ini dengan struktur:

> Kalau kamu mengunduh `monev-absensi-bot.zip`, **ekstrak dulu**. Yang
> di-upload adalah isi foldernya (`.github/`, `api.js`, dst.), bukan file
> zip-nya.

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
│   ├── api-server.js
│   ├── bot-service.js
│   ├── commands.js
│   ├── config.js
│   ├── errors.js
│   ├── format.js
│   ├── http.js
│   ├── monev.js
│   └── telegram.js
├── test/
│   ├── api.test.js
│   ├── format.test.js
│   ├── http.test.js
│   ├── monev-mock.js
│   ├── monev.test.js
│   └── telegram-commands.test.js
├── api.js
├── monev_bot.js
├── package.json
├── wrangler.toml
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

## 3. Isi Secrets Actions

Buka repo → **Settings → Secrets and variables → Actions → New repository
secret**. Tambahkan:

| Nama | Isi | Wajib |
|---|---|---|
| `MONEV_USERNAME` | NIK / email / no. HP untuk login SIAPkerja | Ya, untuk reminder + `/absen` + cek status |
| `MONEV_PASSWORD` | Password SIAPkerja | Ya, untuk reminder + `/absen` + cek status |
| `TELEGRAM_BOT_TOKEN` | Token dari BotFather | Ya |
| `TELEGRAM_CHAT_ID` | Chat ID angka dari langkah 1 | Ya |
| `TELEGRAM_ALLOWED_USER_ID` | User ID Telegram kamu (opsional, pengaman tambahan) | Tidak |

Opsional, buat **repository variable** (tab **Variables**):

| Nama | Nilai | Arti |
|---|---|---|
| `SKIP_WEEKEND` | `true` / `false` | Default `true`: reminder tidak dikirim Sabtu/Minggu. Set `false` kalau kamu magang di weekend. |
| `SKIP_IF_DONE` | `true` / `false` | Default `true`: reminder berhenti setelah absensi hari itu tercatat. Set `false` kalau mau tetap menerima kelima reminder. |

Secrets di atas dipakai workflow **Reminder Absensi** dan tes manual
**Bot Absensi Telegram**. Untuk API realtime, isi environment terpisah di
server (bagian 4).

> **Penting:** Worker memicu workflow di branch **`main`**. Pastikan folder
> `.github/workflows/` dan semua file ada di branch `main`, bukan hanya di
> branch lain.

**Jangan** menaruh password/token di file `.env` yang di-commit, di README,
atau di chat. GitHub Secrets terenkripsi dan tidak muncul di log.

---

## 4. Deploy API realtime

API realtime adalah proses Node.js biasa (`api.js`) yang mendengarkan webhook
Telegram. Tidak butuh dependency runtime (memakai `fetch` bawaan Node.js 20+).

### Environment API

| Nama | Wajib | Keterangan |
|---|---|---|
| `MONEV_USERNAME` | Ya untuk `/status` & `/absen` | NIK / email / no. HP SIAPkerja |
| `MONEV_PASSWORD` | Ya untuk `/status` & `/absen` | Password SIAPkerja |
| `TELEGRAM_BOT_TOKEN` | Ya | Token bot dari BotFather |
| `TELEGRAM_CHAT_ID` | Ya | Hanya chat ini yang dilayani. Kosong = hanya `/start` dan `/id`. |
| `TELEGRAM_ALLOWED_USER_ID` | Tidak | Pengaman tambahan: hanya user ID ini yang diproses |
| `TELEGRAM_WEBHOOK_SECRET` | **Sangat disarankan** | Rahasia 1–256 karakter `A-Za-z0-9_-`. Dikirim Telegram di header dan diverifikasi API. Buat dengan `openssl rand -hex 32`. |
| `PORT` | Tidak | Default `3000` |
| `HOST` | Tidak | Default `0.0.0.0` |
| `DRY_RUN` | Tidak | `true` = `/absen` hanya divalidasi, tidak mengirim ke Monev. Default `false`. |
| `MAX_MESSAGE_AGE_HOURS` | Tidak | Default `12`; pesan `/absen` yang lebih tua ditolak agar tidak salah tanggal |
| `TZ_NAME` | Tidak | Default `Asia/Jakarta` |
| `MONEV_API_BASE`, `MONEV_APP_BASE`, `MONEV_SSO_BASE` | Tidak | Override domain Monev bila berubah |

File `.env` di root repo otomatis dibaca oleh `api.js` (dan `monev_bot.js`).
Variabel environment yang sudah diset dari sistem tidak ditimpa.

### 4a. Uji lokal (opsional)

```bash
cp .env.example .env
# edit .env: isi MONEV_USERNAME, MONEV_PASSWORD, TELEGRAM_BOT_TOKEN,
# TELEGRAM_CHAT_ID, TELEGRAM_WEBHOOK_SECRET
node api.js
```

Cek kesehatan di terminal lain:

```bash
curl http://localhost:3000/health
```

Hasil yang diharapkan:

```json
{
  "ok": true,
  "service": "monev-absensi-bot-api",
  "wib": "08:45",
  "webhook_path": "/telegram/webhook",
  "webhook_secret_configured": true,
  "dry_run": false,
  "uptime_seconds": 12
}
```

### 4b. Jalankan di produksi

Pilih salah satu:

- **VPS + systemd + reverse proxy HTTPS** (paling fleksibel).
- **PaaS** (Railway/Render/Fly.io/Koyeb, dsb.): start command `node api.js`,
  set environment di dashboard, pastikan service selalu hidup dan punya URL
  HTTPS publik. Kalau platform menidurkan service saat idle, webhook Telegram
  bisa gagal/timeout; pilih paket yang always-on.

Contoh unit systemd di VPS (`/etc/systemd/system/monev-api.service`):

```ini
[Unit]
Description=Monev Absensi Bot API
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
WorkingDirectory=/opt/monev-absensi-bot
EnvironmentFile=/opt/monev-absensi-bot/.env
ExecStart=/usr/bin/node /opt/monev-absensi-bot/api.js
Restart=always
RestartSec=3

[Install]
WantedBy=multi-user.target
```

Aktifkan:

```bash
sudo systemctl daemon-reload
sudo systemctl enable --now monev-api
sudo journalctl -u monev-api -f
```

Lalu pasang reverse proxy dengan TLS (Caddy/Nginx/Cloudflare Tunnel) yang
meneruskan ke `127.0.0.1:3000`, misalnya dengan Caddy:

```
bot.example.com {
  reverse_proxy 127.0.0.1:3000
}
```

Pastikan endpoint publiknya:

- `https://bot.example.com/health`
- `https://bot.example.com/telegram/webhook`

Amankan `.env` (`chmod 600 .env`) dan jangan buka port `3000` langsung ke
internet tanpa firewall/reverse proxy. **Jalankan satu instance API saja** agar
tidak ada balasan dobel atau login Monev berlebihan.

### 4c. Daftarkan webhook Telegram

Jalankan dari repo (bisa di server atau laptop yang `.env`-nya berisi token dan
secret yang sama):

```bash
node monev_bot.js set-webhook --url https://bot.example.com/telegram/webhook
```

Atau lewat env `WEBHOOK_URL`:

```bash
WEBHOOK_URL=https://bot.example.com/telegram/webhook \
  node monev_bot.js set-webhook
```

Syarat:

- URL **wajib HTTPS** dan bisa diakses publik.
- `TELEGRAM_WEBHOOK_SECRET` di perintah ini harus **sama persis** dengan yang
  ada di environment API. Kalau berbeda, API akan menolak request webhook
  dengan `401` dan bot tidak membalas.
- Perintah `set-webhook` juga menampilkan info webhook setelah mendaftar.

Cek kapan saja:

```bash
node monev_bot.js webhook-info
```

Hapus webhook (misalnya untuk kembali ke mode `poll` manual):

```bash
node monev_bot.js delete-webhook
```

> Saat webhook aktif, `getUpdates` / `node monev_bot.js poll` akan gagal
> dengan `409 Conflict`. Itu normal: Telegram hanya mengizinkan salah satu.

### 4d. Tes cepat

Kirim `/status` ke bot. Dalam hitungan detik bot harus membalas status hari
ini. Kalau tidak, cek log API (`journalctl -u monev-api -f` atau log PaaS) dan
`webhook-info` (lihat `last_error_message`).

---

## 5. Pasang Cloudflare Worker (reminder)

Worker sekarang **khusus reminder**. Panduan lengkap + troubleshooting:
[`cloudflare-worker/README.md`](cloudflare-worker/README.md).

### 5a. Buat token GitHub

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

### 5b. Hubungkan repo (Workers Builds)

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

### 5c. Simpan token sebagai secret

Worker → **Settings** → **Variables and Secrets** → **Add**:

| Kolom | Isi |
|---|---|
| Type | `Secret` |
| Name | `GITHUB_TOKEN` |
| Value | token `github_pat_...` dari 5a |

Lalu **Save and deploy**. Secret tidak bisa dibaca lagi setelah disimpan.

### 5d. Pastikan cron reminder aktif

`wrangler.toml` di root repo mendefinisikan **5 cron UTC**:

```toml
[triggers]
crons = [
  "0 9 * * *",   # 16:00 WIB
  "0 10 * * *",  # 17:00 WIB
  "0 12 * * *",  # 19:00 WIB
  "0 13 * * *",  # 20:00 WIB
  "0 14 * * *",  # 21:00 WIB
]
```

Cron ikut dibuat saat deploy. Cek di Worker → **Settings** → **Triggers** →
**Cron Triggers**: harus ada **5** baris sesuai daftar di atas. Kalau versi
lama masih menyisakan `* * * * *`, hapus trigger lama itu supaya Worker tidak
bangun tiap menit. Worker sendiri tetap memeriksa jam WIB dan hanya memicu
`reminder.yml` pada slot yang cocok.

### 5e. Verifikasi

Buka `https://monev-absensi-bot.<subdomain>.workers.dev/health`. Hasil yang
diharapkan:

```json
{
  "ok": true,
  "mode": "reminder-only",
  "wib": "08:45",
  "reminder_slots": ["16:00", "17:00", "19:00", "20:00", "21:00"],
  "reminder_crons_utc": ["0 9 * * *", "0 10 * * *", "0 12 * * *", "0 13 * * *", "0 14 * * *"],
  "github_token_configured": true,
  "github_token_ok": true
}
```

- `github_token_configured: false` → secret belum tersimpan / namanya salah.
- `github_token_ok: false` → token salah, kedaluwarsa, atau izinnya kurang.

Worker tidak lagi memicu poll, jadi tidak ada run Actions otomatis setiap
beberapa menit. Untuk menguji reminder tanpa menunggu jamnya, jalankan workflow
**Reminder Absensi** secara manual (bagian 6).

---

## 6. Tes bertahap (wajib)

### 6a. Tes login Monev (GitHub Actions)

1. Buka tab **Actions** → workflow **Bot Absensi Telegram** → **Run workflow**.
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

Kalau gagal, lihat bagian **Troubleshooting**. Untuk melihat langkah OAuth yang
gagal, pilih mode **test-login-debug** (lognya tidak memuat password/token),
atau jalankan `node monev_bot.js test-login --debug` secara lokal.

### 6b. Tes pesan Telegram (GitHub Actions)

1. Workflow **Bot Absensi Telegram** → **Run workflow** → mode
   **test-telegram**.
2. Cek Telegram; harus masuk pesan “Tes bot berhasil.”

### 6c. Tes reminder (GitHub Actions)

1. Buka workflow **Reminder Absensi** → **Run workflow**.
2. Pilih slot (`16:00`, `17:00`, `19:00`, `20:00`, atau `21:00`), centang
   **force** (agar tetap kirim meski sudah absen).
3. Cek Telegram.

### 6d. Tes API realtime dan `/status`

1. Pastikan API berjalan dan `/health` OK.
2. Pastikan webhook sudah terdaftar (`node monev_bot.js webhook-info`).
3. Kirim `/status` ke bot.
4. Bot harus membalas dalam hitungan detik dengan status hari ini.

### 6e. Tes `/absen` (aman, tanpa mengirim)

**Cara utama lewat API (disarankan):**

1. Set `DRY_RUN=true` di environment API, lalu restart API. Log akan
   menampilkan `MODE UJI (DRY_RUN=true)` dan `/health` menunjukkan
   `"dry_run": true`.
2. Kirim satu pesan (boleh multi-baris):

   ```
   /absen
   Uraian: Hari ini saya mengerjakan ...
   Pembelajaran: Saya mempelajari ...
   Kendala: Kendala yang saya hadapi ...
   ```

   Setiap kolom **minimal 100 karakter**.
3. Bot membalas:

   ```
   🧪 MODE UJI — laporan TIDAK dikirim.
   ```

   beserta tanggal, status, dan pratinjau isi laporan. Tidak ada request `POST`
   ke Monev pada mode ini.
4. Kalau pratinjau sudah benar, set kembali `DRY_RUN=false`, restart API, lalu
   **kirim ulang** `/absen` untuk pengiriman sungguhan.

**Alternatif fallback CLI (tanpa mode uji API):**

1. `node monev_bot.js delete-webhook`
2. Kirim `/absen` ke bot (pesannya masuk antrean `getUpdates`).
3. `node monev_bot.js poll --dry-run` (atau workflow **Bot Absensi Telegram** →
   mode **poll-dry-run**).
4. `node monev_bot.js set-webhook --url https://domain-kamu/telegram/webhook`
   untuk mengaktifkan realtime lagi.

> Untuk pengiriman pertama, gunakan laporan yang benar-benar kamu kerjakan.
> Jangan mengirim data palsu. Kalau Monev menolak karena lokasi/GPS, isi lewat
> HP/website; bot tidak memalsukan lokasi.

### 6f. Urutan pengiriman pertama (saat benar-benar siap)

1. Pastikan `DRY_RUN=false` dan API berjalan normal.
2. Kirim `/status`; pastikan hari ini **belum tercatat**.
3. Kirim `/absen` dengan laporan asli (min. 100 karakter per kolom).
4. Tunggu balasan “Absensi berhasil dikirim.”
5. Buka Monev → Riwayat hari ini dan pastikan datanya muncul.
6. Kalau muncul error, **cek Monev dulu** sebelum mengirim ulang, supaya tidak
   dobel.

---

## 7. Cara pakai sehari-hari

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
- Bot realtime memproses pesan begitu webhook masuk. `/status` dan `/absen`
  bisa dikirim kapan saja.
- Untuk `/absen`, kirim sebelum **23:59 WIB**. Pesan yang baru diproses setelah
  tengah malam akan ditolak dengan pesan “Pesan ini bukan untuk hari ini” — ini
  sengaja, supaya tidak salah tanggal.
- Pesan `/absen` yang tertunda lebih dari `MAX_MESSAGE_AGE_HOURS` (default 12
  jam) juga ditolak dengan pesan “Pesan ini sudah terlalu lama”.

---

## 8. Jadwal dan cara kerja

### API realtime

- Telegram mengirim `POST` ke `https://domain-kamu/telegram/webhook` setiap ada
  pesan baru. API memproses pesan secara berurutan (satu antrean per proses) dan
  membalas lewat Bot API.
- Login Monev dilakukan sekali saat perintah pertama yang butuh Monev, lalu
  sesi/token dipakai ulang. Kalau API membalas `401`, klien otomatis login ulang
  satu kali.
- Kalau API sedang mati, Telegram akan mencoba ulang pengiriman webhook; setelah
  API hidup kembali, cek `/status` dan kirim ulang `/absen` bila perlu.
- Satu instance API disarankan. Menjalankan beberapa instance sekaligus bisa
  membuat balasan dobel dan memicu rate limit SSO.

### Reminder

Cron Cloudflare memakai **UTC**, dan `wrangler.toml` sudah berisi 5 jadwal:

| Waktu UTC | Waktu WIB | Aksi |
|---|---|---|
| 09:00 | 16:00 | dispatch `reminder.yml` slot `16:00` |
| 10:00 | 17:00 | dispatch `reminder.yml` slot `17:00` |
| 12:00 | 19:00 | dispatch `reminder.yml` slot `19:00` |
| 13:00 | 20:00 | dispatch `reminder.yml` slot `20:00` |
| 14:00 | 21:00 | dispatch `reminder.yml` slot `21:00` |

- Tidak ada DST; WIB selalu UTC+7.
- Cron Cloudflare **tidak dijamin tepat detik**; reminder biasanya masuk
  beberapa detik sampai ~1 menit setelah jamnya, ditambah antrean GitHub
  Actions.
- Kuota Cloudflare gratis: 100.000 request/hari. Worker sekarang hanya bangun
  ±5 kali/hari, jauh di bawah batas.
- Repo public maupun private sama-sama aman dari segi kuota: reminder hanya
  ±5 run/hari. Untuk repo private, pastikan sisa menit Actions bulanan cukup.
- Reminder otomatis berhenti kalau sudah absen (bisa diubah lewat
  `SKIP_IF_DONE=false`), libur, atau off-day. Untuk memaksa kirim sekali,
  jalankan manual dengan `force`.
- Kalau login ke Monev gagal, reminder tetap dikirim dengan status "belum bisa
  dicek otomatis" (fail-open), supaya kamu tidak lupa. Cek manual di Monev.
- Workflow `reminder.yml` dan `bot.yml` memakai grup `concurrency` terpisah.
- Jangan menjalankan `node monev_bot.js poll` lokal saat API realtime aktif
  dengan webhook terpasang; Telegram bisa membalas `409 Conflict`.

---

## 9. Troubleshooting

| Gejala | Kemungkinan | Solusi |
|---|---|---|
| `Secret/env ... belum diisi` | Secret/env belum dibuat atau namanya salah | Buat persis sesuai tabel; cek ejaan nama |
| `Login SIAPkerja ditolak: ...` | Username/password salah | Coba login manual di `https://account.kemnaker.go.id`; gunakan NIK/email/HP yang benar |
| `chat not found` / `bot can't initiate conversation` | Chat ID salah atau bot belum di-`/start` | Kirim `/start` ke bot, lalu ambil Chat ID ulang |
| `Tanggal server ... berbeda` | Zona waktu server dan WIB tidak sama | Set `TZ_NAME=Asia/Jakarta` dan cek jam server (NTP); coba lagi di jam normal |
| `HTTP 403` / `HTTP 503` / halaman “Just a moment” | WAF/Cloudflare memblokir IP server | Coba lagi; kalau terus, ganti IP/VPS atau isi manual |
| `tidak ada redirect OAuth` | Consent OAuth belum pernah disetujui | Login manual sekali ke Monev di browser, setujui akses, lalu coba lagi |
| `Tidak bisa menyelesaikan OAuth SSO (...)` | Alur consent/OTP berubah, atau halaman SSO bukan JSON | Jalankan lokal `node monev_bot.js test-login --debug`; kirim baris `[debug]` yang relevan (tanpa nilai rahasia) |
| Diminta OTP/2FA | Akun memakai verifikasi tambahan | Bot HTTP tidak bisa melewati OTP. Gunakan self-hosted runner dengan browser persisten, atau isi manual |
| Bot diam saja padahal API hidup | Webhook belum terdaftar / URL salah / secret beda / chat tidak diizinkan | Cek `/health`, jalankan `node monev_bot.js webhook-info` (lihat `url` dan `last_error_message`), pastikan `TELEGRAM_WEBHOOK_SECRET` sama di server dan saat `set-webhook`, cek log API |
| Bot membalas `Bot belum dikonfigurasi` | `TELEGRAM_CHAT_ID` kosong | Kirim `/start`/`/id` untuk melihat Chat ID, isi env, restart API |
| API membalas `401 unauthorized` di webhook | `TELEGRAM_WEBHOOK_SECRET` server ≠ secret yang didaftarkan | Samakan nilainya, restart API, jalankan ulang `set-webhook` |
| `TELEGRAM_WEBHOOK_SECRET harus ...` | Karakter secret tidak valid | Gunakan `openssl rand -hex 32` (hanya `A-Za-z0-9_-`, 1–256 karakter) |
| URL webhook ditolak | Bukan HTTPS / URL tidak valid | Gunakan URL HTTPS publik; Telegram mewajibkan sertifikat valid |
| `409 Conflict` saat poll | Webhook Telegram aktif | Pakai API realtime, atau `delete-webhook` dulu sebelum `poll`, lalu `set-webhook` lagi setelah selesai |
| `API bot realtime` gagal start | Port dipakai / `PORT` tidak valid / token kosong | Ganti `PORT`, cek `TELEGRAM_BOT_TOKEN`, lihat log |
| `MONEV_USERNAME / MONEV_PASSWORD belum diisi` | Env Monev tidak ada di server API | Isi env Monev, restart API |
| `/status` / `/absen` tidak membalas | API down, webhook error, atau Antrean macet | Cek log API, `/health`, `webhook-info`; restart service bila perlu |
| Workflow reminder tidak jalan | Cron Worker belum aktif / token GitHub kedaluwarsa | Cek Worker **Triggers** berisi 5 cron; cek `/health` (`github_token_ok`); lihat log Worker |
| Reminder manual tidak masuk | Workflow gagal / Secrets salah / Weekend dilewati | Buka log Actions `Reminder Absensi`; coba dengan `force`; cek Secrets Actions |
| Reminder otomatis tidak masuk padahal manual masuk | Worker tidak memicu / cron salah | Cek 5 cron trigger di Cloudflare dan log Worker; cek jam slot WIB |
| Pesan reminder telat | Cron Cloudflare + antrean GitHub Actions | Normalnya beberapa detik–beberapa menit; coba lagi |
| Reminder dobel | Ada 2 Worker/cron trigger atau dispatch ganda | Sisakan satu Worker dan 5 trigger unik; jangan jalankan manual bersamaan |
| `/health` Worker `github_token_ok: false` | Token salah/kedaluwarsa/izin kurang | Buat fine-grained PAT baru: repo ini + `Actions: Read and write`, ganti secret `GITHUB_TOKEN` |
| `Pesan ini bukan untuk hari ini` | Pesan diproses setelah tengah malam | Kirim ulang sebelum 23:59 WIB |
| `Pesan ini sudah terlalu lama` | Pesan tertunda > `MAX_MESSAGE_AGE_HOURS` (mis. API lama mati) | Kirim ulang `/absen`; perbaiki koneksi API |
| `Hari ini libur / off-day` | Server menganggap hari libur | Kalau kamu tetap magang, isi manual di website atau ubah `SKIP_WEEKEND` untuk reminder |
| Absensi gagal karena lokasi | Monev mewajibkan GPS | Bot tidak memalsukan lokasi. Isi lewat HP/website |
| Laporan sudah ada tetapi perlu revisi | Bot tidak mengedit laporan | Buka Monev → Riwayat → perbaiki |
| API berubah | Endpoint tidak lagi cocok | Cek error, sesuaikan `lib/monev.js` |

Kalau perlu debug, log API/Actions menampilkan pesan error tanpa password dan
tanpa isi laporan.

---

## 10. Keamanan dan batasan

- **API realtime** memegang kredensial di environment server (bukan di kode).
  Gunakan HTTPS, firewall/reverse proxy, `TELEGRAM_WEBHOOK_SECRET`, dan chat
  allowlist (`TELEGRAM_CHAT_ID`, opsional `TELEGRAM_ALLOWED_USER_ID`).
- `.env` ada di `.gitignore` dan tidak boleh di-commit. Batasi izin file
  (`chmod 600 .env`) dan jangan membagikan isinya ke chat.
- **Jangan kirim password/token ke chat.** Isi langsung di dashboard/secret
  server.
- **Jalankan satu instance API** dan jangan menjalankan `poll` bersamaan dengan
  webhook aktif. Bot login ke Monev sekali lalu memakai ulang sesi; kalau SSO
  mengirim notifikasi “login baru”, kamu mungkin menerimanya saat API pertama
  kali login atau saat sesi kedaluwarsa. Hindari restart berulang yang tidak
  perlu.
- Token GitHub untuk Worker adalah **fine-grained PAT** yang hanya bisa memicu
  Actions di repo ini. Simpan sebagai Secret Cloudflare; jangan pernah
  di-commit. Ganti sebelum kedaluwarsa (default 90 hari).
- Repo public membuat kode dan log Actions bisa dilihat publik (Secrets tetap
  tersembunyi). Repo private juga cukup karena reminder hanya beberapa run
  sehari.
- Kalau belum nyaman menyimpan password SIAPkerja di server API, kosongkan
  `MONEV_USERNAME`/`MONEV_PASSWORD`: reminder tetap jalan (generik), tetapi
  `/status`/`/absen` tidak bisa. Isi absensi manual di Monev.
- Ini memakai endpoint **tidak resmi**. Perubahan API, WAF, atau kebijakan
  akun bisa membuat bot berhenti. Tidak ada jaminan.
- Aktivitas otomatis bisa melanggar ketentuan platform. Risiko ditanggung
  pengguna. Isi laporan harus benar dan ditulis sendiri.
- Bot tidak mengirim koordinat GPS. Kalau Monev mewajibkan lokasi, gunakan
  website/HP.
- Bot tidak menangani izin, sakit, cuti, atau revisi laporan.

---

## 11. Struktur file dan tes lokal

```
api.js                # entry point API realtime Telegram (Node.js 20+)
monev_bot.js          # entry point CLI (reminder, poll fallback, webhook, tes)
lib/
  api-server.js       # server HTTP, verifikasi secret, dedup update_id
  bot-service.js      # logika /absen, /status, /help, /id
  commands.js         # perintah CLI
  config.js           # .env, waktu WIB, helper env
  errors.js           # kelas error
  format.js           # parsing, validasi, format pesan
  http.js             # HTTP client + cookie jar
  monev.js            # login SSO SIAPkerja + API Monev
  telegram.js         # Bot API Telegram
test/                 # tes unit/integrasi dengan mock fetch
cloudflare-worker/    # Worker reminder-only + dokumentasi
.github/workflows/
  reminder.yml        # dipicu Worker 5x sehari
  bot.yml             # tes manual / fallback poll
.env.example          # contoh variabel lokal
wrangler.toml         # config Worker + 5 cron UTC
```

Tidak ada dependency runtime (memakai `fetch` bawaan Node.js 20+). Tes lokal:

```bash
cp .env.example .env
# edit .env, isi kredensial (jangan kirim isinya ke chat)
node monev_bot.js test-login --debug
node monev_bot.js send-test
node monev_bot.js get-chat-id
node monev_bot.js status
node api.js
node monev_bot.js set-webhook --url https://domain-kamu/telegram/webhook
node monev_bot.js webhook-info
node monev_bot.js delete-webhook
node monev_bot.js poll --dry-run
node monev_bot.js poll
npm test
```

Catatan:

- `node monev_bot.js poll` dan `get-chat-id` memakai `getUpdates`, jadi hanya
  jalan saat webhook belum terpasang (atau setelah `delete-webhook`).
- `api.js` dan `monev_bot.js` sama-sama otomatis membaca `.env` di root repo;
  variabel environment yang sudah ada tidak ditimpa.
- Semua perintah CLI juga tersedia lewat `npm run reminder`, `npm run poll`,
  `npm run status`, `npm run test-login`, `npm run send-test`,
  `npm run get-chat-id`, `npm run set-webhook`, `npm run delete-webhook`, dan
  `npm run webhook-info`. API dijalankan dengan `npm run api`.
- `npm test` menjalankan tes bot (termasuk API webhook) dan tes Worker.
- `--debug` hanya mencetak **alur** OAuth: status HTTP, host/path, nama
  parameter, dan ada/tidaknya token. Nilai `code`, `state`, password, token,
  cookie, dan isi laporan tidak pernah dicetak.

Jangan commit `.env`. File itu sudah masuk `.gitignore`.

---

## 12. Endpoint yang dipakai (transparansi)

| Tujuan | Request |
|---|---|
| Mulai login SSO | `GET https://monev-api.maganghub.kemnaker.go.id/api/v1/auth/login` |
| Login SIAPkerja | `POST https://account.kemnaker.go.id/auth/login` |
| Halaman consent (kalau diminta) | `GET https://account.kemnaker.go.id/auth?...` lalu `POST https://account.kemnaker.go.id/auth` |
| Tukar kode OAuth | `GET .../api/v1/auth/login/callback?code=...&state=...` |
| Cek status hari ini | `GET .../api/v1/users/me/home` |
| Kirim absensi + laporan | `POST .../api/v1/attendances/with-daily-log` |
| Terima pesan Telegram (webhook) | `POST https://domain-kamu/telegram/webhook` |
| Daftarkan webhook | `POST https://api.telegram.org/bot<TOKEN>/setWebhook` (lewat CLI) |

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
set env `MONEV_API_BASE`, `MONEV_APP_BASE`, dan `MONEV_SSO_BASE` di server API
atau workflow.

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
- Mode uji (`DRY_RUN=true` di API atau `poll --dry-run`) menjalankan semua
  validasi di atas **tanpa** POST, jadi kamu bisa memeriksa payload dan tanggal
  sebelum pengiriman pertama.

---

## Checklist cepat

- [ ] Bot Telegram dibuat, token disimpan.
- [ ] Chat ID didapat, bot sudah di-`/start`.
- [ ] Repo dibuat dan semua file di-upload ke branch `main`.
- [ ] Secrets Actions diisi (`MONEV_USERNAME`, `MONEV_PASSWORD`,
      `TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID`).
- [ ] API realtime (`api.js`) berjalan di server/PaaS dengan Node 20+, HTTPS,
      dan environment lengkap (termasuk `TELEGRAM_WEBHOOK_SECRET`).
- [ ] `/health` API OK dan `dry_run: false` (atau sesuai kebutuhan).
- [ ] Webhook terdaftar lewat `set-webhook`; `webhook-info` menunjukkan URL benar
      dan tidak ada error.
- [ ] `test-login` hijau dan `test-telegram` masuk.
- [ ] `/status` dibalas cepat lewat API.
- [ ] `/absen` mode uji (`DRY_RUN=true`) menampilkan pratinjau, lalu `/absen`
      sungguhan berhasil dan muncul di Monev.
- [ ] Fine-grained PAT dibuat (repo ini, `Actions: Read and write`).
- [ ] Worker `monev-absensi-bot` deploy + secret `GITHUB_TOKEN` + 5 cron trigger
      sesuai `wrangler.toml`.
- [ ] `/health` Worker: `mode: "reminder-only"`, `github_token_configured` dan
      `github_token_ok` = true.
- [ ] Reminder manual masuk; reminder otomatis masuk di jam berikutnya
      (16/17/19/20/21 WIB).
