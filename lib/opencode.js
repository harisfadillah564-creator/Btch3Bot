/**
 * Klien OpenCode Console/Inference API untuk daftar model dan generasi teks.
 *
 * Setiap panggilan generate bersifat stateless: riwayat percakapan dikirim
 * eksplisit oleh pemanggil, sehingga sesi /ai baru selalu mulai dari konteks
 * kosong.
 */

import {
  DEFAULT_OPENCODE_MAX_OUTPUT_TOKENS,
  createConfig,
} from "./config.js";
import { OpenCodeError } from "./errors.js";

const MODELS_CACHE_TTL_MS = 5 * 60 * 1000;
const REQUEST_TIMEOUT_MS = 60 * 1000;
const SUPPORTED_PROTOCOLS = [
  "chat-completions",
  "responses",
  "messages",
  "generate-content",
];
const DEFAULT_PROTOCOL_PATHS = {
  "chat-completions": "/openai/v1",
  responses: "/openai/v1",
  messages: "/anthropic/v1",
  "generate-content": "/google/v1beta",
};

const trimSlash = (value) => String(value || "").replace(/\/+$/, "");

function isPlainObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isFreeModel(raw) {
  const id = String((raw && raw.id) || "");
  if (/(^|[-_])free($|[-_])/i.test(id)) return true;
  const price = raw && raw.cost && raw.cost.text;
  const input = price && price.input && price.input.price;
  const output = price && price.output && price.output.price;
  return input === 0 && output === 0;
}

function pickProtocol(raw) {
  const api = raw && raw.api;
  if (!isPlainObject(api)) return null;
  for (const protocol of SUPPORTED_PROTOCOLS) {
    const entry = api[protocol];
    if (isPlainObject(entry)) {
      return {
        protocol,
        baseUrl: typeof entry.base_url === "string" ? entry.base_url : "",
      };
    }
  }
  return null;
}

export function normalizeModel(raw, inferenceBase, catalog = null) {
  if (!isPlainObject(raw) || raw.type !== "chat" || !raw.id) return null;
  if (isFreeModel(raw)) return null;
  const picked = pickProtocol(raw);
  if (!picked) return null;
  const base =
    trimSlash(picked.baseUrl) ||
    `${trimSlash(inferenceBase)}${DEFAULT_PROTOCOL_PATHS[picked.protocol]}`;
  return {
    id: String(raw.id),
    name: String(raw.name || raw.id),
    protocol: picked.protocol,
    baseUrl: base,
    provider: raw.owned_by ? String(raw.owned_by) : null,
    catalog: catalog || null,
  };
}

function isGoModel(model) {
  return Boolean(
    model &&
      (model.catalog === "go" ||
        String(model.baseUrl || "").includes("/inference/go/")),
  );
}

function extractRawModels(data) {
  if (Array.isArray(data)) return data;
  if (isPlainObject(data) && Array.isArray(data.data)) return data.data;
  if (isPlainObject(data)) {
    const models = [];
    for (const provider of Object.values(data)) {
      if (!isPlainObject(provider)) continue;
      if (Array.isArray(provider.data)) models.push(...provider.data);
      if (isPlainObject(provider.models)) {
        models.push(...Object.values(provider.models));
      }
    }
    return models;
  }
  return [];
}

function contentToText(content) {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .map((item) => {
      if (typeof item === "string") return item;
      if (!isPlainObject(item)) return "";
      if (typeof item.text === "string") return item.text;
      if (typeof item.content === "string") return item.content;
      return "";
    })
    .join("");
}

function extractErrorMessage(status, data, text) {
  let message = "";
  if (isPlainObject(data)) {
    if (typeof data.error === "string") {
      message = data.error;
    } else if (isPlainObject(data.error) && typeof data.error.message === "string") {
      message = data.error.message;
    } else if (typeof data.message === "string") {
      message = data.message;
    }
  }
  if (!message) message = String(text || "").trim().slice(0, 200);
  const hints = {
    400: "Permintaan ke OpenCode tidak valid.",
    401: "API key OpenCode tidak valid atau kedaluwarsa.",
    402: "Saldo/kredit OpenCode tidak cukup.",
    403: "Akses model ditolak. Model gratis hanya bisa dipakai lewat aplikasi OpenCode.",
    404: "Model atau endpoint OpenCode tidak ditemukan.",
    410: "Model OpenCode sudah deprecated.",
    429: "Rate limit OpenCode tercapai. Coba lagi sebentar.",
  };
  const base = hints[status] || `OpenCode gagal (HTTP ${status}).`;
  return message && !base.includes(message) ? `${base} ${message}` : base;
}

export class OpenCodeClient {
  constructor({
    config = createConfig(),
    fetchImpl = null,
    timeoutMs = REQUEST_TIMEOUT_MS,
  } = {}) {
    this.config = config;
    this.fetchImpl = fetchImpl || ((...args) => fetch(...args));
    this.timeoutMs = timeoutMs;
    this._modelsCache = null;
    this._modelsCachedAt = 0;
  }

  _requireKey() {
    if (!this.config.opencodeApiKey) {
      throw new OpenCodeError(
        "OPENCODE_API_KEY belum diisi di Worker/CLI.",
      );
    }
  }

  _headers(sessionId = null) {
    const headers = {
      Authorization: `Bearer ${this.config.opencodeApiKey}`,
      "Content-Type": "application/json",
      Accept: "application/json",
      "User-Agent": this.config.opencodeUserAgent || "monev-absensi-bot/1.0",
    };
    if (sessionId) headers["x-opencode-session"] = String(sessionId);
    return headers;
  }

  async _request(url, options = {}) {
    this._requireKey();
    const { sessionId = null, ...requestOptions } = options;
    let res;
    try {
      res = await this.fetchImpl(url, {
        ...requestOptions,
        headers: {
          ...this._headers(sessionId),
          ...(requestOptions.headers || {}),
        },
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch (err) {
      const detail = err?.cause?.message || err?.message || String(err);
      throw new OpenCodeError(`OpenCode tidak bisa dihubungi: ${detail}`);
    }
    const text = await res.text();
    let data = null;
    try {
      data = text ? JSON.parse(text) : null;
    } catch {
      data = null;
    }
    if (!res.ok) {
      throw new OpenCodeError(
        extractErrorMessage(res.status, data, text),
        { status: res.status, payload: data },
      );
    }
    return data;
  }

  async _listCatalog(url, base, catalog) {
    const data = await this._request(url, { method: "GET" });
    const models = [];
    for (const raw of extractRawModels(data)) {
      const model = normalizeModel(raw, base, catalog);
      if (model) models.push(model);
    }
    return models;
  }

  async listModels({ refresh = false } = {}) {
    this._requireKey();
    if (
      !refresh &&
      this._modelsCache &&
      Date.now() - this._modelsCachedAt < MODELS_CACHE_TTL_MS
    ) {
      return this._modelsCache;
    }
    const results = await Promise.allSettled([
      this._listCatalog(
        this.config.opencodeGoModelsUrl,
        this.config.opencodeGoInferenceBase,
        "go",
      ),
      this._listCatalog(
        this.config.opencodeModelsUrl,
        this.config.opencodeInferenceBase,
        "opencode",
      ),
    ]);
    const merged = new Map();
    const errors = [];
    for (const result of results) {
      if (result.status === "rejected") {
        errors.push(result.reason);
        continue;
      }
      for (const model of result.value) {
        if (!merged.has(model.id)) merged.set(model.id, model);
      }
    }
    if (!merged.size) {
      if (errors.length) {
        const preferred =
          errors.find((err) => err && err.status === 401) || errors[0];
        throw preferred;
      }
      throw new OpenCodeError("Tidak ada model chat OpenCode yang tersedia.");
    }
    const models = [...merged.values()].sort((a, b) =>
      a.id.localeCompare(b.id),
    );
    this._modelsCache = models;
    this._modelsCachedAt = Date.now();
    return models;
  }

  async resolveModel(id) {
    this._requireKey();
    const target = String(id || this.config.opencodeModel || "").trim();
    if (!target) throw new OpenCodeError("Model OpenCode belum dipilih.");
    const models = await this.listModels();
    const found = models.find((model) => model.id === target);
    if (!found) {
      throw new OpenCodeError(
        `Model "${target}" tidak tersedia. Cek daftar dengan /models.`,
      );
    }
    return found;
  }

  async generate({
    model,
    system,
    messages,
    sessionId = null,
    maxOutputTokens = this.config.opencodeMaxOutputTokens ||
      DEFAULT_OPENCODE_MAX_OUTPUT_TOKENS,
  }) {
    this._requireKey();
    const resolved =
      typeof model === "string" ? await this.resolveModel(model) : model;
    if (!resolved || !resolved.id || !resolved.protocol) {
      throw new OpenCodeError("Model OpenCode tidak valid.");
    }
    if (isGoModel(resolved) && !sessionId) {
      throw new OpenCodeError(
        "OpenCode Go membutuhkan session ID untuk setiap percakapan.",
      );
    }
    const history = Array.isArray(messages) ? messages : [];
    const limit = Number.isFinite(Number(maxOutputTokens))
      ? Math.max(1, Math.trunc(Number(maxOutputTokens)))
      : DEFAULT_OPENCODE_MAX_OUTPUT_TOKENS;

    if (resolved.protocol === "chat-completions") {
      return this._generateChatCompletions(
        resolved,
        system,
        history,
        limit,
        sessionId,
      );
    }
    if (resolved.protocol === "responses") {
      return this._generateResponses(
        resolved,
        system,
        history,
        limit,
        sessionId,
      );
    }
    if (resolved.protocol === "messages") {
      return this._generateMessages(
        resolved,
        system,
        history,
        limit,
        sessionId,
      );
    }
    if (resolved.protocol === "generate-content") {
      return this._generateGemini(
        resolved,
        system,
        history,
        limit,
        sessionId,
      );
    }
    throw new OpenCodeError(
      `Protokol model "${resolved.protocol}" belum didukung.`,
    );
  }

  async _generateChatCompletions(model, system, messages, maxTokens, sessionId) {
    const payload = {
      model: model.id,
      messages: [
        ...(system ? [{ role: "system", content: system }] : []),
        ...messages.map(({ role, content }) => ({ role, content })),
      ],
      max_tokens: maxTokens,
      stream: false,
    };
    const data = await this._request(`${trimSlash(model.baseUrl)}/chat/completions`, {
      method: "POST",
      sessionId,
      body: JSON.stringify(payload),
    });
    const message =
      data && Array.isArray(data.choices) && data.choices[0]
        ? data.choices[0].message
        : null;
    const text = contentToText(message && message.content).trim();
    if (!text) {
      throw new OpenCodeError("OpenCode tidak mengembalikan teks.");
    }
    return text;
  }

  async _generateResponses(model, system, messages, maxTokens, sessionId) {
    const payload = {
      model: model.id,
      instructions: system || "",
      input: messages.map(({ role, content }) => ({ role, content })),
      max_output_tokens: maxTokens,
    };
    const data = await this._request(`${trimSlash(model.baseUrl)}/responses`, {
      method: "POST",
      sessionId,
      body: JSON.stringify(payload),
    });
    if (data && typeof data.output_text === "string" && data.output_text.trim()) {
      return data.output_text.trim();
    }
    let text = "";
    if (data && Array.isArray(data.output)) {
      for (const item of data.output) {
        if (!isPlainObject(item)) continue;
        if (Array.isArray(item.content)) {
          for (const part of item.content) {
            if (
              isPlainObject(part) &&
              (part.type === "output_text" || part.type === "text") &&
              typeof part.text === "string"
            ) {
              text += part.text;
            }
          }
        } else if (typeof item.text === "string") {
          text += item.text;
        }
      }
    }
    if (!text.trim()) {
      throw new OpenCodeError("OpenCode tidak mengembalikan teks.");
    }
    return text.trim();
  }

  async _generateMessages(model, system, messages, maxTokens, sessionId) {
    const payload = {
      model: model.id,
      max_tokens: maxTokens,
      ...(system ? { system } : {}),
      messages: messages.map(({ role, content }) => ({ role, content })),
    };
    const data = await this._request(`${trimSlash(model.baseUrl)}/messages`, {
      method: "POST",
      sessionId,
      headers: { "anthropic-version": "2023-06-01" },
      body: JSON.stringify(payload),
    });
    let text = "";
    if (data && Array.isArray(data.content)) {
      for (const item of data.content) {
        if (
          isPlainObject(item) &&
          item.type === "text" &&
          typeof item.text === "string"
        ) {
          text += item.text;
        }
      }
    } else if (data && typeof data.content === "string") {
      text = data.content;
    }
    if (!text.trim()) {
      throw new OpenCodeError("OpenCode tidak mengembalikan teks.");
    }
    return text.trim();
  }

  async _generateGemini(model, system, messages, maxTokens, sessionId) {
    const payload = {
      ...(system
        ? { systemInstruction: { parts: [{ text: system }] } }
        : {}),
      contents: messages.map(({ role, content }) => ({
        role: role === "assistant" ? "model" : "user",
        parts: [{ text: content }],
      })),
      generationConfig: { maxOutputTokens: maxTokens },
    };
    const url =
      `${trimSlash(model.baseUrl)}/models/` +
      `${encodeURIComponent(model.id)}:generateContent`;
    const data = await this._request(url, {
      method: "POST",
      sessionId,
      body: JSON.stringify(payload),
    });
    let text = "";
    const candidate =
      data && Array.isArray(data.candidates) ? data.candidates[0] : null;
    const parts =
      candidate && candidate.content && Array.isArray(candidate.content.parts)
        ? candidate.content.parts
        : [];
    for (const part of parts) {
      if (isPlainObject(part) && typeof part.text === "string") {
        text += part.text;
      }
    }
    if (!text.trim()) {
      throw new OpenCodeError("OpenCode tidak mengembalikan teks.");
    }
    return text.trim();
  }
}

export function newOpenCodeClient({ config = createConfig(), ...options } = {}) {
  return new OpenCodeClient({ config, ...options });
}
