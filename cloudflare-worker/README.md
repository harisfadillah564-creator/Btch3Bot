# Cloudflare Worker — pemicu reminder

Worker ini sekarang **khusus reminder**. Chat bot realtime (perintah `/absen`,
`/status`, dll.) ditangani **API Node.js** (`api.js`) lewat webhook Telegram,
bukan oleh Worker.

GitHub Actions `schedule` di repo ini tidak dipakai. Cloudflare memanggil Worker
hanya pada **5 jam pengingat** (UTC), lalu Worker memanggil `workflow_dispatch`
untuk `reminder.yml`.

```
Cloudflare Cron (5x sehari, UTC)
        │
        ▼
Cloudflare Worker  ──POST──►  GitHub API: workflow_dispatch
        │                         └─ reminder.yml (slot 16/17/19/20/21 WIB)
        ▼
   /health (tes konfigurasi)
```

| Waktu WIB | Waktu UTC | Yang dipicu |
|---|---|---|
| 16:00 | 09:00 | `reminder.yml` dengan `slot: "16:00"` |
| 17:00 | 10:00 | `reminder.yml` dengan `slot: "17:00"` |
| 19:00 | 12:00 | `reminder.yml` dengan `slot: "19:00"` |
| 20:00 | 13:00 | `reminder.yml` dengan `slot: "20:00"` |
| 21:00 | 14:00 | `reminder.yml` dengan `slot: "21:00"` |

Tidak ada lagi polling Telegram tiap menit dan tidak ada lagi `POLL_EVERY_MINUTES`.
Login Monev untuk `/status` dan `/absen` ditangani API realtime di server
terpisah.

---

## A. Buat token GitHub (sekali saja)

Token ini **hanya** boleh bisa memicu workflow di repo ini.

1. Buka `https://github.com/settings/tokens?type=beta`
   (**Settings → Developer settings → Personal access tokens → Fine-grained
   tokens**).
2. **Generate new token**.
3. Isi:
   - **Token name:** `monev-worker-dispatch`
   - **Expiration:** 90 days (atau sesuai selera; maksimal 1 tahun)
   - **Resource owner:** `suryaagung-Z`
   - **Repository access:** *Only select repositories* → `monev-absensi-bot`
   - **Repository permissions → Actions:** `Read and write`
     (permission `Metadata` otomatis ikut, biarkan *Read-only*)
4. **Generate token**, lalu salin token `github_pat_...`.
   Token hanya ditampilkan sekali.

> Jangan kirim token ini ke chat, README, atau commit. Tempel **langsung** di
> dashboard Cloudflare (langkah C).

---

## B. Hubungkan repo GitHub (Workers Builds)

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

   Preview build tidak dipakai (hanya ada satu Worker produksi), jadi
   toggle-nya dimatikan. `Preview command` tetap wajib diisi; perintah
   `npx wrangler versions upload` hanya akan berjalan kalau preview build
   dinyalakan nanti.

7. Klik **Deploy** dan tunggu log sampai muncul
   **“Deployed monev-absensi-bot”**.

`wrangler.toml` di root repo memberi tahu Cloudflare entry point
(`cloudflare-worker/worker.js`) dan **5 cron UTC** untuk jam reminder.
`package.json` di root menyediakan perintah `npm run deploy` dan dependency
`wrangler`.

---

## C. Simpan token sebagai secret

1. Buka **Workers & Pages** → pilih Worker `monev-absensi-bot` →
   **Settings** → **Variables and Secrets** (UI lama: **Settings → Variables**).
2. **Add** / **Add variable**:
   - **Type:** `Secret`
   - **Name:** `GITHUB_TOKEN`
   - **Value:** token `github_pat_...` dari langkah A
3. **Save and deploy**.

Secret tidak bisa dibaca lagi setelah disimpan; kalau salah, hapus dan buat
ulang.

> **Jangan** menaruh `GITHUB_TOKEN` di `wrangler.toml` atau file repo lain,
> termasuk `[vars]`. Simpan hanya sebagai Secret Cloudflare.

---

## D. Pastikan cron reminder aktif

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
   itu**. Worker baru tidak butuh bangun tiap menit dan hanya memicu pada jam
   reminder.

Kalau belum ada (misalnya deploy lama), tambahkan kelima cron tersebut secara
manual. Jangan menambah cron lain agar pesan tidak dobel.

---

## E. Verifikasi

1. Buka `https://monev-absensi-bot.<subdomain-akun>.workers.dev/health`.
   Hasil yang diharapkan:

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

   `github_token_ok: false` → token salah/kurang izin/kedaluwarsa.

2. Untuk menguji reminder tanpa menunggu jamnya, buka tab **Actions** repo →
   workflow **Reminder Absensi** → **Run workflow**, pilih slot dan centang
   **force**. Cek Telegram.
3. Untuk melihat log cron, buka Worker → **Logs**. Pada jam slot, harus muncul
   baris `[16:00 WIB] reminder 16:00 dipicu` (sesuai slot). Kalau gagal,
   cari baris `dispatch reminder.yml gagal: HTTP ...`.
4. Buka tab **Actions** setelah jam slot; harus muncul run **Reminder Absensi**
   dengan event `workflow_dispatch`.

---

## F. Tes logika Worker (opsional)

Tanpa Cloudflare dan tanpa token asli (butuh Node.js 20+):

```bash
node cloudflare-worker/worker.test.mjs
```

Harus berakhir `SEMUA TES LULUS`.

---

## Troubleshooting

| Gejala | Penyebab | Solusi |
|---|---|---|
| `/health` tidak bisa dibuka | Worker belum deploy / URL salah | Cek nama Worker dan subdomain `workers.dev` |
| `github_token_configured: false` | Secret belum tersimpan | Ulangi langkah C, pastikan nama persis `GITHUB_TOKEN` |
| `github_token_ok: false` + `HTTP 401` | Token salah/kedaluwarsa | Buat token baru, ganti secret |
| `github_token_ok: false` + `HTTP 404` | Repo salah atau token tidak punya akses | Pastikan resource owner & repo `suryaagung-Z/monev-absensi-bot` |
| `HTTP 403` saat dispatch | Izin kurang | Beri **Actions: Read and write** |
| Health OK tapi Actions kosong di jam reminder | Cron belum tersimpan / jam tidak cocok | Cek **Triggers → Cron Triggers** berisi 5 cron UTC; cek log Worker |
| Actions tetap kosong di luar jam reminder | Normal | Worker hanya jalan 5x sehari pada slot WIB |
| Masih ada trigger `* * * * *` | Sisa deploy lama | Hapus trigger lama; biarkan 5 cron reminder saja |
| Pesan reminder dobel | Ada 2 cron trigger / 2 Worker / dispatch manual bersamaan | Sisakan satu Worker dan 5 trigger unik |
| Reminder telat beberapa menit | Cron Cloudflare tidak dijamin tepat detik + antrean GitHub | Normal; jam dan slot tetap benar |
| `dispatch reminder.yml gagal` | Token/izin/repo bermasalah | Cek `github_token_ok`, izin Actions, dan log Actions |

---

## Keamanan

- Token disimpan sebagai **Secret** Cloudflare, tidak pernah masuk repo.
- Scope token: hanya repo ini, hanya `Actions: write`. Kalau bocor, dampaknya
  terbatas pada memicu workflow (yang tetap butuh Secrets Monev/Telegram).
- Ganti token sebelum kedaluwarsa (90 hari). Kalau lupa, `/health` akan
  menunjukkan `github_token_ok: false` dan tidak ada reminder otomatis baru.
- Worker hanya mengekspos `/health` (tanpa token, tanpa data pribadi).
- Chat bot realtime dan kredensial Monev/Telegram ada di API Node.js
  (`api.js`), bukan di Worker.
