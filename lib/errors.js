/**
 * Error khusus agar pesan ke pengguna tetap aman dan ringkas.
 */

export class MonevError extends Error {
  constructor(message, { status = null, payload = null } = {}) {
    super(message);
    this.name = "MonevError";
    this.status = status;
    this.payload = payload;
  }
}

export class TelegramError extends Error {
  constructor(message) {
    super(message);
    this.name = "TelegramError";
  }
}

export class OpenCodeError extends Error {
  constructor(message, { status = null, payload = null } = {}) {
    super(message);
    this.name = "OpenCodeError";
    this.status = status;
    this.payload = payload;
  }
}

export class HttpError extends Error {
  constructor(message, { cause } = {}) {
    super(message);
    this.name = "HttpError";
    if (cause !== undefined) this.cause = cause;
  }
}
