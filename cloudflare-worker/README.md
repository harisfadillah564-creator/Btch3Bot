# Cloudflare Worker — Webhook + Reminder

Satu Worker (`cloudflare-worker/worker.js`) menangani seluruh bot:

- `GET /health` — status konfigurasi Worker.
- `POST /telegram/webhook` — membalas `/absen`, `/ai`, `/status`, `/help`, `/id`.
- `scheduled()` — mengirim reminder pada 5 slot WIB lewat cron UTC.

```text
Telegram ──webhook──► Worker ──► API Monev ──► SSO SIAPkerja
   ▲                    │
   └── reminder ◄── Cron (5× sehari)
```

Kredensial Monev dipakai untuk login SSO saat `/status`, `/absen`, dan cek
status sebelum reminder. Jika login gagal, reminder tetap dikirim generik
(fail-open). Fitur `/ai` memakai OpenCode API; pilihan model dan sesi/pratinjau
AI disimpan di KV (`STATE_KV`) dengan fallback in-memory bila binding belum ada.

## Cron reminder

| WIB | UTC | Cron |
|---|---|---|
| 16:00 | 09:00 | `0 9 * * *` |
| 17:00 | 10:00 | `0 10 * * *` |
| 19:00 | 12:00 | `0 12 * * *` |
| 20:00 | 13:00 | `0 13 * * *` |
| 21:00 | 14:00 | `0 14 * * *` |

Cron sudah dideklarasikan di `wrangler.toml` dan ikut dibuat saat deploy.
Cek di Worker → **Settings** → **Triggers** → **Cron Triggers**: harus ada 5
cron tersebut. Hapus trigger lama `* * * * *` jika masih ada.

## KV state AI

1. Buat namespace di Dashboard → **Storage & Databases** → **KV** (atau
   `npx wrangler kv namespace create STATE_KV`).
2. Isi ID-nya di `wrangler.toml`:

   ```toml
   [[kv_namespaces]]
   binding = "STATE_KV"
   id = "<ID_NAMESPACE_KV>"
   ```

3. Deploy ulang dan cek `/health` → `state_kv_configured: true`.

KV menyimpan pilihan model (`monev:model:<chatId>`) dan sesi/pratinjau AI
(`monev:session:<chatId>`). Tanpa binding, state fallback ke memori isolate.

## Deploy via Workers Builds

Setiap push ke `main` otomatis deploy ulang.

1. Cloudflare Dashboard → **Workers & Pages** → **Create**.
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

   `Project name` harus sama dengan `name` di `wrangler.toml`. Root directory
   biarkan kosong.

4. Klik **Deploy** dan tunggu sampai selesai.

### Deploy manual / lokal

```bash
npm install
npx wrangler login
npm run deploy
```

Worker lokal:

```bash
cp .env.example .dev.vars
# isi kredensial di .dev.vars
npm run dev
```

`.dev.vars` tidak boleh di-commit. Worker produksi membaca binding dari
dashboard Cloudflare, bukan `.dev.vars`.

## Secrets dan variabel

Buka Worker → **Settings** → **Variables and Secrets**. Semua kredensial harus
berjenis **Secret** (ikon gembok), bukan Variable/Text:

| Nama | Isi | Wajib |
|---|---|---|
| `MONEV_USERNAME` | NIK / email / no. HP SIAPkerja | Ya |
| `MONEV_PASSWORD` | Password SIAPkerja | Ya |
| `TELEGRAM_BOT_TOKEN` | Token BotFather | Ya |
| `TELEGRAM_CHAT_ID` | Chat ID angka | Ya |
| `TELEGRAM_WEBHOOK_SECRET` | String acak `A-Za-z0-9_-` | Disarankan |
| `TELEGRAM_ALLOWED_USER_ID` | User ID Telegram | Opsional |
| `OPENCODE_API_KEY` | API key OpenCode Console (`oc_sk_...`) | Untuk fitur `/ai` |

Buat secret webhook:

```bash
openssl rand -hex 32
```

Variabel non-rahasia di `[vars]` `wrangler.toml`:

| Nama | Default | Fungsi |
|---|---|---|
| `DRY_RUN` | `true` | `true` = `/absen` hanya validasi; set `false` untuk kirim nyata |
| `SKIP_WEEKEND` | `true` | Lewati reminder Sabtu/Minggu |
| `SKIP_IF_DONE` | `true` | Lewati reminder jika sudah absen |

Variabel opsional lain:

| Nama | Default | Fungsi |
|---|---|---|
| `MAX_MESSAGE_AGE_HOURS` | `12` | Tolak `/absen` yang lebih tua |
| `TZ_NAME` | `Asia/Jakarta` | Zona waktu tanggal dan slot |
| `OPENCODE_MODEL` | `deepseek-v4.1-flash` | Model default `/ai` |
| `OPENCODE_MAX_OUTPUT_TOKENS` | `2048` | Batas token output AI |
| `MONEV_API_BASE`, `MONEV_APP_BASE`, `MONEV_SSO_BASE` | domain resmi | Override domain Monev |

Setelah mengisi/mengubah secret: **Save and deploy**. `wrangler.toml` juga
mendeklarasikan `[secrets] required`, jadi deploy gagal jika secret wajib belum
diisi.

Catatan:

- `TELEGRAM_CHAT_ID` kosong: hanya `/start` dan `/id` yang dilayani.
- Secret webhook harus sama persis antara Worker dan CLI `set-webhook`.
- Worker memakai binding **Browser Rendering** `MYBROWSER` untuk login SSO
  karena WAF Monev memblokir `fetch()` Worker ke `account.kemnaker.go.id`.
  Panggilan API Monev tetap memakai `fetch()`.
- Worker ditempatkan di region `aws:ap-southeast-1` (Singapura) agar tidak
  terkena blokir egress Jakarta.
- Kuota gratis Browser Rendering: 10 menit/hari dan 1 browser baru per 20
  detik. Kredensial diketik di form SSO dalam browser dan tidak masuk log.
- `/ai` mengambil katalog model OpenCode Models dan Go; model Go diprioritaskan
  jika tersedia. Model gratis yang hanya untuk aplikasi OpenCode tidak
  ditampilkan. Model aktif ditampilkan di `/model`, `/models`, `/help`,
  pratinjau `/ai`, dan respon `/kirim`.

## Daftarkan webhook Telegram

Jalankan dari root repo (memakai `.env` lokal atau environment variable):

```bash
node monev_bot.js set-webhook \
  --url https://monev-absensi-bot.<subdomain-akun>.workers.dev/telegram/webhook
```

Atau:

```bash
WEBHOOK_URL=https://monev-absensi-bot.<subdomain-akun>.workers.dev/telegram/webhook \
  node monev_bot.js set-webhook
```

Cek dan hapus webhook:

```bash
node monev_bot.js webhook-info
node monev_bot.js delete-webhook
```

Saat webhook aktif, `poll` dan `get-chat-id` gagal `409 Conflict` karena
keduanya memakai `getUpdates`. Itu normal.

`set-webhook` mendaftarkan update `message` dan `callback_query` untuk tombol
inline (`/help`, `/status`, pratinjau `/ai`). Setelah deploy perubahan tombol,
jalankan ulang `set-webhook` agar Telegram mengirim update tombol.

## Verifikasi

1. Buka `https://monev-absensi-bot.<subdomain>.workers.dev/health`. Pastikan:

   - `webhook_secret_configured`: `TELEGRAM_WEBHOOK_SECRET` terisi.
   - `telegram_configured`: token bot dan chat ID terisi.
   - `monev_configured`: kredensial Monev terisi.
   - `ai_configured`: `OPENCODE_API_KEY` terisi.
   - `default_ai_model`: model default `/ai`.
   - `state_kv_configured`: binding `STATE_KV` terpasang.
   - `dry_run`: `true` berarti `/absen` masih mode uji.

2. Kirim `/id` dan `/status` ke bot; pastikan dibalas dalam hitungan detik.
3. Tes `/ai catatan aktivitas`, cek pratinjau, lalu `/kirim` atau `/batal`.
   `/models` untuk daftar model bernomor, `/model <nomor>` untuk memilih.
4. Tes `/absen` dengan `DRY_RUN=true`, lalu set `false` dan kirim ulang untuk
   pengiriman sungguhan.
5. Tes reminder manual:

   ```bash
   node monev_bot.js reminder --slot 17:00 --force
   ```

6. Log Worker ada di Worker → **Logs** / **Real-time Logs**. Contoh log:
   `Pengingat 17:00 WIB terkirim.`, `Weekend: pengingat dilewati.`,
   `Sudah absen: pengingat dilewati.`

## Tes lokal

```bash
npm test
node --test test/worker.test.js
```

Tes Worker mencakup `/health`, validasi secret/JSON/ukuran body, dedup
`update_id`, antrean, `waitUntil`, allowlist, `DRY_RUN`, batas umur pesan,
reminder 5 slot, pelewatan weekend/libur/sudah absen, fail-open Monev, error
Telegram, dan integrasi factory default.

## Troubleshooting

| Gejala | Penyebab / solusi |
|---|---|
| `/health` tidak bisa dibuka | Worker belum deploy atau URL salah |
| Flag `/health` `false` | Secret terkait belum tersimpan. Isi sebagai Secret, Save and deploy |
| `401 unauthorized` di webhook | Secret Worker ≠ secret `set-webhook`. Samakan lalu ulangi `set-webhook` |
| Bot diam saja | Cek `webhook-info`, URL webhook, allowlist chat/user, dan log Worker |
| `Bot belum dikonfigurasi` | `TELEGRAM_CHAT_ID` kosong. Isi secret, Save and deploy |
| AI `OPENCODE_API_KEY belum diisi` | Pastikan `OPENCODE_API_KEY` berjenis **Secret** (bukan Variable/Text), atau jalankan `npx wrangler secret put OPENCODE_API_KEY`; Variable/Text ditimpa saat deploy |
| AI `Saldo/kredit OpenCode tidak cukup` | Model butuh saldo; pilih model Go via `/models` atau isi saldo |
| AI `Akses model ditolak` | Model gratis hanya untuk aplikasi OpenCode; pilih model lain |
| Model/sesi AI kembali ke default | Cek `/health` `state_kv_configured`; aktifkan binding `STATE_KV` |
| `/models` kosong/error | Cek key/permission `Models only` dan log Worker |
| Cron tidak jalan | Cek **Triggers → Cron Triggers** berisi 5 cron UTC |
| Reminder tidak masuk | Cek binding Worker, weekend/libur, `SKIP_IF_DONE`, dan log Worker |
| Reminder dobel | Ada 2 Worker, 2 cron, atau trigger lama `* * * * *`. Sisakan 1 Worker + 5 cron |
| Reminder “belum bisa dicek otomatis” | Kredensial kosong atau login/API gagal (fail-open). Cek log Worker |
| SSO `HTTP 403` | Pastikan binding `MYBROWSER` ada dan deploy terbaru dipakai |
| Browser `429` | Kena rate limit/kuota Browser Rendering. Tunggu atau cek kuota harian |
| `Login SIAPkerja ditolak` | Username/password salah. Coba login manual di SSO |
| `Tanggal server ... berbeda` | Set `TZ_NAME=Asia/Jakarta`, coba lagi |
| `Pesan ... bukan untuk hari ini` / `terlalu lama` | Kirim ulang `/absen` sebelum 23:59 WIB |
| `409 Conflict` saat poll | Webhook aktif. Pakai Worker realtime atau `delete-webhook` dulu |
| Absensi gagal karena lokasi | Monev mewajibkan GPS; bot tidak memalsukan lokasi |

Log tidak memuat password, token, cookie, maupun isi laporan.

## Keamanan dan batasan

- Simpan kredensial hanya sebagai Secret Cloudflare; jangan masukkan ke repo,
  `wrangler.toml`, `.dev.vars` yang di-commit, atau chat.
- Gunakan `TELEGRAM_WEBHOOK_SECRET` dan allowlist chat/user. Worker
  memverifikasi secret secara constant-time dan memproses update berurutan.
- `/health` hanya mengembalikan status konfigurasi, jam WIB, dan daftar
  slot/cron; tidak pernah mengembalikan secret atau data pribadi.
- KV (`STATE_KV`) menyimpan pilihan model dan sesi/pratinjau AI, bukan
  kredensial atau laporan Monev. Cache login dan dedup `update_id` tetap di
  memori isolate; Cloudflare bisa membuat isolate baru sehingga SSO login
  ulang.
- Jalankan satu Worker dengan 5 cron unik, dan jangan jalankan `poll` lokal
  bersamaan dengan webhook aktif.
- Bot memakai endpoint tidak resmi dan tidak mengirim koordinat GPS.
  Perubahan API, WAF, atau kebijakan akun bisa menghentikan bot.
