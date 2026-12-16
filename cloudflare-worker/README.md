# Cloudflare Worker — pemicu bot

GitHub Actions `schedule` di repo ini **tidak pernah berjalan** (0 run otomatis
selama >22 jam, bahkan setelah workflow di-save ulang). Worker ini
menggantikannya: Cloudflare memanggil Worker **tiap menit**, lalu Worker
memanggil `workflow_dispatch` GitHub.

```
Cloudflare Cron (* * * * *)
        │
        ▼
Cloudflare Worker  ──POST──►  GitHub API: workflow_dispatch
        │                         ├─ bot.yml      (mode poll, tiap 2 menit)
        │                         └─ reminder.yml (16/17/19/20/21 WIB)
        ▼
   /health (tes konfigurasi)
```

| Waktu WIB | Yang dipicu |
|---|---|
| 16:00, 17:00, 19:00, 20:00, 21:00 | `reminder.yml` dengan `slot` sesuai jam |
| Menit genap lainnya (00, 02, 04, …) | `bot.yml` mode `poll` |

Menit ganjil sengaja kosong agar run poll tidak menumpuk. Ubah
`POLL_EVERY_MINUTES` di `worker.js` kalau mau lebih cepat/lambat.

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
(`cloudflare-worker/worker.js`) dan cron `* * * * *`. `package.json` di root
menyediakan perintah `npm run deploy` dan dependency `wrangler`.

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

---

## D. Pastikan cron aktif

Cron sudah dideklarasikan di `wrangler.toml`, jadi **ikut dibuat saat deploy**.
Cek sekali:

1. Worker → **Settings** → **Triggers** → **Cron Triggers**.
2. Harus ada satu baris: `* * * * *`.

Kalau belum ada (misalnya deploy lama), klik **Add Cron Trigger**, isi
`* * * * *`, lalu **Add**. Cukup **satu** trigger; jangan menambah yang lain
agar pesan tidak dobel.

---

## E. Verifikasi

1. Buka `https://monev-absensi-cron.<subdomain-akun>.workers.dev/health`.
   Hasil yang diharapkan:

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

   `github_token_ok: false` → token salah/kurang izin/kedaluwarsa.

2. Tunggu 1–3 menit, buka tab **Actions** repo. Harus muncul run
   **Bot Absensi Telegram** dengan event `workflow_dispatch` (bukan
   `schedule`).
3. Kalau tidak muncul, buka Worker → **Logs** dan cari baris
   `dispatch ... gagal: HTTP ...`.

---

## F. Tes logika Worker (opsional)

Tanpa Cloudflare dan tanpa token asli (butuh Node.js 18+):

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
| Health OK tapi Actions kosong | Cron belum tersimpan | Cek **Triggers → Cron Triggers** berisi `* * * * *` |
| Pesan reminder dobel | Ada 2 cron trigger / 2 Worker | Sisakan satu trigger dan satu Worker |
| Reminder telat 1–2 menit | Cron Cloudflare tidak dijamin tepat detik | Normal; jam tetap sama |

---

## Keamanan

- Token disimpan sebagai **Secret** Cloudflare, tidak pernah masuk repo.
- Scope token: hanya repo ini, hanya `Actions: write`. Kalau bocor, dampaknya
  terbatas pada memicu workflow (yang tetap butuh Secrets Monev/Telegram).
- Ganti token sebelum kedaluwarsa (90 hari). Kalau lupa, `/health` akan
  menunjukkan `github_token_ok: false` dan tidak ada run baru.
- Worker hanya mengekspos `/health` (tanpa token, tanpa data pribadi).
