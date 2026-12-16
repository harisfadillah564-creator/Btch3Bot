/**
 * Cloudflare Worker — pemicu bot absensi Monev.
 *
 * Kenapa ada Worker ini?
 * Trigger `schedule` GitHub Actions di repo ini tidak pernah berjalan
 * (0 run otomatis selama >22 jam, bahkan setelah workflow di-save ulang).
 * Worker ini menggantikannya: Cloudflare memanggil Worker tiap menit,
 * lalu Worker memanggil `workflow_dispatch` GitHub.
 *
 * Yang dilakukan tiap menit (waktu WIB, UTC+7):
 *   - 16:00 / 17:00 / 19:00 / 20:00 / 21:00 → dispatch reminder.yml
 *   - menit genap lainnya                     → dispatch bot.yml (mode poll)
 *
 * Secret yang dibutuhkan: GITHUB_TOKEN
 *   Fine-grained PAT, hanya repo ini, izin "Actions: Read and write".
 */

const OWNER = "suryaagung-Z";
const REPO = "monev-absensi-bot";
const REF = "main";
const POLL_EVERY_MINUTES = 2;
const REMINDER_SLOTS = ["16:00", "17:00", "19:00", "20:00", "21:00"];

const API = "https://api.github.com";

function wibParts(date) {
  // Geser ke UTC+7 lalu baca komponen UTC → jam WIB tanpa library.
  const d = new Date(date.getTime() + 7 * 60 * 60 * 1000);
  const hh = String(d.getUTCHours()).padStart(2, "0");
  const mm = String(d.getUTCMinutes()).padStart(2, "0");
  return { hh, mm, time: `${hh}:${mm}` };
}

function githubHeaders(env) {
  return {
    Authorization: `Bearer ${env.GITHUB_TOKEN}`,
    Accept: "application/vnd.github+json",
    "X-GitHub-Api-Version": "2022-11-28",
    "User-Agent": "monev-absensi-cron",
    "Content-Type": "application/json",
  };
}

async function dispatch(env, workflow, inputs) {
  const res = await fetch(
    `${API}/repos/${OWNER}/${REPO}/actions/workflows/${workflow}/dispatches`,
    {
      method: "POST",
      headers: githubHeaders(env),
      body: JSON.stringify({ ref: REF, inputs }),
    },
  );
  if (res.status !== 204) {
    const body = await res.text();
    throw new Error(
      `dispatch ${workflow} gagal: HTTP ${res.status} ${body.slice(0, 300)}`,
    );
  }
}

async function dispatchWithRetry(env, workflow, inputs, attempts = 3) {
  let lastError;
  for (let i = 0; i < attempts; i += 1) {
    try {
      return await dispatch(env, workflow, inputs);
    } catch (err) {
      lastError = err;
      if (i < attempts - 1) {
        await new Promise((resolve) => setTimeout(resolve, 2000));
      }
    }
  }
  throw lastError;
}

export default {
  async scheduled(controller, env) {
    const t = wibParts(new Date(controller.scheduledTime));

    try {
      if (REMINDER_SLOTS.includes(t.time)) {
        // `force` sengaja tidak dikirim supaya memakai default `false`
        // (input boolean via API rawan salah tafsir string "false").
        await dispatchWithRetry(env, "reminder.yml", { slot: t.time });
        console.log(`[${t.time} WIB] reminder ${t.time} dipicu`);
        return;
      }

      if (Number(t.mm) % POLL_EVERY_MINUTES === 0) {
        await dispatchWithRetry(env, "bot.yml", { mode: "poll" });
        console.log(`[${t.time} WIB] poll dipicu`);
      }
    } catch (err) {
      console.error(`[${t.time} WIB] ${err.message}`);
      throw err;
    }
  },

  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname !== "/health") {
      return new Response("Not found. Buka /health\n", { status: 404 });
    }

    const t = wibParts(new Date());
    const info = {
      ok: true,
      wib: t.time,
      poll_every_minutes: POLL_EVERY_MINUTES,
      reminder_slots: REMINDER_SLOTS,
      github_token_configured: Boolean(env.GITHUB_TOKEN),
    };

    // Cek token tanpa mengirim workflow: cukup baca metadata repo.
    if (env.GITHUB_TOKEN) {
      const res = await fetch(`${API}/repos/${OWNER}/${REPO}`, {
        headers: githubHeaders(env),
      });
      info.github_token_ok = res.ok;
      if (!res.ok) info.github_error = `HTTP ${res.status}`;
    }

    return Response.json(info);
  },
};
