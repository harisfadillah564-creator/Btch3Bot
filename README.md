# Bot Absensi MagangHub Monev

Bot Telegram untuk absensi Monev, berjalan sebagai **satu Cloudflare Worker**:

- Webhook realtime Telegram: `/absen`, `/status`, `/help`, `/id`.
- Reminder otomatis 5× sehari: **16:00, 17:00, 19:00, 20:00, 21:00 WIB**.

Cukup akun Cloudflare gratis, bot Telegram, dan akun MagangHub/SIAPkerja.

> **Batasan:** ini memakai endpoint tidak resmi Monev. Bot tidak mengirim GPS,
> tidak menangani izin/sakit/cuti/revisi, dan tidak melewati OTP/2FA. Selalu
> cek hasil akhir di website Monev.

## Cara kerja

```text
Telegram ──webhook──► Cloudflare Worker ──► API Monev ──► SSO SIAPkerja
   ▲                     │
   └── reminder ◄── Cloudflare Cron (5× sehari, WIB)
```

- `fetch()` menangani `GET /health` dan `POST /telegram/webhook`.
- `scheduled()` mengirim reminder sesuai slot WIB.
- Login SSO memakai **Browser Rendering** (`MYBROWSER`) karena WAF Monev
  memblokir `fetch()` Worker ke halaman login.
- Tidak ada database/polling. Status dan laporan dibaca langsung dari Monev;
  sesi login di-cache per isolate Worker.
- Semua kredensial disimpan di **Cloudflare Secrets**, bukan di repo.

## Yang disiapkan

- Akun Cloudflare, akun Telegram, dan akun MagangHub/SIAPkerja.
- Node.js 20+ untuk CLI dan tes lokal.
- GitHub opsional jika ingin deploy otomatis lewat Workers Builds.

## 1. Buat bot Telegram

1. Buka **@BotFather** → `/newbot`, ikuti instruksinya.
2. Simpan **token** dari BotFather sebagai secret.
3. Buka bot tersebut dan kirim `/start`.
4. Ambil **Chat ID** dengan salah satu cara:
   - Kirim `/id` ke bot setelah Worker aktif.
   - Chat ke **@userinfobot** (chat pribadi: User ID = Chat ID).
   - Buka `https://api.telegram.org/bot<TOKEN>/getUpdates`.
   - Jalankan `node monev_bot.js get-chat-id` (hanya saat webhook belum aktif).

Jangan bagikan token bot. Kalau bocor, revoke lewat BotFather (`/revoke`).

## 2. Deploy Worker

Repo bisa public atau private. Jangan commit `.env`, `.dev.vars`, atau
kredensial apa pun.

Struktur utama:

```text
cloudflare-worker/   worker.js, browser-sso.js, README.md
lib/                 bot-service, commands, config, format, monev, reminder, dll.
test/                tes unit & integrasi
monev_bot.js         CLI
wrangler.toml        config Worker + 5 cron
package.json
.env.example
```

### Opsi A — Workers Builds (disarankan)

1. Buka **Cloudflare Dashboard** → **Workers & Pages** → **Create**.
2. Pilih **Workers** → **Connect to Git**, hubungkan repo ini.
3. Isi konfigurasi:

   | Kolom | Nilai |
   |---|---|
   | Project name | `monev-absensi-bot` |
   | Production branch | `main` |
   | Build command | `npm install` |
   | Deploy command | `npm run deploy` |
   | Preview command | `npx wrangler versions upload` |
   | Enable Preview Build | **off** |
   | Protect with Cloudflare Access | **off** |

4. Klik **Deploy**. Setiap push ke `main` akan deploy ulang otomatis.

Nama project harus sama dengan `name` di `wrangler.toml`. Root directory
biarkan kosong. Panduan lengkap ada di
[`cloudflare-worker/README.md`](cloudflare-worker/README.md).

### Opsi B — Wrangler manual

```bash
npm install
npx wrangler login
npm run deploy
```

### Coba lokal

```bash
cp .env.example .dev.vars
npm run dev
```

Worker lokal biasanya di `http://localhost:8787`.

## 3. Secrets dan variabel

Buka Worker → **Settings** → **Variables and Secrets**. Simpan semua
kredensial sebagai **Secret** (ikon gembok), bukan Variable/Text:

| Nama | Isi | Wajib |
|---|---|---|
| `MONEV_USERNAME` | NIK / email / no. HP SIAPkerja | Ya |
| `MONEV_PASSWORD` | Password SIAPkerja | Ya |
| `TELEGRAM_BOT_TOKEN` | Token BotFather | Ya |
| `TELEGRAM_CHAT_ID` | Chat ID angka | Ya |
| `TELEGRAM_WEBHOOK_SECRET` | String acak `A-Za-z0-9_-` | Disarankan |
| `TELEGRAM_ALLOWED_USER_ID` | User ID Telegram | Opsional |

Buat secret webhook:

```bash
openssl rand -hex 32
```

Variabel di `[vars]` `wrangler.toml` (ubah lewat file lalu push):

| Nama | Default | Fungsi |
|---|---|---|
| `DRY_RUN` | `true` | `true` = `/absen` hanya validasi. Set `false` untuk kirim nyata |
| `SKIP_WEEKEND` | `true` | Lewati reminder Sabtu/Minggu |
| `SKIP_IF_DONE` | `true` | Lewati reminder jika sudah absen |

Variabel opsional lain:

| Nama | Default | Fungsi |
|---|---|---|
| `MAX_MESSAGE_AGE_HOURS` | `12` | Tolak `/absen` yang lebih tua dari batas ini |
| `TZ_NAME` | `Asia/Jakarta` | Zona waktu tanggal dan slot |
| `MONEV_API_BASE`, `MONEV_APP_BASE`, `MONEV_SSO_BASE` | domain resmi | Override domain Monev |

Catatan:

- `TELEGRAM_CHAT_ID` kosong membuat bot hanya melayani `/start` dan `/id`.
- `TELEGRAM_WEBHOOK_SECRET` di Worker harus sama dengan saat `set-webhook`.
- Kredensial Monev kosong: reminder tetap dikirim generik, tetapi
  `/status` dan `/absen` tidak bisa dipakai.
- `wrangler.toml` memakai binding `MYBROWSER` (Browser Rendering) dan region
  `aws:ap-southeast-1`. Kuota gratis Browser Rendering: 10 menit/hari,
  maksimal 1 browser baru per 20 detik.

## 4. Webhook Telegram

```bash
cp .env.example .env
# isi kredensial di .env
node monev_bot.js set-webhook \
  --url https://monev-absensi-bot.<subdomain-akun>.workers.dev/telegram/webhook
```

Atau lewat env `WEBHOOK_URL`:

```bash
WEBHOOK_URL=https://monev-absensi-bot.<subdomain-akun>.workers.dev/telegram/webhook \
  node monev_bot.js set-webhook
```

URL wajib HTTPS. Cek atau hapus webhook:

```bash
node monev_bot.js webhook-info
node monev_bot.js delete-webhook
```

Saat webhook aktif, `poll` dan `get-chat-id` akan gagal `409 Conflict` karena
Telegram hanya mengizinkan salah satu mode.

### Cron reminder

`wrangler.toml` sudah berisi 5 cron UTC:

| WIB | UTC | Cron |
|---|---|---|
| 16:00 | 09:00 | `0 9 * * *` |
| 17:00 | 10:00 | `0 10 * * *` |
| 19:00 | 12:00 | `0 12 * * *` |
| 20:00 | 13:00 | `0 13 * * *` |
| 21:00 | 14:00 | `0 14 * * *` |

Cek di Worker → **Settings** → **Triggers** → **Cron Triggers**. Harus ada
5 cron di atas; hapus trigger lama `* * * * *` jika masih ada.

## 5. Verifikasi

```bash
npm test
node monev_bot.js test-login --debug
node monev_bot.js send-test
```

Lalu cek Worker:

1. Buka `https://monev-absensi-bot.<subdomain>.workers.dev/health`. Pastikan
   `telegram_configured`, `monev_configured`, dan `webhook_secret_configured`
   bernilai `true`.
2. Kirim `/id`, `/status`, dan `/help` ke bot.
3. Untuk tes `/absen` tanpa mengirim, biarkan `DRY_RUN=true` dan kirim laporan.
   Balasan akan berupa pratinjau **MODE UJI**. Setelah benar, ubah
   `DRY_RUN=false`, deploy ulang, lalu kirim `/absen` sungguhan.
4. Tes reminder lebih cepat:

   ```bash
   node monev_bot.js reminder --slot 17:00 --force
   ```

5. Kalau ada error, buka Worker → **Logs** (atau **Real-time Logs**).

## 6. Cara pakai

Format `/absen` yang disarankan:

````text
/absen
Uraian:
```
[isi uraian]
```
Pembelajaran:
```
[isi pembelajaran]
```
Kendala:
```
[isi kendala]
```
````

- Setiap kolom minimal **100 karakter**.
- Harus satu pesan; format tanpa blok kode dan format pipa (`|`) tetap didukung.
- Batas pengisian **23:59 WIB**. Pesan yang diproses lewat tengah malam atau
  lebih tua dari `MAX_MESSAGE_AGE_HOURS` akan ditolak.
- Bot hanya mengirim status **Hadir (PRESENT)** dan tidak mengirim ulang jika
  hari itu sudah tercatat.
- Untuk revisi, izin, sakit, atau cuti, gunakan website Monev.

| Perintah | Fungsi |
|---|---|
| `/absen` | Kirim laporan hari ini |
| `/status` | Cek status absensi hari ini |
| `/help` | Bantuan dan format |
| `/id` | Lihat Chat ID dan User ID |

## 7. Troubleshooting

| Gejala | Penyebab / solusi |
|---|---|
| `/health` flag `false` | Secret terkait belum diisi atau salah nama. Isi sebagai Secret, Save and deploy |
| Webhook `401 unauthorized` | `TELEGRAM_WEBHOOK_SECRET` Worker ≠ secret saat `set-webhook`. Samakan lalu ulangi `set-webhook` |
| Bot diam saja | Cek `webhook-info`, `/health`, allowlist chat/user, dan log Worker |
| `409 Conflict` saat poll | Webhook masih aktif. Hapus dulu dengan `delete-webhook` atau pakai Worker realtime |
| Reminder tidak masuk | Cek 5 cron trigger, weekend/libur, `SKIP_IF_DONE`, dan log Worker |
| Reminder dobel | Ada 2 Worker atau trigger lama `* * * * *`. Sisakan satu Worker dan 5 cron |
| Status reminder “belum bisa dicek otomatis” | Login/API Monev gagal (fail-open). Cek log Worker, kredensial, dan kuota Browser Rendering |
| Halaman SSO `HTTP 403` | WAF memblokir. Pastikan binding `MYBROWSER` ada dan Worker sudah deploy terbaru |
| Browser Rendering `429` | Kena rate limit/kuota. Tunggu atau cek kuota 10 menit/hari |
| `Login SIAPkerja ditolak` / OTP | Cek username/password di website SSO. Bot tidak bisa melewati OTP/2FA |
| `Tanggal server ... berbeda` | Set `TZ_NAME=Asia/Jakarta`, coba lagi di jam normal |
| `Pesan ini bukan untuk hari ini` / `terlalu lama` | Kirim ulang `/absen` sebelum 23:59 WIB |
| Absensi gagal karena lokasi | Monev mewajibkan GPS. Bot tidak memalsukan lokasi; isi lewat HP/website |
| Laporan perlu revisi | Bot tidak mengedit laporan. Buka Monev → Riwayat |

Log Worker tidak memuat password, token, cookie, atau isi laporan.

## 8. Keamanan dan batasan

- Simpan kredensial hanya di Cloudflare Secrets. Jangan taruh di repo,
  `wrangler.toml`, `.env` yang di-commit, atau chat.
- `.env` dan `.dev.vars` sudah masuk `.gitignore`; batasi izin file lokal.
- Gunakan `TELEGRAM_WEBHOOK_SECRET` dan allowlist chat/user.
- Jalankan satu Worker dengan 5 cron unik. Jangan jalankan `poll` bersamaan
  dengan webhook aktif.
- Worker tidak menyimpan data; cache login dan dedup update hanya di memori
  isolate. Cloudflare bisa membuat isolate baru sehingga SSO bisa login ulang.
- API Monev tidak resmi dan bisa berubah kapan saja. Aktivitas otomatis berisiko
  melanggar ketentuan platform; isi laporan harus benar dan ditulis sendiri.

## 9. CLI dan struktur

```bash
node monev_bot.js status
node monev_bot.js test-login --debug
node monev_bot.js send-test
node monev_bot.js reminder --slot 17:00 --force
node monev_bot.js get-chat-id
node monev_bot.js poll --dry-run
node monev_bot.js poll
node monev_bot.js set-webhook --url https://.../telegram/webhook
node monev_bot.js webhook-info
node monev_bot.js delete-webhook
npm test
npm run dev
npm run deploy
```

`monev_bot.js` otomatis membaca `.env` lokal; Worker di Cloudflare hanya
membaca binding dari dashboard atau `.dev.vars` saat `wrangler dev`.

File utama:

```text
cloudflare-worker/worker.js       Worker: webhook + reminder
cloudflare-worker/browser-sso.js  login SSO via Browser Rendering
lib/bot-service.js                perintah Telegram
lib/format.js                     parsing, validasi, format pesan
lib/monev.js                      login SSO + API Monev
lib/reminder.js                   logika pengingat
lib/telegram.js                   Bot API Telegram
test/                             tes unit & integrasi
```

Endpoint Monev yang dipakai:

| Tujuan | Endpoint |
|---|---|
| Mulai login SSO | `GET /api/v1/auth/login` |
| Login SIAPkerja | `POST https://account.kemnaker.go.id/auth/login` |
| Consent SSO (jika diminta) | `GET/POST https://account.kemnaker.go.id/auth` |
| Tukar kode OAuth | `GET /api/v1/auth/login/callback` |
| Cek status hari ini | `GET /api/v1/users/me/home` |
| Kirim absensi + laporan | `POST /api/v1/attendances/with-daily-log` |

Payload absensi: `date`, `status: "PRESENT"`, `activity_log`,
`lesson_learned`, `obstacles`. Bot memeriksa hari libur, off-day, status sudah
absen, dan kesesuaian tanggal sebelum mengirim, serta tidak mengirim koordinat
GPS.
