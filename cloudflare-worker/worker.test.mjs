// Tes logika Worker tanpa Cloudflare dan tanpa token asli.
// Jalankan: node cloudflare-worker/worker.test.mjs
import worker from "./worker.js";

let calls = [];
globalThis.fetch = async (url, opts = {}) => {
  calls.push({
    url: String(url),
    method: opts.method || "GET",
    body: opts.body ? JSON.parse(opts.body) : null,
  });
  if (String(url).includes("/dispatches")) {
    return new Response(null, { status: 204 });
  }
  return new Response(JSON.stringify({ full_name: "suryaagung-Z/monev-absensi-bot" }), {
    status: 200,
    headers: { "content-type": "application/json" },
  });
};

const env = { GITHUB_TOKEN: "dummy" };
const ts = (hh, mm) => Date.UTC(2026, 11, 16, hh - 7, mm, 0);

const cases = [
  { wib: "16:00", want: "reminder.yml", inputs: { slot: "16:00" } },
  { wib: "17:00", want: "reminder.yml", inputs: { slot: "17:00" } },
  { wib: "19:00", want: "reminder.yml", inputs: { slot: "19:00" } },
  { wib: "20:00", want: "reminder.yml", inputs: { slot: "20:00" } },
  { wib: "21:00", want: "reminder.yml", inputs: { slot: "21:00" } },
  { wib: "16:01", want: null },
  { wib: "16:02", want: "bot.yml", inputs: { mode: "poll" } },
  { wib: "16:03", want: null },
  { wib: "08:58", want: "bot.yml", inputs: { mode: "poll" } },
  { wib: "09:00", want: "bot.yml", inputs: { mode: "poll" } },
  { wib: "23:58", want: "bot.yml", inputs: { mode: "poll" } },
  { wib: "00:00", want: "bot.yml", inputs: { mode: "poll" } },
];

let failed = 0;
for (const c of cases) {
  calls = [];
  const [hh, mm] = c.wib.split(":").map(Number);
  await worker.scheduled({ scheduledTime: ts(hh, mm) }, env);
  const got = calls[0];

  if (c.want === null) {
    if (calls.length !== 0) {
      failed += 1;
      console.log(`FAIL ${c.wib}: harusnya tidak dispatch, tapi ${got.url}`);
    } else {
      console.log(`ok   ${c.wib}: tidak dispatch`);
    }
    continue;
  }

  const urlOk = got && got.url.endsWith(`/actions/workflows/${c.want}/dispatches`);
  const bodyOk =
    got && JSON.stringify(got.body) === JSON.stringify({ ref: "main", inputs: c.inputs });
  if (!urlOk || !bodyOk) {
    failed += 1;
    console.log(`FAIL ${c.wib}: got=${JSON.stringify(got)}`);
  } else {
    console.log(`ok   ${c.wib}: ${c.want} ${JSON.stringify(c.inputs)}`);
  }
}

calls = [];
const res = await worker.fetch(new Request("https://w.test/health"), env);
const health = await res.json();
console.log("health:", JSON.stringify(health));
if (!health.ok || !health.github_token_ok || health.reminder_slots.length !== 5) {
  failed += 1;
  console.log("FAIL health");
}

const nf = await worker.fetch(new Request("https://w.test/run"), env);
if (nf.status !== 404) {
  failed += 1;
  console.log("FAIL: /run harus 404, dapat", nf.status);
} else {
  console.log("ok   /run -> 404");
}

console.log(failed === 0 ? "SEMUA TES LULUS" : `${failed} TES GAGAL`);
process.exit(failed === 0 ? 0 : 1);
