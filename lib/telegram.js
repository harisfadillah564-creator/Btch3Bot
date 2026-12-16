/**
 * Klien Bot API Telegram.
 */

import { TelegramError } from "./errors.js";

export class Telegram {
  constructor(token) {
    this.token = token;
    this.base = `https://api.telegram.org/bot${token}`;
  }

  async call(method, params = {}) {
    let res;
    try {
      res = await fetch(`${this.base}/${method}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(params),
        signal: AbortSignal.timeout(30 * 1000),
      });
    } catch (err) {
      const detail = err?.cause?.message || err?.message || String(err);
      throw new TelegramError(`Telegram tidak bisa dihubungi: ${detail}`);
    }

    let data;
    const text = await res.text();
    try {
      data = JSON.parse(text);
    } catch {
      throw new TelegramError(
        `Respons Telegram tidak valid (HTTP ${res.status}).`,
      );
    }
    if (!data || !data.ok) {
      throw new TelegramError(
        `Telegram ${method}: ${(data && data.description) || "gagal"}`,
      );
    }
    return data.result;
  }

  async send(chatId, text, { reply_markup, reply_to } = {}) {
    const params = {
      chat_id: chatId,
      text,
      parse_mode: "HTML",
      disable_web_page_preview: true,
    };
    if (reply_markup) params.reply_markup = reply_markup;
    if (reply_to) params.reply_to_message_id = reply_to;
    return this.call("sendMessage", params);
  }

  async updates(offset) {
    const params = {
      timeout: 0,
      allowed_updates: ["message"],
    };
    if (offset !== undefined && offset !== null) params.offset = offset;
    const result = await this.call("getUpdates", params);
    return Array.isArray(result) ? result : [];
  }

  async confirm(offset) {
    // Memanggil getUpdates dengan offset menandai update sebelumnya sudah dibaca.
    await this.call("getUpdates", { offset, timeout: 0, limit: 1 });
  }

  async setWebhook(url, { secretToken } = {}) {
    const params = { url, allowed_updates: ["message"] };
    if (secretToken) params.secret_token = secretToken;
    return this.call("setWebhook", params);
  }

  async deleteWebhook() {
    return this.call("deleteWebhook", {});
  }

  async webhookInfo() {
    return this.call("getWebhookInfo", {});
  }
}
