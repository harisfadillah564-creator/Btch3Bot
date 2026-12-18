# Bot Absensi MagangHub Monev + Reminder Telegram

Bot ini berjalan sebagai **satu Cloudflare Worker** yang sekaligus:

1. **Menangani webhook Telegram realtime** — `POST /telegram/webhook` untuk
   perintah `/absen`, `/status`, `/form`, `/help`, dan `/id`.
2. **Mengirim pengingat otomatis** — `scheduled()` dipicu 5 cron harian pada
   jam **16:00, 17:00, 19:00, 20:00, 21:00 WIB** dan langsung mengirim pesan
   pengingat ke Telegram.

Tidak perlu server terpisah. Cukup akun Cloudflare (gratis), bot Telegram, dan
akun MagangHub/SIAPkerja.

> **Penting:** ini bukan API resmi. Bot memakai endpoint yang dipakai website
> Monev. Kalau Kemnaker mengubah API, bot bisa berhenti bekerja. Selalu cek
> hasilnya di website Monev. Jangan gunakan bot untuk memalsukan laporan,
> kehadiran, atau lokasi.

**Isi:** [Arsitektur](#arsitektur) · [Persiapan](#yang-perlu-disiapkan) ·
[1. Bot Telegram](#1-buat-bot-telegram) ·
[2. Repo dan deploy](#2-siapkan-repo-dan-deploy-worker) ·
[3. Secrets Worker](#3-isi-secrets-dan-variabel-worker) ·
[4. Webhook](#4-daftarkan-webhook-telegram) ·
[5. Tes bertahap](#5-tes-bertahap-wajib) · [6. Pakai](#6-cara-pakai-sehari-hari) ·
[7. Jadwal](#7-jadwal-dan-cara-kerja) · [8. Troubleshooting](#8-troubleshooting) ·
[9. Keamanan](#9-keamanan-dan-batasan) ·
[10. Struktur & tes lokal](#10-struktur-file-dan-tes-lokal) ·
[11. Endpoint](#11-endpoint-yang-dipakai-transparansi) · [Checklist](#checklist-cepat)

---

## Arsitektur

```
Telegram ──webhook HTTPS──► Cloudflare Worker ──► API Monev ──► SSO SIAPkerja
   ▲                         (fetch: /telegram/webhook)
   │                         (login di-cache per isolate)
   │
   └── reminder Telegram ◄── Cloudflare Cron (5x sehari WIB)
                             (scheduled)
```

- **Cloudflare Worker** (`cloudflare-worker/worker.js`) adalah satu-satunya
  layanan produksi:
  - `fetch()` melayani `GET /health` dan `POST /telegram/webhook`.
  - `scheduled()` mengirim reminder langsung ke Telegram pada 5 slot WIB.
- Tidak ada database. Status "sudah absen" dibaca langsung dari Monev.
- Tidak ada polling Telegram tiap menit. `poll` hanya tersedia di CLI sebagai
  fallback manual/debug.
- Semua kredensial dan konfigurasi disimpan sebagai **Secret/Variable
  Cloudflare Worker**, bukan di file repo.

---

## Yang perlu disiapkan

- Akun GitHub (gratis) untuk menyimpan repo dan deploy lewat Workers Builds
  (opsional; deploy manual dengan Wrangler juga bisa).
- Akun Cloudflare (gratis). Tidak perlu domain dan tidak perlu kartu kredit.
- Akun Telegram (HP/desktop).
- Akun MagangHub/SIAPkerja yang biasa kamu pakai di Monev.
- Password SIAPkerja. **Jangan kirim password ke chat mana pun.**
- Node.js 20+ di komputer lokal untuk menjalankan CLI dan tes.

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
   - Kalau Worker sudah berjalan dan webhook sudah terpasang: kirim `/id` ke
     bot.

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

## 2. Siapkan repo dan deploy Worker

Repo bisa **public atau private**; Worker tetap berjalan di akun Cloudflare
kamu. Jangan pernah men-commit `.env`, `.dev.vars`, atau kredensial apa pun.

### Struktur yang di-upload

Jika kamu mengunduh `monev-absensi-bot.zip`, **ekstrak dulu**. Upload isi
foldernya, bukan file zip. Struktur minimal yang dibutuhkan Worker:

```
.
├── cloudflare-worker/
│   ├── worker.js
│   └── README.md
├── lib/
│   ├── bot-service.js
│   ├── commands.js
│   ├── config.js
│   ├── errors.js
│   ├── format.js
│   ├── http.js
│   ├── load-env.js
│   ├── monev.js
│   ├── reminder.js
│   ├── security.js
│   └── telegram.js
├── monev_bot.js
├── package.json
├── wrangler.toml
├── .gitignore
├── .env.example
└── README.md
```

Lewat web GitHub: **Add file → Upload files**, drag semua file/folder, lalu
**Commit changes**.

Alternatif lewat terminal:

```bash
git init
git add .
git commit -m "Bot absensi MagangHub"
git branch -M main
git remote add origin https://github.com/USERNAME/monev-absensi-bot.git
git push -u origin main
```

### Opsi A — Workers Builds (disarankan)

Panduan langkah demi langkah ada di
[`cloudflare-worker/README.md`](cloudflare-worker/README.md). Ringkasnya:

1. Buka `https://dash.cloudflare.com` → **Workers & Pages** → **Create**.
2. Pilih **Workers** → **Connect to Git**, hubungkan GitHub, pilih repo ini.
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
   (saat ini `monev-absensi-bot`). Root directory biarkan kosong.

4. Klik **Deploy** dan tunggu sampai **“Deployed monev-absensi-bot”**.
   Setiap push ke `main` otomatis men-deploy ulang Worker.

### Opsi B — Deploy manual dari laptop

```bash
npm install
npx wrangler login
npm run deploy
```

`wrangler.toml` di root repo menentukan entry point
`cloudflare-worker/worker.js` dan 5 cron UTC reminder. Cron ikut dibuat saat
deploy.

---

## 3. Isi secrets dan variabel Worker

Buka **Workers & Pages** → Worker `monev-absensi-bot` →
**Settings** → **Variables and Secrets**.

Simpan kredensial sebagai **Secret** (tidak bisa dibaca lagi setelah
disimpan):

| Nama | Isi | Wajib |
|---|---|---|
| `MONEV_USERNAME` | NIK / email / no. HP untuk login SIAPkerja | Ya untuk `/absen`, `/status`, dan reminder berstatus |
| `MONEV_PASSWORD` | Password SIAPkerja | Ya untuk `/absen`, `/status`, dan reminder berstatus |
| `TELEGRAM_BOT_TOKEN` | Token dari BotFather | Ya |
| `TELEGRAM_CHAT_ID` | Chat ID angka dari langkah 1 | Ya untuk mengirim balasan/reminder |
| `TELEGRAM_WEBHOOK_SECRET` | Rahasia 1–256 karakter `A-Za-z0-9_-` | **Sangat disarankan** |
| `TELEGRAM_ALLOWED_USER_ID` | User ID Telegram kamu | Tidak (pengaman tambahan) |

**Penting:** pastikan jenisnya **Secret** (ikon gembok), bukan
**Variable/Text**. Variable plaintext terlihat di dashboard/log build dan akan
terhapus setiap `wrangler deploy`.

`DRY_RUN`, `SKIP_WEEKEND`, dan `SKIP_IF_DONE` sudah ada di `[vars]`
`wrangler.toml` (default `true` untuk ketiganya) agar tidak terhapus saat
deploy. Ubah di file itu lalu commit/push. Variabel opsional lain:

| Nama | Nilai | Arti |
|---|---|---|
| `MAX_MESSAGE_AGE_HOURS` | angka | Default `12`; pesan `/absen` yang lebih tua ditolak agar tidak salah tanggal |
| `TZ_NAME` | nama zona waktu | Default `Asia/Jakarta` |
| `MONEV_API_BASE`, `MONEV_APP_BASE`, `MONEV_SSO_BASE` | URL | Override domain Monev bila berubah |

Buat secret webhook dengan:

```bash
openssl rand -hex 32
```

Setelah menambah/mengubah secret, klik **Save and deploy**. `wrangler.toml`
mendeklarasikan `[secrets] required`, sehingga deploy akan gagal jika Secret
wajib belum diisi.

Catatan:

- Nama binding harus **sama persis** (huruf besar/kecil).
- `TELEGRAM_CHAT_ID` kosong membuat bot hanya melayani `/start` dan `/id`;
  perintah lain dibalas "Bot belum dikonfigurasi".
- Kalau `MONEV_USERNAME`/`MONEV_PASSWORD` kosong, reminder tetap dikirim
  generik dengan status "belum bisa dicek otomatis", tetapi `/status` dan
  `/absen` tidak bisa dipakai.
- `TELEGRAM_WEBHOOK_SECRET` di Worker harus **sama persis** dengan yang
  dipakai saat menjalankan `set-webhook`. Kalau berbeda, Worker menolak
  webhook dengan `401`.
- Worker memakai binding **Browser Rendering** `MYBROWSER` (dari
  `wrangler.toml`) untuk login SSO karena WAF Monev memblokir `fetch()` Worker
  ke `account.kemnaker.go.id`. Kuota gratis 10 menit/hari dan batas 1 browser
  baru per 20 detik; panggilan API Monev tetap memakai `fetch()` biasa.

**Jangan** menaruh password/token di `.env` yang di-commit, di README, atau
di chat. Cloudflare Secrets terenkripsi dan tidak muncul di log.

---

## 4. Daftarkan webhook Telegram

Jalankan dari repo di laptop (bisa memakai `.env` lokal atau environment
variable):

```bash
cp .env.example .env
# edit .env: isi MONEV_USERNAME, MONEV_PASSWORD, TELEGRAM_BOT_TOKEN,
# TELEGRAM_CHAT_ID, TELEGRAM_WEBHOOK_SECRET
node monev_bot.js set-webhook \
  --url https://monev-absensi-bot.<subdomain-akun>.workers.dev/telegram/webhook
```

Atau lewat env `WEBHOOK_URL`:

```bash
WEBHOOK_URL=https://monev-absensi-bot.<subdomain-akun>.workers.dev/telegram/webhook \
  node monev_bot.js set-webhook
```

Syarat:

- URL **wajib HTTPS** dan bisa diakses publik.
- `TELEGRAM_WEBHOOK_SECRET` di perintah ini harus **sama persis** dengan
  Secret Worker. Kalau berbeda, Worker akan menolak request webhook dengan
  `401` dan bot tidak membalas.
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

### Pastikan cron reminder aktif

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

Cek di Worker → **Settings** → **Triggers** → **Cron Triggers**: harus ada
**5** baris sesuai daftar di atas. Kalau versi lama masih menyisakan
`* * * * *`, hapus trigger lama itu. Jangan menambah cron lain agar reminder
tidak dobel.

---

## 5. Tes bertahap (wajib)

### 5a. Tes lokal / unit

```bash
npm test
```

Semua tes harus lulus. Tes mencakup login SSO Monev, format pesan, webhook
Worker (secret, JSON, dedup, antrean, allowlist, dry-run), serta pengiriman
dan pelewatan reminder.

### 5b. Tes login Monev lewat CLI

Isi `.env` lokal, lalu jalankan:

```bash
node monev_bot.js test-login --debug
```

Kalau berhasil akan muncul:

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

`--debug` hanya mencetak **alur** OAuth (status HTTP, host/path, nama
parameter, ada/tidaknya token). Nilai `code`, `state`, password, token,
cookie, dan isi laporan tidak pernah dicetak.

### 5c. Tes pesan Telegram lewat CLI

```bash
node monev_bot.js send-test
```

Cek Telegram; harus masuk pesan “Tes bot berhasil.”

### 5d. Cek `/health` Worker

Buka `https://monev-absensi-bot.<subdomain>.workers.dev/health`:

```json
{
  "ok": true,
  "service": "monev-absensi-bot",
  "mode": "webhook+reminder",
  "wib": "08:45",
  "webhook_path": "/telegram/webhook",
  "webhook_secret_configured": true,
  "dry_run": false,
  "telegram_configured": true,
  "monev_configured": true,
  "reminder_slots": ["16:00", "17:00", "19:00", "20:00", "21:00"],
  "reminder_crons_utc": ["0 9 * * *", "0 10 * * *", "0 12 * * *", "0 13 * * *", "0 14 * * *"]
}
```

- `webhook_secret_configured: false` → `TELEGRAM_WEBHOOK_SECRET` belum diisi.
- `telegram_configured: false` → token bot atau chat ID belum diisi.
- `monev_configured: false` → kredensial Monev belum diisi.
- `dry_run: true` → `/absen` masih hanya validasi.

### 5e. Tes `/status` dan `/id`

1. Pastikan webhook sudah terdaftar (`node monev_bot.js webhook-info`).
2. Kirim `/status` ke bot.
3. Bot harus membalas dalam hitungan detik dengan status hari ini.
4. Kirim `/id` untuk memastikan Worker bisa membalas chat kamu.

Kalau tidak membalas, cek log Worker di dashboard Cloudflare (**Logs** /
**Real-time Logs**) dan `webhook-info` (lihat `last_error_message`).

### 5f. Tes `/absen` (aman, tanpa mengirim)

1. Set variabel `DRY_RUN=true` di Worker, lalu **Save and deploy**.
   `/health` harus menunjukkan `"dry_run": true`.
2. Kirim satu pesan (boleh multi-baris):

   ````text
   /absen
   Uraian:
   ```
   Hari ini saya mengerjakan ...
   ```
   Pembelajaran:
   ```
   Saya mempelajari ...
   ```
   Kendala:
   ```
   Kendala yang saya hadapi ...
   ```
   ````

   Setiap kolom **minimal 100 karakter**.
3. Bot membalas:

   ```
   🧪 MODE UJI — laporan TIDAK dikirim.
   ```

   beserta tanggal, status, dan pratinjau isi laporan. Tidak ada request `POST`
   ke Monev pada mode ini.
4. Kalau pratinjau sudah benar, set kembali `DRY_RUN=false`, **Save and
   deploy**, lalu **kirim ulang** `/absen` untuk pengiriman sungguhan.

**Alternatif fallback CLI (tanpa mode uji Worker):**

1. `node monev_bot.js delete-webhook`
2. Kirim `/absen` ke bot (pesannya masuk antrean `getUpdates`).
3. `node monev_bot.js poll --dry-run`
4. `node monev_bot.js set-webhook --url https://monev-absensi-bot.<subdomain>.workers.dev/telegram/webhook`
   untuk mengaktifkan realtime lagi.

> Untuk pengiriman pertama, gunakan laporan yang benar-benar kamu kerjakan.
> Jangan mengirim data palsu. Kalau Monev menolak karena lokasi/GPS, isi lewat
> HP/website; bot tidak memalsukan lokasi.

### 5g. Urutan pengiriman pertama (saat benar-benar siap)

1. Pastikan `DRY_RUN=false` dan Worker sudah deploy ulang.
2. Kirim `/status`; pastikan hari ini **belum tercatat**.
3. Kirim `/absen` dengan laporan asli (min. 100 karakter per kolom).
4. Tunggu balasan “Absensi berhasil dikirim.”
5. Buka Monev → Riwayat hari ini dan pastikan datanya muncul.
6. Kalau muncul error, **cek Monev dulu** sebelum mengirim ulang, supaya tidak
   dobel.

### 5h. Tes reminder

Reminder otomatis dikirim Worker pada jam slot berikutnya. Untuk mencoba isi
pesan lebih cepat, jalankan CLI memakai `.env` lokal (kredensial yang sama):

```bash
node monev_bot.js reminder --slot 17:00 --force
```

`--force` tetap mengirim meski hari sedang weekend/libur atau kamu sudah
absen. Perintah ini memakai environment lokal, bukan Secret Worker.

---

## 6. Cara pakai sehari-hari

### Kirim absensi

````text
/absen
Uraian:
```
<min. 100 karakter>
```
Pembelajaran:
```
<min. 100 karakter>
```
Kendala:
```
<min. 100 karakter>
```
````

- Harus satu pesan; boleh multi-baris. Format tanpa blok kode juga tetap didukung.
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
| `/absen` | Kirim laporan hari ini |
| `/status` | Cek sudah/belum absen hari ini |
| `/form` | Buka form Monev |
| `/help` | Bantuan dan format |
| `/id` | Lihat Chat ID/User ID |

### Batas waktu

- Batas pengisian di Monev: **23:59 WIB**.
- Worker memproses pesan begitu webhook masuk. `/status` dan `/absen` bisa
  dikirim kapan saja.
- Untuk `/absen`, kirim sebelum **23:59 WIB**. Pesan yang baru diproses setelah
  tengah malam akan ditolak dengan pesan “Pesan ini bukan untuk hari ini” — ini
  sengaja, supaya tidak salah tanggal.
- Pesan `/absen` yang tertunda lebih dari `MAX_MESSAGE_AGE_HOURS` (default 12
  jam) juga ditolak dengan pesan “Pesan ini sudah terlalu lama”.

---

## 7. Jadwal dan cara kerja

### Webhook realtime (`fetch`)

- Telegram mengirim `POST` ke `/telegram/webhook` setiap ada pesan baru.
- Worker memverifikasi header `X-Telegram-Bot-Api-Secret-Token` (jika
  `TELEGRAM_WEBHOOK_SECRET` diisi), memvalidasi JSON dan ukuran body, lalu
  membalas `200` dan memproses update di latar belakang dengan `waitUntil`.
- Update dengan `update_id` yang sama diabaikan (dedup ring 1.000 update per
  isolate Worker) agar balasan tidak dobel saat Telegram mengirim ulang.
- Pemrosesan diantrekan berurutan per isolate. Hanya chat `TELEGRAM_CHAT_ID`
  (dan opsional user `TELEGRAM_ALLOWED_USER_ID`) yang dilayani.
- Login Monev dilakukan sekali saat perintah pertama yang butuh Monev, lalu
  sesi/token dipakai ulang selama isolate hidup. Kalau API membalas `401`,
  klien otomatis login ulang satu kali.
- Kalau Worker gagal/error, Telegram akan mencoba ulang pengiriman webhook;
  cek `/status` dan kirim ulang `/absen` bila perlu.

### Reminder (`scheduled`)

Cron Cloudflare memakai **UTC**, dan `wrangler.toml` sudah berisi 5 jadwal:

| Waktu UTC | Waktu WIB | Aksi Worker |
|---|---|---|
| 09:00 | 16:00 | Kirim reminder slot `16:00` |
| 10:00 | 17:00 | Kirim reminder slot `17:00` |
| 12:00 | 19:00 | Kirim reminder slot `19:00` |
| 13:00 | 20:00 | Kirim reminder slot `20:00` |
| 14:00 | 21:00 | Kirim reminder slot `21:00` |

- Tidak ada DST; WIB selalu UTC+7.
- Worker hanya bertindak jika jam WIB dari `scheduledTime` cocok dengan salah
  satu dari 5 slot; cron liar diabaikan.
- Cron Cloudflare **tidak dijamin tepat detik**; reminder biasanya masuk
  beberapa detik sampai ~1 menit setelah jamnya.
- Kuota Cloudflare gratis: 100.000 request/hari. Worker hanya bangun
  ±5 kali/hari untuk cron, jauh di bawah batas.
- Reminder otomatis dilewati kalau hari itu weekend (`SKIP_WEEKEND=true`),
  libur/off-day, atau sudah absen (`SKIP_IF_DONE=true`).
- Kalau login/cek status Monev gagal, reminder tetap dikirim dengan status
  "belum bisa dicek otomatis" (fail-open), supaya kamu tidak lupa. Cek manual
  di Monev.
- Untuk memaksa kirim sekali tanpa menunggu aturan lewati, gunakan CLI
  `node monev_bot.js reminder --slot 17:00 --force`.
- Jangan menjalankan `node monev_bot.js poll` saat webhook aktif; Telegram
  bisa membalas `409 Conflict`.
- Jalankan **satu Worker** dengan 5 trigger cron unik. Worker atau trigger
  ganda bisa menyebabkan balasan/reminder dobel.

---

## 8. Troubleshooting

| Gejala | Kemungkinan | Solusi |
|---|---|---|
| `Secret/env ... belum diisi` | Binding Worker atau env CLI belum dibuat / namanya salah | Buat persis sesuai tabel; cek ejaan huruf besar/kecil, lalu Save and deploy |
| `Login SIAPkerja ditolak: ...` | Username/password salah | Coba login manual di `https://account.kemnaker.go.id`; gunakan NIK/email/HP yang benar |
| `chat not found` / `bot can't initiate conversation` | Chat ID salah atau bot belum di-`/start` | Kirim `/start` ke bot, lalu ambil Chat ID ulang |
| `Tanggal server ... berbeda` | Zona waktu dan WIB tidak sama | Set `TZ_NAME=Asia/Jakarta`; coba lagi di jam normal |
| `HTTP 403` / `HTTP 503` / halaman “Just a moment” | WAF/Cloudflare memblokir request dari Worker | Coba lagi; kalau terus, isi manual di Monev |
| `tidak ada redirect OAuth` | Consent OAuth belum pernah disetujui | Login manual sekali ke Monev di browser, setujui akses, lalu coba lagi |
| `Tidak bisa menyelesaikan OAuth SSO (...)` | Alur consent/OTP berubah, atau halaman SSO bukan JSON | Jalankan lokal `node monev_bot.js test-login --debug`; kirim baris `[debug]` yang relevan (tanpa nilai rahasia) |
| Diminta OTP/2FA | Akun memakai verifikasi tambahan | Bot HTTP tidak bisa melewati OTP. Isi manual di website |
| Bot diam saja padahal Worker hidup | Webhook belum terdaftar / URL salah / secret beda / chat atau user tidak diizinkan | Cek `/health`, jalankan `node monev_bot.js webhook-info`, pastikan `TELEGRAM_WEBHOOK_SECRET` sama di Worker dan saat `set-webhook`, cek log Worker |
| Bot membalas `Bot belum dikonfigurasi` | `TELEGRAM_CHAT_ID` kosong | Kirim `/start`/`/id` untuk melihat Chat ID, isi binding Worker, Save and deploy |
| Webhook ditolak `401 unauthorized` | `TELEGRAM_WEBHOOK_SECRET` Worker ≠ secret saat `set-webhook` | Samakan nilainya, Save and deploy, jalankan ulang `set-webhook` |
| `TELEGRAM_WEBHOOK_SECRET harus ...` | Karakter secret tidak valid | Gunakan `openssl rand -hex 32` (hanya `A-Za-z0-9_-`, 1–256 karakter) |
| URL webhook ditolak | Bukan HTTPS / URL tidak valid | Gunakan URL HTTPS publik; Telegram mewajibkan sertifikat valid |
| `409 Conflict` saat poll | Webhook Telegram aktif | Pakai Worker realtime, atau `delete-webhook` dulu sebelum `poll`, lalu `set-webhook` lagi setelah selesai |
| `/health` menunjukkan `telegram_configured: false` | Token bot atau chat ID belum diisi | Isi `TELEGRAM_BOT_TOKEN` dan `TELEGRAM_CHAT_ID` sebagai Secret Worker |
| `/health` menunjukkan `monev_configured: false` | Kredensial Monev belum diisi | Isi `MONEV_USERNAME` dan `MONEV_PASSWORD` sebagai Secret Worker |
| `/status` / `/absen` tidak membalas | Worker error, webhook salah, atau secret beda | Cek log Worker, `/health`, dan `webhook-info`; ulangi `set-webhook` bila perlu |
| Reminder tidak masuk padahal CLI manual masuk | Cron belum aktif / binding Worker beda / weekend / libur / sudah absen | Cek **Triggers → Cron Triggers** berisi 5 cron; cek `/health`; cek log Worker; coba CLI `reminder --slot ... --force`; set `SKIP_WEEKEND=false`/`SKIP_IF_DONE=false` bila perlu |
| Reminder telat | Cron Cloudflare tidak dijamin tepat detik | Normalnya beberapa detik–sekitar 1 menit; coba lagi |
| Reminder dobel | Ada 2 Worker, 2 cron trigger, atau trigger `* * * * *` lama | Sisakan satu Worker dan 5 trigger unik |
| Pesan reminder tidak berisi status | Kredensial Monev kosong atau login gagal (fail-open) | Cek log Worker; status akan tertulis "belum bisa dicek otomatis" |
| `/absen` gagal dengan `HTTP ...` dari Monev | Token sesi/Monev error | Coba lagi; klien akan login ulang sekali; cek log Worker |
| `Pesan ini bukan untuk hari ini` | Pesan diproses setelah tengah malam | Kirim ulang sebelum 23:59 WIB |
| `Pesan ini sudah terlalu lama` | Pesan tertunda > `MAX_MESSAGE_AGE_HOURS` | Kirim ulang `/absen`; periksa koneksi/Worker |
| `Hari ini libur / off-day` | Monev menganggap hari libur | Kalau kamu tetap magang, isi manual di website |
| Absensi gagal karena lokasi | Monev mewajibkan GPS | Bot tidak memalsukan lokasi. Isi lewat HP/website |
| Laporan sudah ada tetapi perlu revisi | Bot tidak mengedit laporan | Buka Monev → Riwayat → perbaiki |
| API berubah | Endpoint tidak lagi cocok | Cek error, sesuaikan `lib/monev.js` |

Log Worker menampilkan pesan error tanpa password dan tanpa isi laporan.

---

## 9. Keamanan dan batasan

- **Worker** memegang kredensial di Secret Cloudflare (bukan di kode).
  Gunakan HTTPS (Worker `*.workers.dev` sudah HTTPS), `TELEGRAM_WEBHOOK_SECRET`,
  dan chat allowlist (`TELEGRAM_CHAT_ID`, opsional `TELEGRAM_ALLOWED_USER_ID`).
- `.env` dan `.dev.vars` ada di `.gitignore` dan tidak boleh di-commit. Batasi
  izin file lokal (`chmod 600`) dan jangan membagikan isinya ke chat.
- **Jangan kirim password/token ke chat.** Isi langsung di dashboard Cloudflare
  atau file lokal yang tidak di-commit.
- Jalankan **satu Worker** dan jangan menjalankan `poll` bersamaan dengan
  webhook aktif. Worker login ke Monev sekali per isolate lalu memakai ulang
  sesi; karena Cloudflare bisa membuat isolate baru, kamu mungkin menerima
  notifikasi “login baru” dari SSO saat isolate baru pertama kali login.
- Reminder otomatis memakai Secret Worker. CLI `reminder`/`poll` memakai
  environment atau `.env` lokal; jangan jalankan bersamaan dengan cron Worker
  untuk menghindari pesan dobel.
- Kalau belum nyaman menyimpan password SIAPkerja di Cloudflare, kosongkan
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

## 10. Struktur file dan tes lokal

```
cloudflare-worker/
  worker.js           # Worker tunggal: fetch webhook + scheduled reminder
  README.md           # panduan deploy dan operasional Cloudflare
lib/
  bot-service.js      # logika /absen, /status, /form, /help, /id
  commands.js         # perintah CLI
  config.js           # konfigurasi runtime portabel, waktu WIB, helper env
  errors.js           # kelas error
  format.js           # parsing, validasi, format pesan
  http.js             # HTTP client + cookie jar
  load-env.js         # pemuat .env khusus CLI Node.js
  monev.js            # login SSO SIAPkerja + API Monev
  reminder.js         # logika pengingat bersama Worker dan CLI
  security.js         # perbandingan secret constant-time
  telegram.js         # Bot API Telegram
monev_bot.js          # entry point CLI
test/                 # tes unit/integrasi dengan mock fetch
  config.test.js
  format.test.js
  http.test.js
  monev-mock.js
  monev.test.js
  telegram-commands.test.js
  reminder.test.js
  worker.test.js
.env.example          # contoh variabel lokal
wrangler.toml         # config Worker + 5 cron UTC
package.json          # scripts & devDependency wrangler
```

Tidak ada dependency runtime (memakai `fetch` bawaan Node.js 20+ dan Cloudflare
Workers). Tes lokal:

```bash
cp .env.example .env
# edit .env, isi kredensial (jangan kirim isinya ke chat)
node monev_bot.js test-login --debug
node monev_bot.js send-test
node monev_bot.js get-chat-id
node monev_bot.js status
node monev_bot.js reminder --slot 17:00 --force
node monev_bot.js set-webhook --url https://monev-absensi-bot.<subdomain>.workers.dev/telegram/webhook
node monev_bot.js webhook-info
node monev_bot.js delete-webhook
node monev_bot.js poll --dry-run
node monev_bot.js poll
npm test
npm run dev       # wrangler dev lokal (butuh .dev.vars)
npm run deploy    # wrangler deploy
```

Catatan:

- `monev_bot.js` otomatis membaca `.env` di root repo lewat
  `lib/load-env.js`; variabel environment yang sudah ada tidak ditimpa.
- Worker di Cloudflare **tidak** membaca `.env`; ia hanya memakai binding dari
  dashboard atau `.dev.vars` saat `wrangler dev`.
- `node monev_bot.js poll` dan `get-chat-id` memakai `getUpdates`, jadi hanya
  jalan saat webhook belum terpasang (atau setelah `delete-webhook`).
- Semua perintah CLI juga tersedia lewat `npm run reminder`, `npm run poll`,
  `npm run status`, `npm run test-login`, `npm run send-test`,
  `npm run get-chat-id`, `npm run set-webhook`, `npm run delete-webhook`, dan
  `npm run webhook-info`.
- `npm test` menjalankan seluruh tes bot, reminder, dan Worker.

Jangan commit `.env` atau `.dev.vars`. Keduanya sudah masuk `.gitignore`.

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
| Terima pesan Telegram (webhook) | `POST https://monev-absensi-bot.<subdomain>.workers.dev/telegram/webhook` |
| Kirim balasan/reminder Telegram | `POST https://api.telegram.org/bot<TOKEN>/sendMessage` |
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
set binding Worker `MONEV_API_BASE`, `MONEV_APP_BASE`, dan `MONEV_SSO_BASE`
(atau env yang sama di `.env` untuk CLI).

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
- Mode uji (`DRY_RUN=true` di Worker/CLI atau `poll --dry-run`) menjalankan
  semua validasi di atas **tanpa** POST, jadi kamu bisa memeriksa payload dan
  tanggal sebelum pengiriman pertama.

---

## Checklist cepat

- [ ] Bot Telegram dibuat, token disimpan.
- [ ] Chat ID didapat, bot sudah di-`/start`.
- [ ] Repo dibuat dan semua file di-upload ke branch `main`.
- [ ] Worker `monev-absensi-bot` deploy lewat Workers Builds atau Wrangler.
- [ ] Secret Worker diisi (`MONEV_USERNAME`, `MONEV_PASSWORD`,
      `TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID`,
      `TELEGRAM_WEBHOOK_SECRET`).
- [ ] 5 cron trigger aktif sesuai `wrangler.toml`; tidak ada trigger
      `* * * * *` lama.
- [ ] `/health` Worker OK: `mode: "webhook+reminder"`,
      `webhook_secret_configured`, `telegram_configured`, dan
      `monev_configured` = true.
- [ ] Webhook terdaftar lewat `set-webhook`; `webhook-info` menunjukkan URL
      Worker dan tidak ada error.
- [ ] `test-login` hijau dan `send-test` masuk.
- [ ] `/status` dan `/id` dibalas cepat oleh Worker.
- [ ] `/absen` mode uji (`DRY_RUN=true`) menampilkan pratinjau, lalu `/absen`
      sungguhan berhasil dan muncul di Monev.
- [ ] Reminder otomatis masuk di jam berikutnya (16/17/19/20/21 WIB) dan
      reminder manual dengan `--force` juga masuk.
