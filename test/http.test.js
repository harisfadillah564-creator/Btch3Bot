import assert from "node:assert/strict";
import test from "node:test";

import { HttpError, HttpSession, Telegram, TelegramError, urlJoin } from "../monev_bot.js";

function withFetch(handler, fn) {
  const original = globalThis.fetch;
  globalThis.fetch = handler;
  return Promise.resolve()
    .then(fn)
    .finally(() => {
      globalThis.fetch = original;
    });
}

test("urlJoin menggabungkan URL relatif dan absolut", () => {
  assert.equal(urlJoin("https://a.test/x/y", "z"), "https://a.test/x/z");
  assert.equal(urlJoin("https://a.test", "/auth"), "https://a.test/auth");
  assert.equal(urlJoin("https://a.test", "https://b.test/cb"), "https://b.test/cb");
});

test("HttpSession menyimpan cookie sesuai domain/path dan mengirimkannya kembali", async () => {
  const calls = [];
  const handler = async (url, opts = {}) => {
    calls.push({ url: String(url), headers: opts.headers || {} });
    const headers = new Headers({ "content-type": "text/plain" });
    if (String(url).startsWith("https://a.test/login")) {
      headers.append("set-cookie", "sid=abc; Path=/; Secure; HttpOnly");
      headers.append("set-cookie", "XSRF-TOKEN=x%3D; Path=/; Secure");
      headers.append("set-cookie", "scoped=1; Path=/admin; Secure");
    }
    if (String(url).startsWith("https://a.test/logout")) {
      headers.append("set-cookie", "sid=; Path=/; Max-Age=0");
    }
    return new Response("ok", { status: 200, headers });
  };

  await withFetch(handler, async () => {
    const session = new HttpSession({ headers: { "User-Agent": "test-agent" } });
    await session.get("https://a.test/login");
    assert.equal(session.getCookie("sid"), "abc");
    assert.equal(session.getCookie("XSRF-TOKEN"), "x%3D");

    await session.get("https://a.test/api/data");
    const apiCall = calls.at(-1);
    assert.equal(apiCall.headers["User-Agent"], "test-agent");
    assert.match(apiCall.headers.Cookie, /sid=abc/);
    assert.match(apiCall.headers.Cookie, /XSRF-TOKEN=x%3D/);
    assert.doesNotMatch(apiCall.headers.Cookie, /scoped=1/);

    await session.get("https://b.test/data");
    assert.equal(calls.at(-1).headers.Cookie, undefined);

    await session.get("https://a.test/admin/page");
    assert.match(calls.at(-1).headers.Cookie, /scoped=1/);

    await session.get("https://a.test/logout");
    assert.equal(session.getCookie("sid"), undefined);
  });
});

test("HttpSession mengikuti redirect manual dan mempertahankan cookie", async () => {
  const calls = [];
  const handler = async (url, opts = {}) => {
    calls.push({ url: String(url), method: opts.method, headers: opts.headers || {} });
    if (String(url) === "https://a.test/start") {
      const headers = new Headers({ location: "/next" });
      headers.append("set-cookie", "flow=1; Path=/; Secure");
      return new Response(null, { status: 302, headers });
    }
    return new Response("selesai", { status: 200 });
  };
  await withFetch(handler, async () => {
    const session = new HttpSession();
    const res = await session.get("https://a.test/start");
    assert.equal(res.status, 200);
    assert.equal(res.url, "https://a.test/next");
    assert.equal(res.text, "selesai");
    assert.equal(calls.length, 2);
    assert.match(calls[1].headers.Cookie, /flow=1/);
  });
});

test("HttpSession tidak mengikuti redirect saat allowRedirects=false", async () => {
  const handler = async () =>
    new Response(null, {
      status: 302,
      headers: { location: "https://b.test/other" },
    });
  await withFetch(handler, async () => {
    const session = new HttpSession();
    const res = await session.post("https://a.test/post", {
      json: { x: 1 },
      allowRedirects: false,
    });
    assert.equal(res.status, 302);
    assert.equal(res.isRedirect, true);
    assert.equal(res.headers.get("Location"), "https://b.test/other");
  });
});

test("HttpSession membungkus error jaringan sebagai HttpError", async () => {
  const handler = async () => {
    const err = new TypeError("fetch failed");
    err.cause = { code: "ENOTFOUND" };
    throw err;
  };
  await withFetch(handler, async () => {
    const session = new HttpSession();
    await assert.rejects(
      () => session.get("https://a.test/"),
      (err) => err instanceof HttpError && /ENOTFOUND/.test(err.message),
    );
  });
});

test("Telegram mengirim sendMessage dengan payload HTML", async () => {
  const calls = [];
  const handler = async (url, opts = {}) => {
    calls.push({ url: String(url), body: JSON.parse(opts.body) });
    return new Response(JSON.stringify({ ok: true, result: { message_id: 7 } }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  };
  await withFetch(handler, async () => {
    const tg = new Telegram("123:ABC");
    const result = await tg.send("999", "<b>Halo</b>", {
      reply_markup: { inline_keyboard: [] },
      reply_to: 5,
    });
    assert.deepEqual(result, { message_id: 7 });
    assert.equal(calls[0].url, "https://api.telegram.org/bot123:ABC/sendMessage");
    assert.deepEqual(calls[0].body, {
      chat_id: "999",
      text: "<b>Halo</b>",
      parse_mode: "HTML",
      disable_web_page_preview: true,
      reply_markup: { inline_keyboard: [] },
      reply_to_message_id: 5,
    });
  });
});

test("Telegram edit pesan dan jawab callback_query", async () => {
  const calls = [];
  const handler = async (url, opts = {}) => {
    calls.push({ url: String(url), body: JSON.parse(opts.body) });
    return new Response(JSON.stringify({ ok: true, result: true }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  };
  await withFetch(handler, async () => {
    const tg = new Telegram("123:ABC");
    await tg.editMessageText("999", 7, "<b>Baru</b>", {
      reply_markup: { inline_keyboard: [] },
    });
    await tg.editMessageReplyMarkup("999", 7);
    await tg.answerCallbackQuery("cb-1");
    await tg.answerCallbackQuery("cb-2", { text: "Error", showAlert: true });
    assert.equal(
      calls[0].url,
      "https://api.telegram.org/bot123:ABC/editMessageText",
    );
    assert.deepEqual(calls[0].body, {
      chat_id: "999",
      message_id: 7,
      text: "<b>Baru</b>",
      parse_mode: "HTML",
      disable_web_page_preview: true,
      reply_markup: { inline_keyboard: [] },
    });
    assert.deepEqual(calls[1].body, {
      chat_id: "999",
      message_id: 7,
      reply_markup: { inline_keyboard: [] },
    });
    assert.deepEqual(calls[2].body, { callback_query_id: "cb-1" });
    assert.deepEqual(calls[3].body, {
      callback_query_id: "cb-2",
      text: "Error",
      show_alert: true,
    });
  });
});

test("Telegram setWebhook, deleteWebhook, dan webhookInfo", async () => {
  const calls = [];
  const handler = async (url, opts = {}) => {
    calls.push({ url: String(url), body: JSON.parse(opts.body) });
    const method = String(url).split("/").pop();
    return new Response(
      JSON.stringify({ ok: true, result: method === "getWebhookInfo" ? { url: "https://x" } : true }),
      { status: 200, headers: { "content-type": "application/json" } },
    );
  };
  await withFetch(handler, async () => {
    const tg = new Telegram("tok");
    await tg.setWebhook("https://x.test/telegram/webhook", { secretToken: "abc_123" });
    await tg.setWebhook("https://x.test/telegram/webhook");
    await tg.deleteWebhook();
    const info = await tg.webhookInfo();
    assert.deepEqual(info, { url: "https://x" });
    assert.deepEqual(calls[0].body, {
      url: "https://x.test/telegram/webhook",
      allowed_updates: ["message", "callback_query"],
      secret_token: "abc_123",
    });
    assert.deepEqual(calls[1].body, {
      url: "https://x.test/telegram/webhook",
      allowed_updates: ["message", "callback_query"],
    });
    assert.deepEqual(calls[2].body, {});
    assert.deepEqual(calls[3].body, {});
    assert.equal(calls[0].url, "https://api.telegram.org/bottok/setWebhook");
    assert.equal(calls[2].url, "https://api.telegram.org/bottok/deleteWebhook");
    assert.equal(calls[3].url, "https://api.telegram.org/bottok/getWebhookInfo");
  });
});

test("Telegram updates, confirm, dan error", async () => {
  const calls = [];
  let fail = false;
  const handler = async (url, opts = {}) => {
    const body = JSON.parse(opts.body);
    calls.push({ url: String(url), body });
    if (fail) {
      return new Response(JSON.stringify({ ok: false, description: "chat not found" }), {
        status: 400,
        headers: { "content-type": "application/json" },
      });
    }
    if (String(url).endsWith("/getUpdates")) {
      return new Response(JSON.stringify({ ok: true, result: [{ update_id: 10 }] }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    return new Response("bukan json", { status: 502 });
  };

  await withFetch(handler, async () => {
    const tg = new Telegram("tok");
    const updates = await tg.updates();
    assert.equal(updates.length, 1);
    assert.deepEqual(calls[0].body, { timeout: 0, allowed_updates: ["message", "callback_query"] });

    await tg.confirm(11);
    assert.deepEqual(calls[1].body, { offset: 11, timeout: 0, limit: 1 });

    fail = true;
    await assert.rejects(
      () => tg.call("sendMessage", {}),
      (err) => err instanceof TelegramError && /chat not found/.test(err.message),
    );
    fail = false;
    await assert.rejects(
      () => tg.call("sendMessage", {}),
      (err) => err instanceof TelegramError && /Respons Telegram tidak valid/.test(err.message),
    );
  });
});
