/**
 * Mock fetch untuk alur login SSO + API Monev, dipakai oleh tes.
 */

import {
  DEFAULT_API_BASE,
  DEFAULT_APP_BASE,
  DEFAULT_SSO_BASE,
} from "../monev_bot.js";

const APP = new URL(DEFAULT_APP_BASE);
const API = new URL(DEFAULT_API_BASE);
const SSO = new URL(DEFAULT_SSO_BASE);

const appPrefix = APP.pathname.replace(/\/+$/, "");
const apiPrefix = API.pathname.replace(/\/+$/, "");
const ssoPrefix = SSO.pathname.replace(/\/+$/, "");

export function headerValue(headers, name) {
  const lower = name.toLowerCase();
  for (const [key, value] of Object.entries(headers || {})) {
    if (key.toLowerCase() === lower) return value;
  }
  return undefined;
}

function jsonResponse(body, init = {}) {
  const headers = new Headers(init.headers || {});
  headers.set("content-type", "application/json");
  return new Response(JSON.stringify(body), {
    status: init.status ?? 200,
    headers,
  });
}

function htmlResponse(html, cookies = []) {
  const headers = new Headers({ "content-type": "text/html; charset=utf-8" });
  for (const cookie of cookies) headers.append("set-cookie", cookie);
  return new Response(html, { status: 200, headers });
}

export function installMonevFetch(options = {}) {
  const {
    home = {
      date: "2026-12-16",
      has_attendance: false,
      has_daily_log: false,
      is_holiday: false,
      is_scheduled_off_day: false,
    },
    token = "token-abc",
    buildId = "build-123",
    callbackMode = "json",
    ssoLoginHandler = null,
    ssoPageHandler = null,
    ssoAuthHandler = null,
  } = options;

  const originalFetch = globalThis.fetch;
  const calls = [];

  globalThis.fetch = async (url, opts = {}) => {
    const u = new URL(String(url));
    const method = (opts.method || "GET").toUpperCase();
    let body = null;
    if (typeof opts.body === "string" && opts.body.length) {
      try {
        body = JSON.parse(opts.body);
      } catch {
        body = opts.body;
      }
    }
    const call = {
      url: u.href,
      urlObj: u,
      method,
      headers: opts.headers || {},
      body,
    };
    calls.push(call);

    // Halaman frontend Monev (build ID).
    if (
      u.origin === APP.origin &&
      u.pathname === (appPrefix || "/") &&
      method === "GET"
    ) {
      return htmlResponse(
        `<html><script>window.__NUXT__={buildId:"${buildId}"}</script></html>`,
      );
    }

    if (
      u.origin === APP.origin &&
      u.pathname === `${appPrefix}/sso/callback` &&
      method === "GET"
    ) {
      return htmlResponse("<html>callback</html>");
    }

    if (u.origin === API.origin) {
      if (u.pathname === `${apiPrefix}/auth/login` && method === "GET") {
        const headers = new Headers({
          "content-type": "application/json",
          "set-cookie": "monev_oauth_state=state123; Path=/; Secure",
        });
        return new Response(
          JSON.stringify({
            data: { redirect_url: `${DEFAULT_SSO_BASE}/auth/login?client_id=monev` },
          }),
          { status: 200, headers },
        );
      }

      if (
        u.pathname === `${apiPrefix}/auth/login/callback` &&
        method === "GET"
      ) {
        if (callbackMode === "redirect") {
          return new Response(null, {
            status: 302,
            headers: {
              location: `${DEFAULT_APP_BASE}/sso/callback?from=monev`,
            },
          });
        }
        return jsonResponse({ data: { access_token: token } });
      }

      if (u.pathname === `${apiPrefix}/auth/refresh` && method === "POST") {
        return jsonResponse({ data: { access_token: "token-refreshed" } });
      }

      if (u.pathname === `${apiPrefix}/users/me/home` && method === "GET") {
        return jsonResponse({ data: home });
      }

      if (u.pathname === `${apiPrefix}/users/me` && method === "GET") {
        return jsonResponse({
          data: {
            id: 1,
            user_type: "participant",
            internship_start_date: "2026-01-01",
            internship_end_date: "2026-12-31",
            secret_field: "hidden",
          },
        });
      }

      if (
        u.pathname === `${apiPrefix}/attendances/with-daily-log` &&
        method === "POST"
      ) {
        return jsonResponse({ data: { id: 99 } });
      }
    }

    if (u.origin === SSO.origin) {
      if (u.pathname === `${ssoPrefix}/auth/login` && method === "GET") {
        if (ssoPageHandler) {
          const handled = await ssoPageHandler(call);
          if (handled) return handled;
        }
        return htmlResponse(
          '<html><head><meta name="csrf-token" content="csrf-login"></head></html>',
          [
            "XSRF-TOKEN=xsrf%2Dlogin; Path=/; Secure",
            "sso_session=s1; Path=/; Secure; HttpOnly",
          ],
        );
      }
      if (u.pathname === `${ssoPrefix}/auth/login` && method === "POST") {
        if (ssoLoginHandler) return ssoLoginHandler(call);
        return jsonResponse({
          data: {
            redirect_url: `${DEFAULT_SSO_BASE}/auth?client_id=monev&state=abc`,
          },
        });
      }
      if (u.pathname === `${ssoPrefix}/auth` && method === "GET") {
        return htmlResponse(
          '<html><head><meta name="csrf-token" content="csrf-consent"></head></html>',
        );
      }
      if (u.pathname === `${ssoPrefix}/auth` && method === "POST") {
        if (ssoAuthHandler) return ssoAuthHandler(call);
        return jsonResponse({
          redirect_url: `${DEFAULT_APP_BASE}/sso/callback?code=CODE1&state=STATE1`,
        });
      }
    }

    return new Response("mock tidak menangani request", { status: 404 });
  };

  return {
    calls,
    restore() {
      globalThis.fetch = originalFetch;
    },
  };
}

export { jsonResponse, htmlResponse };
