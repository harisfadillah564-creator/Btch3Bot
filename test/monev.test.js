import assert from "node:assert/strict";
import test from "node:test";

import {
  DEFAULT_APP_BASE,
  MIN_CHARS,
  MonevClient,
  MonevError,
  DEFAULT_SSO_BASE,
  todayDate,
} from "../monev_bot.js";
import {
  headerValue,
  installMonevFetch,
  jsonResponse,
} from "./monev-mock.js";

const API_HOST = "https://monev-api.maganghub.kemnaker.go.id";
const apiPrefix = "/api/v1";

function findCall(calls, { method = "GET", path }) {
  const found = calls.find(
    (call) => call.method === method && call.urlObj.pathname === path,
  );
  assert.ok(found, `call ${method} ${path} tidak ditemukan`);
  return found;
}

test("login SSO lengkap: cookie, CSRF, header build ID, dan Bearer token", async () => {
  const home = {
    date: todayDate(),
    has_attendance: false,
    has_daily_log: false,
    is_holiday: false,
    is_scheduled_off_day: false,
  };
  const mock = installMonevFetch({ home, token: "token-abc" });
  try {
    const client = new MonevClient("user", "pass");
    const token = await client.login();
    assert.equal(token, "token-abc");

    const ssoLoginPage = findCall(mock.calls, {
      path: "/auth/login",
    });
    // panggilan pertama path /auth/login adalah API, kedua ke SSO
    const apiAuthLogin = mock.calls.find(
      (call) =>
        call.method === "GET" &&
        call.urlObj.origin === API_HOST &&
        call.urlObj.pathname === `${apiPrefix}/auth/login`,
    );
    assert.ok(apiAuthLogin);
    assert.equal(headerValue(apiAuthLogin.headers, "x-frontend-build-id"), "build-123");
    assert.equal(headerValue(apiAuthLogin.headers, "origin"), DEFAULT_APP_BASE);
    assert.equal(headerValue(apiAuthLogin.headers, "referer"), `${DEFAULT_APP_BASE}/`);
    assert.ok(ssoLoginPage);

    const ssoPage = mock.calls.find(
      (call) =>
        call.method === "GET" &&
        call.urlObj.origin === new URL(DEFAULT_SSO_BASE).origin &&
        call.urlObj.pathname === "/auth/login",
    );
    assert.ok(ssoPage);
    assert.equal(headerValue(ssoPage.headers, "cookie"), undefined);

    const ssoPost = mock.calls.find(
      (call) =>
        call.method === "POST" &&
        call.urlObj.origin === new URL(DEFAULT_SSO_BASE).origin &&
        call.urlObj.pathname === "/auth/login",
    );
    assert.ok(ssoPost);
    assert.deepEqual(ssoPost.body, { username: "user", password: "pass" });
    assert.equal(headerValue(ssoPost.headers, "x-xsrf-token"), "xsrf-login");
    assert.equal(headerValue(ssoPost.headers, "x-csrf-token"), "csrf-login");
    assert.equal(headerValue(ssoPost.headers, "origin"), DEFAULT_SSO_BASE);
    assert.match(headerValue(ssoPost.headers, "cookie"), /sso_session=s1/);
    assert.match(headerValue(ssoPost.headers, "cookie"), /XSRF-TOKEN=xsrf%2Dlogin/);
    assert.doesNotMatch(headerValue(ssoPost.headers, "cookie"), /monev_oauth_state/);

    const consentPost = mock.calls.find(
      (call) =>
        call.method === "POST" &&
        call.urlObj.origin === new URL(DEFAULT_SSO_BASE).origin &&
        call.urlObj.pathname === "/auth",
    );
    assert.ok(consentPost);
    assert.deepEqual(consentPost.body, {});
    assert.equal(headerValue(consentPost.headers, "x-csrf-token"), "csrf-consent");
    assert.equal(headerValue(consentPost.headers, "x-xsrf-token"), "xsrf-login");

    const callback = findCall(mock.calls, {
      path: `${apiPrefix}/auth/login/callback`,
    });
    assert.equal(callback.urlObj.searchParams.get("code"), "CODE1");
    assert.equal(callback.urlObj.searchParams.get("state"), "STATE1");
    assert.equal(headerValue(callback.headers, "x-frontend-build-id"), "build-123");
    assert.equal(headerValue(callback.headers, "referer"), `${DEFAULT_APP_BASE}/sso/callback`);
    assert.match(headerValue(callback.headers, "cookie"), /monev_oauth_state=state123/);
    assert.doesNotMatch(headerValue(callback.headers, "cookie"), /sso_session/);
    assert.equal(client.token, "token-abc");
  } finally {
    mock.restore();
  }
});

test("login SSO mengulang sekali saat halaman SSO 403 lalu berhasil", async () => {
  let ssoPageCalls = 0;
  const mock = installMonevFetch({
    ssoPageHandler: () => {
      ssoPageCalls += 1;
      if (ssoPageCalls === 1) {
        return new Response("blocked", {
          status: 403,
          headers: { "cf-ray": "test-AMS" },
        });
      }
      return null;
    },
  });
  try {
    const client = new MonevClient("user", "pass");
    const token = await client.login();
    assert.equal(token, "token-abc");
    assert.equal(ssoPageCalls, 2);
  } finally {
    mock.restore();
  }
});

test("login SSO lewat browser callback tanpa fetch ke halaman SSO", async () => {
  const mock = installMonevFetch({});
  try {
    let callbackArgs = null;
    const client = new MonevClient("user", "pass", {
      ssoLogin: async (args) => {
        callbackArgs = args;
        return { code: "CODE1", state: "STATE1" };
      },
    });
    const token = await client.login();
    assert.equal(token, "token-abc");
    assert.ok(callbackArgs);
    assert.match(callbackArgs.authUrl, /\/auth/);
    assert.equal(callbackArgs.username, "user");
    assert.equal(callbackArgs.appBase, DEFAULT_APP_BASE);
    assert.equal(
      mock.calls.some(
        (call) =>
          call.urlObj.origin === new URL(DEFAULT_SSO_BASE).origin,
      ),
      false,
    );
  } finally {
    mock.restore();
  }
});

test("diagnostik respons memuat path dan header blokir", () => {
  const diag = MonevClient._responseDiagnostics({
    url: "https://account.kemnaker.go.id/auth/login",
    headers: new Headers({
      "cf-ray": "ray-AMS",
      "cf-mitigated": "challenge",
    }),
  });
  assert.equal(
    diag,
    "path /auth/login, cf-ray ray-AMS, cf-mitigated challenge",
  );
});

test("klien API: home, me, submit dry-run/sungguhan, already, holiday, validasi", async () => {
  const home = {
    date: todayDate(),
    has_attendance: false,
    has_daily_log: false,
    is_holiday: false,
    is_scheduled_off_day: false,
  };
  const mock = installMonevFetch({ home });
  try {
    const client = new MonevClient("user", "pass");
    await client.login();
    const homeData = await client.home();
    assert.equal(homeData.date, home.date);

    const me = await client.me();
    assert.deepEqual(me, {
      id: 1,
      user_type: "participant",
      internship_start_date: "2026-01-01",
      internship_end_date: "2026-12-31",
      secret_field: "hidden",
    });

    const homeCall = mock.calls.find(
      (call) => call.urlObj.pathname === `${apiPrefix}/users/me/home`,
    );
    assert.equal(headerValue(homeCall.headers, "authorization"), "Bearer token-abc");
    assert.equal(headerValue(homeCall.headers, "x-requested-with"), "XMLHttpRequest");
    assert.equal(headerValue(homeCall.headers, "x-frontend-build-id"), "build-123");
    assert.equal(headerValue(homeCall.headers, "origin"), DEFAULT_APP_BASE);
    assert.equal(headerValue(homeCall.headers, "referer"), `${DEFAULT_APP_BASE}/`);

    const activity = "a".repeat(MIN_CHARS);
    const lesson = "b".repeat(MIN_CHARS);
    const obstacle = "c".repeat(MIN_CHARS);

    const dry = await client.submitToday(activity, lesson, obstacle, true);
    assert.equal(dry.reason, "dry_run");
    assert.equal(dry.ok, true);
    assert.equal(dry.date, home.date);
    assert.equal(dry.payload.status, "PRESENT");
    assert.equal(
      mock.calls.filter((call) => call.urlObj.pathname.endsWith("/attendances/with-daily-log"))
        .length,
      0,
    );

    const submitted = await client.submitToday(activity, lesson, obstacle, false);
    assert.equal(submitted.reason, "submitted");
    const post = mock.calls.find(
      (call) =>
        call.method === "POST" &&
        call.urlObj.pathname === `${apiPrefix}/attendances/with-daily-log`,
    );
    assert.deepEqual(post.body, {
      date: home.date,
      status: "PRESENT",
      activity_log: activity,
      lesson_learned: lesson,
      obstacles: obstacle,
    });
    assert.equal("latitude" in post.body, false);
    assert.equal("longitude" in post.body, false);

    home.has_attendance = true;
    const already = await client.submitToday(activity, lesson, obstacle, false);
    assert.equal(already.reason, "already");

    home.has_attendance = false;
    home.is_holiday = true;
    const holiday = await client.submitToday(activity, lesson, obstacle, false);
    assert.equal(holiday.reason, "holiday");

    home.is_holiday = false;
    home.date = "2020-01-01";
    await assert.rejects(
      () => client.submitToday(activity, lesson, obstacle, true),
      (err) => err instanceof MonevError && /Tanggal server/.test(err.message),
    );

    home.date = todayDate();
    await assert.rejects(
      () => client.submitToday("pendek", lesson, obstacle, true),
      (err) => err instanceof MonevError && /kurang dari 100/.test(err.message),
    );
  } finally {
    mock.restore();
  }
});

test("login 422 menampilkan pesan validasi SSO", async () => {
  const mock = installMonevFetch({
    ssoLoginHandler: () =>
      jsonResponse(
        {
          message: "The given data was invalid.",
          errors: { username: ["Username wajib diisi."] },
        },
        { status: 422 },
      ),
  });
  try {
    const client = new MonevClient("user", "salah");
    await assert.rejects(
      () => client.login(),
      (err) =>
        err instanceof MonevError &&
        err.message === "Login SIAPkerja ditolak: Username wajib diisi.",
    );
  } finally {
    mock.restore();
  }
});

test("login HTTP 200 dengan data.error ditolak", async () => {
  const mock = installMonevFetch({
    ssoLoginHandler: () =>
      jsonResponse({ data: { error: "Akun terkunci" } }),
  });
  try {
    const client = new MonevClient("user", "pass");
    await assert.rejects(
      () => client.login(),
      (err) =>
        err instanceof MonevError &&
        err.message === "Login SIAPkerja ditolak: Akun terkunci",
    );
  } finally {
    mock.restore();
  }
});

test("callback redirect me-refresh token", async () => {
  const mock = installMonevFetch({ callbackMode: "redirect" });
  try {
    const client = new MonevClient("user", "pass");
    const token = await client.login();
    assert.equal(token, "token-refreshed");
    const refresh = mock.calls.find(
      (call) =>
        call.method === "POST" &&
        call.urlObj.pathname === `${apiPrefix}/auth/refresh`,
    );
    assert.ok(refresh);
    assert.equal(headerValue(refresh.headers, "origin"), DEFAULT_APP_BASE);
    assert.equal(headerValue(refresh.headers, "x-frontend-build-id"), "build-123");
  } finally {
    mock.restore();
  }
});

test("API 401 memicu login ulang lalu mengulang request sekali", async () => {
  const originalFetch = globalThis.fetch;
  let homeCalls = 0;
  const seenAuth = [];
  globalThis.fetch = async (url, opts = {}) => {
    const u = new URL(String(url));
    if (u.pathname === `${apiPrefix}/users/me/home`) {
      homeCalls += 1;
      seenAuth.push(headerValue(opts.headers, "authorization"));
      if (homeCalls === 1) {
        return jsonResponse({ message: "Unauthorized" }, { status: 401 });
      }
      return jsonResponse({ data: { date: "2026-12-16", has_attendance: false } });
    }
    throw new Error(`request tak terduga: ${url}`);
  };
  try {
    const client = new MonevClient("user", "pass");
    client.token = "expired";
    let loginCalls = 0;
    client.login = async () => {
      loginCalls += 1;
      client.token = "fresh";
      return "fresh";
    };
    const home = await client.home();
    assert.equal(homeCalls, 2);
    assert.equal(loginCalls, 1);
    assert.deepEqual(seenAuth, ["Bearer expired", "Bearer fresh"]);
    assert.equal(home.date, "2026-12-16");
  } finally {
    globalThis.fetch = originalFetch;
  }
});
