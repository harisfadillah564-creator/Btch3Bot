/**
 * Klien HTTP kecil dengan cookie jar, timeout, dan redirect manual.
 */

import { HttpError } from "./errors.js";

export function urlJoin(base, relative) {
  try {
    return new URL(relative, base).href;
  } catch {
    return relative;
  }
}

function isPlainObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function headerKey(headers, name) {
  const lower = name.toLowerCase();
  for (const key of Object.keys(headers)) {
    if (key.toLowerCase() === lower) return key;
  }
  return undefined;
}

function hasHeader(headers, name) {
  return headerKey(headers, name) !== undefined;
}

function setHeaderDefault(headers, name, value) {
  if (!hasHeader(headers, name)) headers[name] = value;
}

function deleteHeader(headers, name) {
  const key = headerKey(headers, name);
  if (key !== undefined) delete headers[key];
}

function getSetCookies(headers) {
  if (typeof headers.getSetCookie === "function") {
    return headers.getSetCookie();
  }
  const raw = headers.get("set-cookie");
  if (!raw) return [];
  return raw.split(/,(?=\s*[^;=,\s]+=)/);
}

function defaultCookiePath(pathname) {
  if (!pathname || !pathname.startsWith("/")) return "/";
  if (pathname === "/") return "/";
  const index = pathname.lastIndexOf("/");
  if (index <= 0) return "/";
  return pathname.slice(0, index);
}

export class HttpSession {
  constructor({ headers = {} } = {}) {
    this.baseHeaders = { ...headers };
    this.cookies = [];
  }

  clearCookies() {
    this.cookies = [];
  }

  getCookie(name) {
    const current = Date.now();
    const match = this.cookies.find(
      (cookie) =>
        cookie.name === name &&
        (cookie.expires === null || cookie.expires > current),
    );
    return match ? match.value : undefined;
  }

  _storeCookies(url, headers) {
    const host = url.hostname.toLowerCase();
    const requestPath = url.pathname || "/";
    for (const header of getSetCookies(headers)) {
      const segments = header.split(";");
      const first = segments.shift() || "";
      const eq = first.indexOf("=");
      if (eq < 0) continue;
      const name = first.slice(0, eq).trim();
      const value = first.slice(eq + 1).trim();
      if (!name) continue;

      let domain = host;
      let hostOnly = true;
      let cookiePath = defaultCookiePath(requestPath);
      let secure = false;
      let expires = null;
      let maxAge = null;
      let domainValid = true;

      for (const segment of segments) {
        const idx = segment.indexOf("=");
        const attr = (
          idx >= 0 ? segment.slice(0, idx) : segment
        )
          .trim()
          .toLowerCase();
        const val = idx >= 0 ? segment.slice(idx + 1).trim() : "";
        if (attr === "domain" && val) {
          const normalized = val.replace(/^\./, "").toLowerCase();
          if (host === normalized || host.endsWith(`.${normalized}`)) {
            domain = normalized;
            hostOnly = false;
          } else {
            domainValid = false;
          }
        } else if (attr === "path" && val.startsWith("/")) {
          cookiePath = val;
        } else if (attr === "secure") {
          secure = true;
        } else if (attr === "max-age") {
          const seconds = Number.parseInt(val, 10);
          if (!Number.isNaN(seconds)) maxAge = seconds;
        } else if (attr === "expires") {
          const parsed = Date.parse(val);
          if (!Number.isNaN(parsed)) expires = parsed;
        }
      }

      if (!domainValid) continue;
      if (maxAge !== null) expires = Date.now() + maxAge * 1000;

      this.cookies = this.cookies.filter(
        (cookie) =>
          !(
            cookie.name === name &&
            cookie.domain === domain &&
            cookie.path === cookiePath
          ),
      );
      if (expires !== null && expires <= Date.now()) continue;

      this.cookies.push({
        name,
        value,
        domain,
        hostOnly,
        path: cookiePath,
        secure,
        expires,
      });
    }
  }

  _cookieHeader(url) {
    const current = Date.now();
    const pathname = url.pathname || "/";
    const host = url.hostname.toLowerCase();
    const parts = [];
    for (const cookie of this.cookies) {
      if (cookie.expires !== null && cookie.expires <= current) continue;
      if (cookie.secure && url.protocol !== "https:") continue;
      if (cookie.hostOnly) {
        if (host !== cookie.domain) continue;
      } else if (!(host === cookie.domain || host.endsWith(`.${cookie.domain}`))) {
        continue;
      }
      const cookiePath = cookie.path;
      if (pathname !== cookiePath) {
        if (!pathname.startsWith(cookiePath)) continue;
        if (!cookiePath.endsWith("/") && pathname[cookiePath.length] !== "/") {
          continue;
        }
      }
      parts.push(`${cookie.name}=${cookie.value}`);
    }
    return parts.join("; ");
  }

  async request(method, rawUrl, options = {}) {
    const {
      headers: callHeaders = {},
      json,
      body,
      params,
      timeout = 30,
      allowRedirects = true,
    } = options;

    let currentUrl;
    try {
      currentUrl = new URL(rawUrl);
    } catch {
      throw new HttpError(`URL tidak valid: ${rawUrl}`);
    }
    if (params) {
      for (const [key, value] of Object.entries(params)) {
        if (value !== undefined && value !== null) {
          currentUrl.searchParams.set(key, String(value));
        }
      }
    }

    let currentMethod = method.toUpperCase();
    const requestHeaders = {};
    for (const [key, value] of Object.entries({
      ...this.baseHeaders,
      ...callHeaders,
    })) {
      if (value !== undefined && value !== null) {
        requestHeaders[key] = String(value);
      }
    }

    let currentBody;
    if (json !== undefined) {
      currentBody = JSON.stringify(json);
      setHeaderDefault(requestHeaders, "Content-Type", "application/json");
    } else if (body !== undefined) {
      currentBody = body;
    }

    let redirects = 0;
    for (;;) {
      const headers = { ...requestHeaders };
      const cookie = this._cookieHeader(currentUrl);
      if (cookie && !hasHeader(headers, "cookie")) {
        headers.Cookie = cookie;
      }

      let res;
      try {
        res = await fetch(currentUrl.href, {
          method: currentMethod,
          headers,
          body:
            currentMethod === "GET" || currentMethod === "HEAD"
              ? undefined
              : currentBody,
          redirect: "manual",
          signal: AbortSignal.timeout(timeout * 1000),
        });
      } catch (err) {
        const detail =
          err?.cause?.code ||
          err?.cause?.message ||
          err?.message ||
          String(err);
        const message =
          err?.name === "TimeoutError"
            ? `Request timeout setelah ${timeout} detik`
            : detail;
        throw new HttpError(message, { cause: err });
      }

      this._storeCookies(currentUrl, res.headers);
      const text = await res.text();
      const response = {
        url: currentUrl.href,
        status: res.status,
        statusCode: res.status,
        headers: res.headers,
        text,
        content: text.length > 0,
        isRedirect:
          res.status >= 300 &&
          res.status < 400 &&
          res.headers.has("location"),
        json() {
          return JSON.parse(text);
        },
      };

      if (!allowRedirects || !response.isRedirect) return response;

      redirects += 1;
      if (redirects > 20) throw new HttpError("Terlalu banyak redirect.");
      let nextUrl;
      try {
        nextUrl = new URL(res.headers.get("location"), currentUrl);
      } catch {
        throw new HttpError("Location redirect tidak valid.");
      }
      if (
        res.status === 303 ||
        ((res.status === 301 || res.status === 302) &&
          currentMethod === "POST")
      ) {
        currentMethod = "GET";
        currentBody = undefined;
        deleteHeader(requestHeaders, "content-type");
        deleteHeader(requestHeaders, "content-length");
      }
      if (nextUrl.hostname !== currentUrl.hostname) {
        deleteHeader(requestHeaders, "authorization");
        deleteHeader(requestHeaders, "cookie");
      }
      currentUrl = nextUrl;
    }
  }

  get(url, options = {}) {
    return this.request("GET", url, options);
  }

  post(url, options = {}) {
    return this.request("POST", url, options);
  }
}

export { isPlainObject, setHeaderDefault };
