# Cloudflare Worker — webhook realtime + reminder

Satu Worker (`cloudflare-worker/worker.js`) menangani seluruh operasional bot:

- `fetch()`:
  - `GET /health` — cek konfigurasi dan status Worker.
  - `POST /telegram/webhook` — menerima update Telegram realtime dan membalas
    `/absen`, `/status`, `/form`, `/help`, `/id`.
- `scheduled()`:
  - Dipicu 5 cron UTC harian, lalu langsung mengirim pesan pengingat ke
    Telegram untuk slot WIB yang sesuai.

Tidak ada server Node.js terpisah dan tidak ada polling Telegram tiap menit.

```
Telegram ──webhook HTTPS──► Cloudflare Worker ──► API Monev ──► SSO SIAPkerja
   ▲                         (fetch: webhook + /health)
   │
   └── reminder Telegram ◄── Cloudflare Cron (5x sehari, UTC)
                             (scheduled)
```

| Waktu WIB | Waktu UTC | Cron | Aksi |
|---|---|---|---|
| 16:00 | 09:00 | `0 9 * * *` | Kirim reminder slot `16:00` |
| 17:00 | 10:00 | `0 10 * * *` | Kirim reminder slot `17:00` |
| 19:00 | 12:00 | `0 12 * * *` | Kirim reminder slot `19:00` |
| 20:00 | 13:00 | `0 13 * * *` | Kirim reminder slot `20:00` |
| 21:00 | 14:00 | `0 14 * * *` | Kirim reminder slot `21:00` |

Worker memakai env binding Cloudflare untuk semua kredensial dan konfigurasi.
Kredensial Monev dipakai untuk login SSO saat `/status`, `/absen`, dan cek
status sebelum reminder. Jika login/cek status gagal, reminder tetap dikirim
generik (fail-open).

---

## A. Hubungkan repo GitHub (Workers Builds)

Cloudflare akan build dan deploy Worker langsung dari repo, jadi setiap push
ke `main` otomatis ikut men-deploy ulang.

1. Buka `https://dash.cloudflare.com` → daftar/masuk (gratis).
2. Menu **Compute (Workers)** → **Workers & Pages** → **Create**.
3. Pilih tab **Workers** → **Connect to Git**
   (di UI lain: **Import a repository**).
4. Klik **Connect GitHub** → izinkan **Cloudflare Workers GitHub App**.
   Pilih **Only select repositories** → `monev-absensi-bot` → **Install**.
5. Kembali ke Cloudflare, pilih repo **suryaagung-Z/monev-absensi-bot**.
6. Isi konfigurasi build:

   | Kolom | Nilai |
   |---|---|
   | **Project name** | `monev-absensi-bot` |
   | **Build command** | `npm install` |
   | **Deploy command** | `npm run deploy` |
   | **Preview command** | `npx wrangler versions upload` |
   | **Enable Preview Build** | **off** |
   | **Protect with Cloudflare Access** | **off** |

   `Project name` harus **sama** dengan `name` di `wrangler.toml`
   (saat ini `monev-absensi-bot`). `wrangler.toml` dan `package.json` ada di
   **root repo**, jadi **Root directory tidak perlu diisi** (biarkan kosong).

7. Klik **Deploy** dan tunggu log sampai muncul
   **“Deployed monev-absensi-bot”**.

`wrangler.toml` di root repo memberi tahu Cloudflare entry point
(`cloudflare-worker/worker.js`) dan **5 cron UTC** untuk jam reminder.
`package.json` di root menyediakan perintah `npm run deploy` dan `npm run dev`
dengan devDependency `wrangler`.

### Alternatif: deploy manual dengan Wrangler

```bash
npm install
npx wrangler login
npm run deploy
```

Untuk menjalankan Worker secara lokal:

```bash
cp .env.example .dev.vars
# edit .dev.vars, isi kredensial dan secret yang sama
npm run dev
```

`.dev.vars` sudah masuk `.gitignore`; jangan pernah di-commit. Worker lokal
biasanya tersedia di `http://localhost:8787`. Di produksi, Worker tetap
membaca binding dari dashboard Cloudflare, bukan file `.dev.vars`.

---

## B. Isi secrets dan variabel Worker

1. Buka **Workers & Pages** → pilih Worker `monev-absensi-bot` →
   **Settings** → **Variables and Secrets** (UI lama: **Settings → Variables**).
2. Tambahkan kredensial sebagai **Secret**:

   | Nama | Isi | Wajib |
   |---|---|---|
   | `MONEV_USERNAME` | NIK / email / no. HP SIAPkerja | Ya untuk `/status`, `/absen`, dan reminder berstatus |
   | `MONEV_PASSWORD` | Password SIAPkerja | Ya untuk `/status`, `/absen`, dan reminder berstatus |
   | `TELEGRAM_BOT_TOKEN` | Token dari BotFather | Ya |
   | `TELEGRAM_CHAT_ID` | Chat ID angka | Ya untuk balasan dan reminder |
   | `TELEGRAM_WEBHOOK_SECRET` | Rahasia 1–256 karakter `A-Za-z0-9_-` | **Sangat disarankan** |
   | `TELEGRAM_ALLOWED_USER_ID` | User ID Telegram kamu | Tidak |

   **Penting:** untuk semua nama di tabel atas, pilih jenis **Secret** (ikon
   gembok), **bukan Variable/Text**. Kalau disimpan sebagai Variable biasa,
   nilainya terlihat di dashboard/log build dan akan terhapus setiap
   `wrangler deploy`.

3. Variabel non-rahasia `DRY_RUN`, `SKIP_WEEKEND`, dan `SKIP_IF_DONE` sudah
   dideklarasikan di `[vars]` pada `wrangler.toml` agar tidak ikut terhapus
   saat deploy. Ubah nilainya di `wrangler.toml`, lalu commit dan push.
   Variabel opsional lain:

   | Nama | Default | Arti |
   |---|---|---|
   | `MAX_MESSAGE_AGE_HOURS` | `12` | Batas umur pesan `/absen` agar tidak salah tanggal |
   | `TZ_NAME` | `Asia/Jakarta` | Zona waktu perhitungan tanggal dan slot |
   | `MONEV_API_BASE`, `MONEV_APP_BASE`, `MONEV_SSO_BASE` | domain resmi | Override domain Monev bila berubah |

   `wrangler.toml` juga mendeklarasikan `[secrets] required`, sehingga
   `wrangler deploy` akan gagal dengan pesan jelas jika ada Secret wajib yang
   belum diisi.

4. Klik **Save and deploy**.

Buat secret webhook dengan:

```bash
openssl rand -hex 32
```

Secret tidak bisa dibaca lagi setelah disimpan; kalau salah, hapus dan buat
ulang. Jangan menaruh kredensial di `wrangler.toml` atau file repo lain,
termasuk `[vars]`. Jangan pernah menempelkan nilai secret ke chat, issue, atau
log.

Catatan:

- Kalau `TELEGRAM_WEBHOOK_SECRET` diisi, seluruh request ke
  `/telegram/webhook` wajib membawa header
  `X-Telegram-Bot-Api-Secret-Token` yang sama. Worker membandingkannya secara
  constant-time dan menolak yang salah dengan `401`.
- Kalau `TELEGRAM_WEBHOOK_SECRET` kosong, verifikasi secret dilewati. Ini
  memudahkan setup awal, tetapi sangat disarankan mengisinya.
- `TELEGRAM_CHAT_ID` kosong membuat hanya `/start` dan `/id` yang dilayani;
  perintah lain dibalas "Bot belum dikonfigurasi".
- `TELEGRAM_ALLOWED_USER_ID` opsional sebagai lapisan pengaman tambahan di
  atas allowlist chat.
- Worker memakai binding **Browser Rendering** `MYBROWSER` (dideklarasikan di
  `wrangler.toml`) khusus untuk melewati halaman login SSO, karena WAF Monev
  memblokir `fetch()` Worker langsung ke `account.kemnaker.go.id` dengan HTTP
  403. Panggilan API Monev tetap memakai `fetch()` biasa.
- Paket gratis Cloudflare memberi kuota Browser Rendering 10 menit/hari dan
  batas 1 browser baru per 20 detik; cukup untuk bot pribadi. Kredensial
  diketik ke form SSO di dalam browser dan tidak ditulis ke log.

---

## C. Pastikan cron reminder aktif

Cron sudah dideklarasikan di `wrangler.toml`, jadi **ikut dibuat saat deploy**:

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

Cek sekali:

1. Worker → **Settings** → **Triggers** → **Cron Triggers**.
2. Harus ada **5** baris cron sesuai daftar di atas.
3. Kalau versi lama Worker masih punya trigger `* * * * *`, **hapus trigger
   itu**. Worker baru tidak butuh bangun tiap menit dan hanya mengirim
   reminder pada 5 slot WIB.

Kalau belum ada (misalnya deploy lama), tambahkan kelima cron tersebut secara
manual. Jangan menambah cron lain agar reminder tidak dobel.

`wrangler.toml` sengaja hanya berisi 5 cron tersebut; Worker juga memeriksa
jam WIB dari `scheduledTime` dan mengabaikan waktu yang bukan slot, sebagai
pengaman tambahan.

---

## D. Daftarkan webhook Telegram

Jalankan dari root repo. CLI memakai `.env` lokal atau environment variable
(lihat `.env.example`):

```bash
node monev_bot.js set-webhook \
  --url https://monev-absensi-bot.<subdomain-akun>.workers.dev/telegram/webhook
```

Atau dengan env `WEBHOOK_URL`:

```bash
WEBHOOK_URL=https://monev-absensi-bot.<subdomain-akun>.workers.dev/telegram/webhook \
  node monev_bot.js set-webhook
```

- URL harus HTTPS dan bisa diakses publik.
- `TELEGRAM_WEBHOOK_SECRET` di CLI harus sama persis dengan Secret Worker.
- `set-webhook` memanggil Bot API `setWebhook` dengan `allowed_updates:
  ["message"]` dan `secret_token` bila secret diisi, lalu menampilkan
  `getWebhookInfo`.

Cek info webhook:

```bash
node monev_bot.js webhook-info
```

Hapus webhook (misalnya untuk beralih ke `poll` manual):

```bash
node monev_bot.js delete-webhook
```

> Saat webhook aktif, `node monev_bot.js poll` dan `get-chat-id` akan gagal
> dengan `409 Conflict` karena keduanya memakai `getUpdates`. Itu normal.

---

## E. Verifikasi

1. Buka `https://monev-absensi-bot.<subdomain-akun>.workers.dev/health`.
   Hasil yang diharapkan:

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
   - `telegram_configured: false` → `TELEGRAM_BOT_TOKEN` atau
     `TELEGRAM_CHAT_ID` belum diisi.
   - `monev_configured: false` → `MONEV_USERNAME` atau `MONEV_PASSWORD` belum
     diisi.
   - `dry_run: true` → `/absen` masih hanya validasi.

2. Kirim `/id` lalu `/status` ke bot. Pastikan Worker membalas dalam hitungan
   detik.
3. Untuk mencoba reminder tanpa menunggu jadwal, jalankan CLI lokal (memakai
   kredensial yang sama di `.env`):

   ```bash
   node monev_bot.js reminder --slot 17:00 --force
   ```

4. Untuk melihat log Worker: buka Worker → **Logs** (atau **Real-time Logs**).
   Pada jam slot, log akan menampilkan `Pengingat 17:00 WIB terkirim.` atau
   pesan lewati seperti `Weekend: pengingat dilewati` / `Sudah absen:
   pengingat dilewati`.

---

## F. Tes logika Worker lokal

Butuh Node.js 20+. Dari root repo:

```bash
npm test
```

Atau khusus tes Worker:

```bash
node --test test/worker.test.js
```

Tes Worker mencakup route `/health`, validasi secret dan JSON, ukuran body,
dedup `update_id`, antrean berurutan, `waitUntil`, allowlist chat/user,
`DRY_RUN`, batas umur pesan, pengiriman reminder 5 slot, pelewatan
weekend/libur/sudah absen, fail-open Monev, error Telegram/konfigurasi, dan
integrasi default factory dengan fetch Telegram/Monev tiruan.

---

## Troubleshooting

| Gejala | Penyebab | Solusi |
|---|---|---|
| `/health` tidak bisa dibuka | Worker belum deploy / URL salah | Cek nama Worker dan subdomain `workers.dev` |
| `telegram_configured: false` | Token bot/chat ID belum tersimpan | Isi `TELEGRAM_BOT_TOKEN` dan `TELEGRAM_CHAT_ID` di Settings → Variables and Secrets, Save and deploy |
| `monev_configured: false` | Kredensial Monev belum tersimpan | Isi `MONEV_USERNAME` dan `MONEV_PASSWORD`, Save and deploy |
| `webhook_secret_configured: false` | Secret webhook belum diisi | Isi `TELEGRAM_WEBHOOK_SECRET`, Save and deploy, lalu jalankan ulang `set-webhook` |
| Webhook ditolak `401 unauthorized` | Secret Worker ≠ secret saat `set-webhook` | Samakan, Save and deploy, jalankan ulang `set-webhook` |
| Bot diam saja | Webhook belum terdaftar / URL salah / chat atau user tidak diizinkan | Cek `webhook-info` dan log Worker; pastikan `TELEGRAM_CHAT_ID` (dan `TELEGRAM_ALLOWED_USER_ID` bila diisi) benar |
| Bot membalas `Bot belum dikonfigurasi` | `TELEGRAM_CHAT_ID` kosong | Isi chat ID di Worker; kirim `/id` untuk melihat ID |
| Health OK tapi cron tidak jalan | Cron belum tersimpan / jam tidak cocok | Cek **Triggers → Cron Triggers** berisi 5 cron UTC |
| Reminder otomatis tidak masuk padahal CLI manual masuk | Binding Worker beda, weekend, libur, atau sudah absen | Cek `/health`, log Worker, `SKIP_WEEKEND`/`SKIP_IF_DONE`; coba CLI `reminder --slot ... --force` |
| Reminder berisi "belum bisa dicek otomatis" | Kredensial Monev kosong atau login/API gagal (fail-open) | Cek log Worker dan `MONEV_USERNAME`/`MONEV_PASSWORD`; reminder tetap dikirim agar tidak lupa |
| Reminder telat beberapa menit | Cron Cloudflare tidak dijamin tepat detik | Normal; jam dan slot tetap benar |
| Pesan reminder dobel | Ada 2 Worker, 2 cron trigger, atau trigger `* * * * *` lama | Sisakan satu Worker dan 5 trigger unik |
| Masih ada trigger `* * * * *` | Sisa deploy lama | Hapus trigger lama; biarkan 5 cron reminder saja |
| `409 Conflict` saat poll | Webhook Telegram aktif | Pakai Worker realtime, atau `delete-webhook` dulu sebelum `poll` |
| `Halaman SSO tidak bisa dibuka (HTTP 403; ... cf-ray ...)` | WAF Monev memblokir subrequest Worker ke SSO | Pastikan binding `MYBROWSER` ada dan deploy terbaru dipakai; Worker otomatis login SSO lewat Browser Rendering. Jika masih muncul, cek log Worker dan kuota Browser Rendering |
| `Unable to create new browser: code: 429` | Kuota/rate limit Browser Rendering tercapai | Tunggu beberapa detik (batas 1 browser baru/20 detik) atau cek kuota 10 menit/hari di dashboard Cloudflare |
| `Login SIAPkerja ditolak` | Username/password salah | Cek kredensial Monev; coba login manual di website SSO |
| `Tanggal server ... berbeda` | Tanggal server Monev tidak sama dengan tanggal WIB | Set `TZ_NAME=Asia/Jakarta`; coba lagi di jam normal |
| `Pesan ini bukan untuk hari ini` | Pesan `/absen` diproses setelah tengah malam | Kirim ulang sebelum 23:59 WIB |
| `Pesan ini sudah terlalu lama` | Pesan tertunda > `MAX_MESSAGE_AGE_HOURS` | Kirim ulang `/absen` |
| Absensi gagal karena lokasi | Monev mewajibkan GPS | Bot tidak memalsukan lokasi; isi lewat HP/website |

Untuk error tak terduga, buka **Logs** Worker. Log tidak memuat password,
token, cookie, maupun isi laporan.

---

## Keamanan dan batasan

- Simpan kredensial hanya sebagai **Secret** Cloudflare; jangan pernah masuk
  repo, `wrangler.toml`, `.dev.vars` yang di-commit, atau chat.
- Gunakan `TELEGRAM_WEBHOOK_SECRET` dan allowlist chat/user. Worker
  memverifikasi secret webhook secara constant-time dan memproses update
  secara berurutan.
- `/health` hanya mengembalikan status konfigurasi boolean, jam WIB, dan daftar
  slot/cron; tidak pernah mengembalikan secret atau data pribadi.
- Worker memakai memori isolate untuk cache login Monev dan dedup `update_id`.
  Tidak ada database/KV. Cloudflare dapat membuat isolate baru, sehingga login
  SSO bisa terjadi lebih dari sekali dan dedup hanya berlaku per isolate.
- Jalankan satu Worker dengan 5 cron unik. Jangan menjalankan `poll` lokal
  bersamaan dengan webhook aktif.
- Bot memakai endpoint tidak resmi Monev dan tidak mengirim koordinat GPS.
  Perubahan API, WAF, atau kebijakan akun dapat menghentikan bot.
- Aktivitas otomatis berisiko melanggar ketentuan platform; isi laporan harus
  benar dan ditulis sendiri.
