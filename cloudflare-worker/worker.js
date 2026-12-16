/**
 * Cloudflare Worker — pemicu reminder absensi Monev (reminder-only).
 *
 * Cron di wrangler.toml hanya aktif 5x sehari pada slot WIB:
 *   09:00 UTC = 16:00 WIB
 *   10:00 UTC = 17:00 WIB
 *   12:00 UTC = 19:00 WIB
 *   13:00 UTC = 20:00 WIB
 *   14:00 UTC = 21:00 WIB
 *
 * Worker tidak lagi polling Telegram tiap menit. Chat bot realtime
 * ditangani API Node.js (api.js) lewat webhook Telegram.
 *
 * Secret yang dibutuhkan: GITHUB_TOKEN
 *   Fine-grained PAT, hanya repo ini, izin "Actions: Read and write".
 */

const OWNER = "suryaagung-Z";
const REPO = "monev-absensi-bot";
const REF = "main";
const REMINDER_SLOTS = ["16:00", "17:00", "19:00", "20:00", "21:00"];
const REMINDER_CRONS_UTC = [
  "0 9 * * *",
  "0 10 * * *",
  "0 12 * * *",
  "0 13 * * *",
  "0 14 * * *",
];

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
    if (!REMINDER_SLOTS.includes(t.time)) {
      return;
    }

    try {
      // `force` sengaja tidak dikirim supaya memakai default `false`
      // (input boolean via API rawan salah tafsir string "false").
      await dispatchWithRetry(env, "reminder.yml", { slot: t.time });
      console.log(`[${t.time} WIB] reminder ${t.time} dipicu`);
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
      mode: "reminder-only",
      wib: t.time,
      reminder_slots: REMINDER_SLOTS,
      reminder_crons_utc: REMINDER_CRONS_UTC,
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
