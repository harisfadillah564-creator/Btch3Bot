/**
 * Klien HTTP untuk API Monev, termasuk login SSO SIAPkerja.
 */

import {
  MIN_CHARS,
  charLength,
  createConfig,
  todayDate,
} from "./config.js";
import { HttpError, MonevError } from "./errors.js";
import { HttpSession, isPlainObject, setHeaderDefault, urlJoin } from "./http.js";

const LOGIN_MAX_ATTEMPTS = 3;
const LOGIN_RETRY_DELAYS_MS = [500, 1500];
const LOGIN_RETRY_STATUSES = new Set([403, 429, 500, 502, 503, 504]);

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function unwrapDict(data) {
  if (!isPlainObject(data)) return {};
  const value = Object.hasOwn(data, "data") ? data.data : data;
  return isPlainObject(value) ? value : {};
}

export function newClient({ debug = false, env, config, ssoLogin = null } = {}) {
  const cfg = config || createConfig(env || {});
  const username = cfg.monevUsername;
  const password = cfg.monevPassword;
  if (!username || !password) {
    throw new MonevError(
      "MONEV_USERNAME / MONEV_PASSWORD belum diisi di Secrets.",
    );
  }
  return new MonevClient(username, password, {
    debug,
    config: cfg,
    ssoLogin,
  });
}

export class MonevClient {
  constructor(
    username,
    password,
    { debug = false, config = createConfig(), ssoLogin = null } = {},
  ) {
    this.username = username;
    this.password = password;
    this.debug = debug;
    this.config = config;
    this.ssoLogin = typeof ssoLogin === "function" ? ssoLogin : null;
    this.http = new HttpSession({
      headers: {
        "User-Agent": config.userAgent,
        "Accept-Language": "id-ID,id;q=0.9,en;q=0.8",
      },
    });
    this.token = null;
    this._home = null;
    this._buildId = null;
  }

  // ------------------------------------------------------------- debug log
  _log(message) {
    if (this.debug) {
      console.error(`[debug] ${message}`);
    }
  }

  static _urlSummary(url) {
    if (!url) return "-";
    try {
      const parsed = new URL(url);
      const keys = [
        ...new Set(
          [...parsed.searchParams.entries()]
            .filter(([, value]) => value !== "")
            .map(([key]) => key),
        ),
      ].sort();
      const query = keys.length ? `?${keys.join(",")}` : "";
      return `${parsed.protocol}//${parsed.host}${parsed.pathname}${query}`;
    } catch {
      return String(url);
    }
  }

  _redact(text) {
    if (!this.username) return text;
    return String(text).split(this.username).join("***");
  }

  _logResponse(label, res) {
    if (!this.debug) return;
    const ctype =
      (res.headers.get("Content-Type") || "").split(";")[0].trim() || "-";
    let line = `${label}: HTTP ${res.status} (${ctype})`;
    const cfRay = res.headers.get("cf-ray");
    if (cfRay) line += ` [cf-ray ${cfRay}]`;
    const location = res.headers.get("Location");
    if (location) {
      line += ` -> ${MonevClient._urlSummary(urlJoin(this.config.ssoBase, location))}`;
    }
    this._log(line);

    if (!ctype.includes("json")) {
      const text = res.text || "";
      const title = /<title>([\s\S]*?)<\/title>/i.exec(text);
      if (title) {
        const cleanTitle = title[1].split(/\s+/).filter(Boolean).join(" ").slice(0, 120);
        this._log(`${label}: title=${cleanTitle}`);
      }
      const lowered = text.toLowerCase();
      if (lowered.includes("just a moment") || lowered.includes("cf-chl")) {
        this._log(`${label}: terdeteksi halaman challenge WAF/Cloudflare`);
      }
      return;
    }

    let data;
    try {
      data = res.json();
    } catch {
      return;
    }
    if (!isPlainObject(data)) return;
    this._log(`${label}: key JSON=[${Object.keys(data).sort().join(", ")}]`);
    const message = data.message;
    if (typeof message === "string" && message) {
      this._log(`${label}: message=${this._redact(message)}`);
    }
    for (const key of ["data", "errors"]) {
      const value = data[key];
      if (!isPlainObject(value)) continue;
      this._log(
        `${label}: ${key} key=[${Object.keys(value).sort().join(", ")}]`,
      );
      if (key !== "data") continue;
      for (const redirectKey of ["redirect_uri", "redirect_url", "redirectUrl"]) {
        const redirect = value[redirectKey];
        if (typeof redirect === "string") {
          this._log(
            `${label}: redirect=${MonevClient._urlSummary(redirect)}`,
          );
        }
      }
      const error = value.error;
      if (typeof error === "string" && error) {
        this._log(`${label}: data.error=${this._redact(error)}`);
      }
    }
  }

  static _responseDiagnostics(res) {
    const parts = [];
    try {
      const url = new URL(res.url);
      if (url.pathname && url.pathname !== "/") {
        parts.push(`path ${url.pathname}`);
      }
    } catch {
      // Abaikan URL yang tidak bisa diparse.
    }
    const server = res.headers.get("server");
    if (server) parts.push(`server ${server}`);
    const cfRay = res.headers.get("cf-ray");
    if (cfRay) parts.push(`cf-ray ${cfRay}`);
    const mitigated = res.headers.get("cf-mitigated");
    if (mitigated) parts.push(`cf-mitigated ${mitigated}`);
    const html = String(res.text || "");
    const title = /<title>([\s\S]*?)<\/title>/i.exec(html);
    if (title) {
      const clean = title[1].split(/\s+/).filter(Boolean).join(" ").slice(0, 100);
      if (clean) parts.push(`title "${clean}"`);
    }
    const text = html
      .replace(/<script[\s\S]*?<\/script>/gi, " ")
      .replace(/<style[\s\S]*?<\/style>/gi, " ")
      .replace(/<[^>]+>/g, " ")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 120);
    if (text) parts.push(`body "${text}"`);
    return parts.join(", ");
  }

  static _csrfToken(text) {
    const match = /name="csrf-token"\s+content="([^"]+)"/.exec(text || "");
    return match ? match[1] : null;
  }

  _xsrfHeaders() {
    const value = this.http.getCookie("XSRF-TOKEN");
    if (!value) return {};
    let token = value;
    try {
      token = decodeURIComponent(value);
    } catch {
      token = value;
    }
    return { "X-XSRF-TOKEN": token, "X-CSRF-TOKEN": token };
  }

  // ------------------------------------------------------------------ login
  async login() {
    let lastError;
    for (let attempt = 1; attempt <= LOGIN_MAX_ATTEMPTS; attempt += 1) {
      try {
        return await this._loginOnce(attempt);
      } catch (err) {
        lastError = err;
        const retryable =
          err instanceof MonevError && LOGIN_RETRY_STATUSES.has(err.status);
        if (!retryable || attempt >= LOGIN_MAX_ATTEMPTS) throw err;
        const delay = LOGIN_RETRY_DELAYS_MS[attempt - 1] ?? 1500;
        this._log(
          `Login gagal (${err.message}); mencoba ulang ${attempt + 1}/${LOGIN_MAX_ATTEMPTS} ` +
            `setelah ${delay} ms.`,
        );
        await sleep(delay);
      }
    }
    throw lastError;
  }

  async _loginOnce(attempt = 1) {
    this.http.clearCookies();
    this.token = null;
    this._home = null;

    const buildId = await this._buildIdValue();
    const headers = {
      Accept: "application/json",
      Origin: this.config.appBase,
      Referer: `${this.config.appBase}/`,
    };
    if (buildId) headers["X-Frontend-Build-ID"] = buildId;
    let r = await this.http.get(`${this.config.apiBase}/auth/login`, {
      timeout: 30,
      headers,
    });
    this._logResponse("GET /auth/login", r);
    if (r.status >= 400) {
      throw new MonevError(
        `Gagal memulai login Monev (HTTP ${r.status}).`,
        { status: r.status },
      );
    }
    let authUrl = MonevClient._authUrl(r);
    if (!authUrl) {
      throw new MonevError("Monev tidak mengembalikan URL login SSO.");
    }
    authUrl = urlJoin(this.config.appBase, authUrl);
    this._log(`URL SSO: ${MonevClient._urlSummary(authUrl)}`);

    if (this.ssoLogin) {
      this._log("Membuka halaman login SSO lewat Browser Rendering.");
      const { code, state } = await this.ssoLogin({
        authUrl,
        username: this.username,
        password: this.password,
        appBase: this.config.appBase,
        config: this.config,
      });
      const token = await this._callback(code, state);
      this.token = token;
      return token;
    }

    // Buka halaman SSO: membuat session + cookie monev_oauth_state.
    const ssoHeaders = { Accept: "text/html,application/xhtml+xml" };
    if (attempt > 1) {
      Object.assign(ssoHeaders, {
        Accept:
          "text/html,application/xhtml+xml,application/xml;q=0.9," +
          "image/avif,image/webp,*/*;q=0.8",
        Referer: `${this.config.appBase}/`,
        "Sec-Fetch-Dest": "document",
        "Sec-Fetch-Mode": "navigate",
        "Sec-Fetch-Site": "cross-site",
        "Sec-Fetch-User": "?1",
        "Upgrade-Insecure-Requests": "1",
      });
    }
    r = await this.http.get(authUrl, {
      timeout: 30,
      headers: ssoHeaders,
    });
    this._logResponse("GET halaman login SSO", r);
    if (r.status >= 400) {
      const diagnostics = MonevClient._responseDiagnostics(r);
      throw new MonevError(
        `Halaman SSO tidak bisa dibuka (HTTP ${r.status}` +
          `${diagnostics ? `; ${diagnostics}` : ""}).`,
        { status: r.status },
      );
    }
    const ssoPageUrl = r.url || authUrl;
    const csrf = MonevClient._csrfToken(r.text);
    this._log(
      `Halaman login SSO: ${MonevClient._urlSummary(ssoPageUrl)} ` +
        `csrf=${csrf ? "ada" : "tidak ada"}`,
    );

    let redirect = await this._postLogin(ssoPageUrl, csrf);
    if (!redirect) {
      // Akun mungkin perlu menyetujui consent OAuth.
      this._log("Login tidak memberi redirect; mencoba consent OAuth.");
      r = await this.http.get(authUrl, {
        timeout: 30,
        headers: { Accept: "text/html,application/xhtml+xml" },
      });
      this._logResponse("GET ulang halaman SSO", r);
      redirect = await this._postAuthorize(
        r.url || authUrl,
        MonevClient._csrfToken(r.text) || csrf,
      );
    }

    if (!redirect) {
      throw new MonevError(
        "Login SSO berhasil, tetapi tidak ada redirect OAuth. " +
          "Coba login manual sekali di browser, lalu jalankan ulang.",
      );
    }

    const token = await this._exchange(redirect, authUrl);
    this.token = token;
    return token;
  }

  static _authUrl(res) {
    const text = (res.text || "").trim().replace(/^"+|"+$/g, "");
    if (text.startsWith("http")) return text;
    let data;
    try {
      data = res.json();
    } catch {
      return null;
    }
    if (typeof data === "string" && data.startsWith("http")) return data;
    if (!isPlainObject(data)) return null;
    const candidates = [data];
    if (isPlainObject(data.data)) candidates.push(data.data);
    for (const obj of candidates) {
      for (const key of ["redirectUrl", "redirect_url", "redirect_uri", "url"]) {
        const value = obj[key];
        if (typeof value === "string" && value.startsWith("http")) {
          return value;
        }
      }
    }
    return null;
  }

  async _postLogin(authUrl, csrf = null) {
    const headers = {
      Accept: "application/json",
      "X-Requested-With": "XMLHttpRequest",
      Origin: this.config.ssoBase,
      Referer: authUrl,
      ...this._xsrfHeaders(),
    };
    if (csrf) headers["X-CSRF-TOKEN"] = csrf;
    const url = `${this.config.ssoBase}/auth/login`;
    const payload = { username: this.username, password: this.password };

    let r = await this.http.post(url, {
      json: payload,
      headers,
      timeout: 30,
      allowRedirects: false,
    });
    this._logResponse("POST /auth/login SSO", r);
    if (r.status === 419) {
      Object.assign(headers, await this._csrfHeaders(authUrl));
      r = await this.http.post(url, {
        json: payload,
        headers,
        timeout: 30,
        allowRedirects: false,
      });
      this._logResponse("POST /auth/login SSO (retry CSRF)", r);
    }

    if (r.status === 422) {
      throw new MonevError(MonevClient._loginError(r));
    }
    if (r.status === 429) {
      throw new MonevError(
        "Terlalu banyak percobaan login. Coba lagi beberapa menit.",
      );
    }
    if (r.status === 403 || r.status === 503) {
      throw new MonevError(
        `SSO menolak request (HTTP ${r.status}). Kemungkinan WAF/Cloudflare ` +
          "atau IP diblokir. Coba lagi, atau jalankan dari jaringan lain.",
        { status: r.status },
      );
    }
    if (r.status >= 400) {
      throw new MonevError(`Login SSO gagal (HTTP ${r.status}).`, {
        status: r.status,
      });
    }

    // Sebagian versi SSO membalas 200 dengan data.error, bukan HTTP 422.
    let data = null;
    try {
      data = r.json();
    } catch {
      data = null;
    }
    if (isPlainObject(data) && isPlainObject(data.data) && data.data.error) {
      throw new MonevError(`Login SIAPkerja ditolak: ${data.data.error}`);
    }
    return MonevClient._extractRedirect(r, this.config.ssoBase);
  }

  async _postAuthorize(referer, csrf = null) {
    const headers = {
      Accept: "application/json",
      "X-Requested-With": "XMLHttpRequest",
      Origin: this.config.ssoBase,
      Referer: referer,
      ...this._xsrfHeaders(),
    };
    if (csrf) headers["X-CSRF-TOKEN"] = csrf;
    const url = `${this.config.ssoBase}/auth`;
    let r = await this.http.post(url, {
      json: {},
      headers,
      timeout: 30,
      allowRedirects: false,
    });
    this._logResponse("POST /auth (consent)", r);
    if (r.status === 419) {
      Object.assign(headers, await this._csrfHeaders(referer));
      r = await this.http.post(url, {
        json: {},
        headers,
        timeout: 30,
        allowRedirects: false,
      });
      this._logResponse("POST /auth (consent, retry CSRF)", r);
    }
    if (r.status === 401) {
      throw new MonevError(
        "Sesi SSO tidak valid saat menyetujui akses (HTTP 401). " +
          "Coba login manual sekali di browser, lalu jalankan ulang.",
      );
    }
    if (r.status >= 400) return null;
    return MonevClient._extractRedirect(r, this.config.ssoBase);
  }

  async _csrfHeaders(pageUrl) {
    try {
      const r = await this.http.get(pageUrl, {
        timeout: 30,
        headers: { Accept: "text/html,application/xhtml+xml" },
      });
      const token = MonevClient._csrfToken(r.text);
      if (token) return { "X-CSRF-TOKEN": token };
    } catch (err) {
      if (!(err instanceof HttpError)) throw err;
    }
    return {};
  }

  static _loginError(res) {
    let data = {};
    try {
      data = res.json();
    } catch {
      data = {};
    }
    let message = isPlainObject(data) ? data.message : null;
    const errors = isPlainObject(data) ? data.errors : null;
    if (isPlainObject(errors)) {
      for (const value of Object.values(errors)) {
        if (Array.isArray(value) && value.length) {
          message = value[0];
          break;
        }
      }
    }
    return `Login SIAPkerja ditolak: ${message || "username/password salah."}`;
  }

  static _extractRedirect(res, ssoBase) {
    const location = res.headers.get("Location");
    if (location) return urlJoin(ssoBase, location);
    let data;
    try {
      data = res.json();
    } catch {
      return null;
    }
    if (!isPlainObject(data)) return null;
    const candidates = [data];
    if (isPlainObject(data.data)) candidates.push(data.data);
    for (const obj of candidates) {
      for (const key of [
        "redirect_uri",
        "redirect_url",
        "redirectUrl",
        "url",
        "location",
      ]) {
        const value = obj[key];
        if (typeof value === "string" && value) {
          return urlJoin(ssoBase, value);
        }
      }
    }
    return null;
  }

  static _httpsSso(url, ssoBase) {
    try {
      const parsed = new URL(url);
      const sso = new URL(ssoBase);
      if (
        parsed.protocol === "http:" &&
        sso.protocol === "https:" &&
        parsed.hostname === sso.hostname
      ) {
        return `https://${url.slice("http://".length)}`;
      }
    } catch {
      // biarkan apa adanya
    }
    return url;
  }

  async _exchange(redirect, authUrl) {
    let last = "tidak ada redirect";
    let current = redirect;
    for (let attempt = 1; attempt <= 3; attempt += 1) {
      current = MonevClient._httpsSso(
        urlJoin(this.config.ssoBase, current),
        this.config.ssoBase,
      );
      let parsed;
      try {
        parsed = new URL(current);
      } catch {
        last = "redirect tidak valid";
        break;
      }
      const code = parsed.searchParams.get("code");
      const state = parsed.searchParams.get("state");
      if (code && state) {
        this._log(
          `Callback OAuth diterima: ${MonevClient._urlSummary(current)}`,
        );
        return this._callback(code, state);
      }

      this._log(
        `Redirect ${attempt} bukan callback: ${MonevClient._urlSummary(current)}`,
      );
      // redirect_uri ternyata halaman consent, bukan callback.
      const r = await this.http.get(current, {
        timeout: 30,
        headers: { Accept: "text/html,application/xhtml+xml" },
      });
      this._logResponse("GET halaman consent SSO", r);
      this._log(
        `URL akhir setelah GET: ${MonevClient._urlSummary(r.url)}`,
      );
      if (r.status >= 400) {
        last = `GET consent HTTP ${r.status}`;
        break;
      }

      // Kadang SSO langsung mengarahkan ke callback Monev.
      let finalQuery = null;
      try {
        finalQuery = new URL(r.url).searchParams;
      } catch {
        finalQuery = null;
      }
      const finalCode = finalQuery?.get("code");
      const finalState = finalQuery?.get("state");
      if (finalCode && finalState) {
        this._log("Callback ditemukan di URL akhir redirect.");
        return this._callback(finalCode, finalState);
      }

      const newRedirect = await this._postAuthorize(
        current,
        MonevClient._csrfToken(r.text),
      );
      if (!newRedirect) {
        last = "POST /auth tidak memberi redirect";
        break;
      }
      current = newRedirect;
    }

    throw new MonevError(
      `Tidak bisa menyelesaikan OAuth SSO (${last}). ` +
        "Buka Monev di browser, setujui akses jika diminta, lalu coba lagi. " +
        "Untuk detail, jalankan test-login --debug.",
    );
  }

  async _callback(code, state) {
    const headers = {
      Accept: "application/json",
      Origin: this.config.appBase,
      Referer: `${this.config.appBase}/sso/callback`,
    };
    const buildId = await this._buildIdValue();
    if (buildId) headers["X-Frontend-Build-ID"] = buildId;
    const r = await this.http.get(`${this.config.apiBase}/auth/login/callback`, {
      params: { code, state },
      headers,
      timeout: 30,
      allowRedirects: false,
    });
    this._logResponse("GET /auth/login/callback", r);
    if (r.status >= 400) {
      throw new MonevError(`Pertukaran kode SSO gagal (HTTP ${r.status}).`, {
        status: r.status,
      });
    }
    if (r.isRedirect) {
      const location = urlJoin(this.config.appBase, r.headers.get("Location"));
      this._log(
        `Callback redirect ke ${MonevClient._urlSummary(location)}; refresh token.`,
      );
      await this.http.get(location, {
        timeout: 30,
        headers: { Accept: "text/html,application/xhtml+xml" },
      });
      return this._refreshToken();
    }

    let data;
    try {
      data = r.json();
    } catch {
      throw new MonevError("Callback SSO tidak mengembalikan JSON.");
    }
    let token = null;
    if (isPlainObject(data)) {
      token = data.access_token;
      if (!token && isPlainObject(data.data)) token = data.data.access_token;
    }
    if (!token) {
      throw new MonevError("Callback SSO tidak mengembalikan access token.");
    }
    this._log("Callback: access token diterima.");
    return String(token);
  }

  async _refreshToken() {
    const headers = {
      Accept: "application/json",
      Origin: this.config.appBase,
      Referer: `${this.config.appBase}/`,
    };
    const buildId = await this._buildIdValue();
    if (buildId) headers["X-Frontend-Build-ID"] = buildId;
    const r = await this.http.post(`${this.config.apiBase}/auth/refresh`, {
      headers,
      timeout: 30,
    });
    if (r.status >= 400) {
      throw new MonevError("Session SSO tidak bisa di-refresh.");
    }
    let data;
    try {
      data = r.json();
    } catch {
      data = {};
    }
    let token = isPlainObject(data) ? data.access_token : null;
    if (!token && isPlainObject(data) && isPlainObject(data.data)) {
      token = data.data.access_token;
    }
    if (!token) {
      throw new MonevError("Refresh SSO tidak mengembalikan access token.");
    }
    return String(token);
  }

  // -------------------------------------------------------------------- API
  async _buildIdValue() {
    if (this._buildId !== null) return this._buildId || null;
    try {
      const r = await this.http.get(this.config.appBase, { timeout: 20 });
      // Frontend Nuxt memakai buildId: "..." (tanpa tanda kutip di key).
      const match = /buildId["']?\s*[:=]\s*["']([^"']+)/.exec(r.text);
      this._buildId = match ? match[1] : "";
      this._log(
        "Build ID frontend: " +
          (this._buildId ? "ditemukan" : "tidak ditemukan"),
      );
    } catch (err) {
      if (!(err instanceof HttpError)) throw err;
      this._buildId = "";
    }
    return this._buildId || null;
  }

  async _api(method, path, options = {}) {
    const {
      retry = true,
      headers: extraHeaders = {},
      ...requestOptions
    } = options;
    if (!this.token) await this.login();

    const headers = { ...extraHeaders };
    headers.Authorization = `Bearer ${this.token}`;
    setHeaderDefault(headers, "Accept", "application/json");
    setHeaderDefault(headers, "X-Requested-With", "XMLHttpRequest");
    setHeaderDefault(headers, "Origin", this.config.appBase);
    setHeaderDefault(headers, "Referer", `${this.config.appBase}/`);
    const buildId = await this._buildIdValue();
    if (buildId) setHeaderDefault(headers, "X-Frontend-Build-ID", buildId);

    const r = await this.http.request(method, `${this.config.apiBase}${path}`, {
      ...requestOptions,
      headers,
      timeout: requestOptions.timeout ?? 30,
    });

    if (r.status === 401 && retry) {
      await this.login();
      return this._api(method, path, { ...options, retry: false });
    }
    if (r.status >= 400) {
      throw MonevClient._apiError(r);
    }
    if (r.status === 204 || !r.content) return null;
    try {
      return r.json();
    } catch {
      return r.text;
    }
  }

  static _apiError(r) {
    let data = {};
    try {
      data = r.json();
    } catch {
      data = {};
    }
    let message = "Permintaan gagal";
    let errors = null;
    if (isPlainObject(data)) {
      message = data.message || data.error || message;
      errors = data.errors;
    }
    if (isPlainObject(errors)) {
      const details = [];
      for (const [key, rawValue] of Object.entries(errors)) {
        const value = Array.isArray(rawValue)
          ? rawValue.join(", ")
          : rawValue;
        details.push(`${key}: ${value}`);
      }
      if (details.length) {
        message = `${message} (${details.join("; ")})`;
      }
    }
    message = `${message} (HTTP ${r.status})`;
    return new MonevError(String(message), {
      status: r.status,
      payload: data,
    });
  }

  async home(refresh = true) {
    if (refresh || this._home === null) {
      const data = await this._api("GET", "/users/me/home");
      const value = unwrapDict(data);
      this._home = value;
    }
    return this._home || {};
  }

  async me() {
    const data = await this._api("GET", "/users/me");
    return unwrapDict(data);
  }

  async submitToday(activity, lesson, obstacle, dryRun = false) {
    const home = await this.home(true);
    if (home.is_holiday || home.is_scheduled_off_day) {
      return { ok: false, reason: "holiday", home };
    }
    if (home.has_attendance || home.has_daily_log) {
      return { ok: false, reason: "already", home };
    }

    const today = todayDate(new Date(), this.config.timeZone);
    const day = String(home.date || today).slice(0, 10);
    if (day !== today) {
      throw new MonevError(
        `Tanggal server (${day}) berbeda dari tanggal WIB (${today}). ` +
          "Bot tidak mengirim agar tidak salah tanggal. " +
          "Coba lagi atau isi manual di Monev.",
      );
    }
    const payload = {
      date: day,
      status: "PRESENT",
      activity_log: activity.trim(),
      lesson_learned: lesson.trim(),
      obstacles: obstacle.trim(),
    };

    // Pengaman terakhir: jangan pernah mengirim field kosong/pendek.
    for (const [key, label] of [
      ["activity_log", "Uraian aktivitas"],
      ["lesson_learned", "Pembelajaran"],
      ["obstacles", "Kendala"],
    ]) {
      if (charLength(payload[key]) < MIN_CHARS) {
        throw new MonevError(
          `${label} kurang dari ${MIN_CHARS} karakter; tidak dikirim.`,
        );
      }
    }

    if (dryRun) {
      return {
        ok: true,
        reason: "dry_run",
        home,
        date: day,
        payload,
      };
    }

    const data = await this._api("POST", "/attendances/with-daily-log", {
      json: payload,
    });
    return {
      ok: true,
      reason: "submitted",
      home,
      date: day,
      data,
    };
  }
}
