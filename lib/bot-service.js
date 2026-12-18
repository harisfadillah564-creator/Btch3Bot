/**
 * Logika pemrosesan update Telegram yang dipakai bersama oleh:
 * - webhook Cloudflare Worker, dan
 * - CLI `poll` (fallback manual / debugging).
 */

import {
  DEFAULT_OPENCODE_MODEL,
  createConfig,
  localDateFromTimestamp,
  now,
  todayDate,
} from "./config.js";
import { OpenCodeError } from "./errors.js";
import {
  absenAlreadyText,
  absenHintText,
  absenOkText,
  aiErrorText,
  aiHintText,
  aiPreviewKeyboard,
  aiPreviewText,
  cancelText,
  dryRunText,
  errorText,
  esc,
  helpKeyboard,
  helpText,
  holidayText,
  idText,
  menuBackKeyboard,
  modelChangedText,
  modelInfoText,
  modelListFooter,
  modelListHeader,
  noAiSessionText,
  noModelsText,
  noPreviewText,
  notConfiguredText,
  parseAbsen,
  revisionHintText,
  staleMessageText,
  statusKeyboard,
  statusText,
  unknownCommandText,
  validateFields,
  validationText,
} from "./format.js";
import { parseLogbook } from "./logbook.js";
import { LOGBOOK_SYSTEM_PROMPT } from "./logbook-prompt.js";
import { newClient } from "./monev.js";
import { newOpenCodeClient } from "./opencode.js";
import { createStateStore } from "./state-store.js";

function errorMessage(exc) {
  return exc instanceof Error ? exc.message : String(exc);
}

function newSessionId() {
  if (
    globalThis.crypto &&
    typeof globalThis.crypto.randomUUID === "function"
  ) {
    return `monev-${globalThis.crypto.randomUUID()}`;
  }
  return `monev-${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

function checkMessageDate(message, config) {
  const sentAt = message.date;
  if (!sentAt) return null;
  const parsedTs = Number(sentAt);
  const sentTs = Number.isFinite(parsedTs) ? Math.trunc(parsedTs) : 0;
  if (!sentTs) return "invalid";
  if (now().getTime() / 1000 - sentTs > config.maxMessageAgeHours * 3600) {
    return "too_old";
  }
  const sentDay = localDateFromTimestamp(sentTs, config.timeZone);
  if (sentDay !== todayDate(now(), config.timeZone)) return "not_today";
  return null;
}

async function checkMessageDateAndReply(
  message,
  config,
  tg,
  chatId,
  resendCommand = "/absen",
) {
  const problem = checkMessageDate(message, config);
  if (!problem) return true;
  if (problem === "invalid") {
    await tg.send(chatId, helpText());
  } else {
    await tg.send(chatId, staleMessageText(problem, resendCommand));
  }
  return false;
}

function submitResultText(result, config, modelId = null) {
  let text;
  if (result.reason === "submitted") {
    text = absenOkText(result, config);
  } else if (result.reason === "dry_run") {
    text = dryRunText(result, config);
  } else if (result.reason === "already") {
    text = absenAlreadyText(result.home, config);
  } else {
    text = holidayText(result.home, config);
  }
  if (modelId) {
    text += `\n🤖 <code>${esc(modelId)}</code>`;
  }
  return text;
}

async function sendSubmitResult(result, config, tg, chatId, modelId = null) {
  await tg.send(chatId, submitResultText(result, config, modelId));
}

function modelListChunks(
  entries,
  { header = "", footer = "" } = {},
  limit = 3700,
) {
  const groups = [];
  let lines = [];
  let length = 0;
  for (const { number, id } of entries) {
    const line = `${number}. ${esc(id)}`;
    if (lines.length && length + line.length + 1 > limit) {
      groups.push(lines);
      lines = [];
      length = 0;
    }
    lines.push(line);
    length += line.length + 1;
  }
  if (lines.length) groups.push(lines);
  return groups.map((group, index) => {
    const parts = [];
    if (index === 0 && header) parts.push(header);
    parts.push(`<pre>${group.join("\n")}</pre>`);
    if (index === groups.length - 1 && footer) parts.push(footer);
    return parts.join("\n\n");
  });
}

async function generateAiDraft({
  aiClient,
  modelInfo,
  messages,
  sessionId,
  config,
}) {
  const request = (history) =>
    aiClient.generate({
      model: modelInfo,
      system: LOGBOOK_SYSTEM_PROMPT,
      messages: history,
      sessionId,
      maxOutputTokens: config.opencodeMaxOutputTokens,
    });

  let raw = await request(messages);
  let draft = parseLogbook(raw);
  let errors = validateFields(draft);
  if (errors.length) {
    const fields = errors.map((item) => item.label).join(", ");
    raw = await request([
      ...messages,
      { role: "assistant", content: raw },
      {
        role: "user",
        content:
          `Hasil sebelumnya belum valid: ${fields} kurang dari 100 karakter ` +
          "atau format tidak lengkap. Tulis ulang seluruh laporan dengan " +
          "format yang sama dan pastikan setiap bagian minimal 100 karakter.",
      },
    ]);
    draft = parseLogbook(raw);
    errors = validateFields(draft);
  }
  if (errors.length) {
    const fields = errors.map((item) => item.label).join(", ");
    throw new OpenCodeError(
      `Hasil AI belum valid (${fields}). Coba perjelas catatan.`,
    );
  }
  return { raw, draft };
}

export function createBotRuntime({
  telegram,
  config = createConfig(),
  dryRun = config.dryRun,
  allowedChat = config.telegramChatId,
  allowedUser = config.telegramAllowedUserId,
  clientFactory = (cfg) => newClient({ config: cfg }),
  aiClientFactory = (cfg) => newOpenCodeClient({ config: cfg }),
  stateKv = null,
} = {}) {
  if (!telegram) {
    throw new Error("createBotRuntime membutuhkan telegram client");
  }
  let client = null;
  let clientPromise = null;
  let aiClient = null;
  const store = createStateStore(stateKv);
  const modelKey = (chatId) => `monev:model:${String(chatId)}`;
  const sessionKey = (chatId) => `monev:session:${String(chatId)}`;

  async function getClient() {
    if (client) return client;
    if (!clientPromise) {
      clientPromise = (async () => {
        const candidate = clientFactory(config);
        if (!candidate || typeof candidate.login !== "function") {
          throw new Error("client Monev tidak valid");
        }
        await candidate.login();
        client = candidate;
        return candidate;
      })().finally(() => {
        clientPromise = null;
      });
    }
    return clientPromise;
  }

  function getAiClient() {
    if (aiClient) return aiClient;
    const candidate = aiClientFactory(config);
    if (
      !candidate ||
      typeof candidate.generate !== "function" ||
      typeof candidate.listModels !== "function"
    ) {
      throw new Error("client OpenCode tidak valid");
    }
    aiClient = candidate;
    return aiClient;
  }

  async function selectedModel(chatId) {
    const stored = await store.get(modelKey(chatId));
    return stored || config.opencodeModel || DEFAULT_OPENCODE_MODEL;
  }

  async function selectModel(chatId, modelId) {
    await store.put(modelKey(chatId), String(modelId));
  }

  async function getAiSession(chatId) {
    const key = sessionKey(chatId);
    const raw = await store.get(key);
    if (!raw) return null;
    let session;
    try {
      session = typeof raw === "string" ? JSON.parse(raw) : raw;
    } catch {
      await store.delete(key);
      return null;
    }
    if (
      !session ||
      typeof session !== "object" ||
      !session.draft ||
      !session.modelInfo ||
      !Array.isArray(session.messages)
    ) {
      await store.delete(key);
      return null;
    }
    const current = now();
    const today = todayDate(current, config.timeZone);
    if (session.date !== today || !session.expiresAt || session.expiresAt <= current.getTime()) {
      await store.delete(key);
      return null;
    }
    return session;
  }

  async function saveAiSession(chatId, session) {
    const ttl = Math.max(
      60,
      Math.ceil((session.expiresAt - Date.now()) / 1000),
    );
    await store.put(sessionKey(chatId), JSON.stringify(session), {
      expirationTtl: ttl,
    });
  }

  async function clearAiSession(chatId) {
    await store.delete(sessionKey(chatId));
  }

  return {
    telegram,
    config,
    dryRun: Boolean(dryRun),
    allowedChat: String(allowedChat || "").trim(),
    allowedUser: String(allowedUser || "").trim(),
    statePersistent: store.persistent,
    getClient,
    getAiClient,
    selectedModel,
    selectModel,
    getAiSession,
    saveAiSession,
    clearAiSession,
  };
}

/**
 * Proses satu update Telegram. Error per-perintah ditangkap dan dibalas ke
 * chat; error di luar itu dilempar ke pemanggil (untuk logging).
 */
export async function handleTelegramUpdate(update, runtime) {
  const {
    telegram: tg,
    config,
    dryRun,
    allowedChat,
    allowedUser,
    getClient,
    getAiClient,
    selectedModel,
    selectModel,
    getAiSession,
    saveAiSession,
    clearAiSession,
  } = runtime;
  if (update && update.callback_query) {
    return handleCallbackQuery(update.callback_query);
  }
  const message = (update && update.message) || {};
  const chat = message.chat || {};
  const chatId = chat.id;
  const text = String(message.text || "").trim();
  if (chatId === null || chatId === undefined || !text) {
    return { handled: false, reason: "ignored" };
  }

  const parsed = /^\s*(\S+)(?:\s+([\s\S]*))?$/.exec(text);
  const token = parsed ? parsed[1] : "";
  const isCommand = token.startsWith("/");
  const command = isCommand ? token.split("@")[0].toLowerCase() : "";
  const args = parsed && parsed[2] !== undefined ? parsed[2].trim() : "";

  if (allowedChat && String(chatId) !== allowedChat) {
    return { handled: false, reason: "chat_not_allowed" };
  }
  if (allowedUser && String((message.from || {}).id) !== allowedUser) {
    return { handled: false, reason: "user_not_allowed" };
  }

  if (!allowedChat && command !== "/start" && command !== "/id") {
    try {
      await tg.send(chatId, notConfiguredText());
    } catch (exc) {
      console.log(`WARN: gagal kirim pesan onboarding: ${errorMessage(exc)}`);
    }
    return { handled: false, reason: "not_configured" };
  }

  async function sendAiError(exc, context) {
    const safeMessage = errorMessage(exc);
    console.error(`ERROR AI ${context}: ${safeMessage}`);
    await tg.send(chatId, aiErrorText(safeMessage));
  }

  async function handleAiRevision(revisionText) {
    const revision = String(revisionText || "").trim();
    const session = await getAiSession(chatId);
    if (!session) {
      await tg.send(chatId, noAiSessionText());
      return;
    }
    if (!revision) {
      await tg.send(chatId, revisionHintText());
      return;
    }
    try {
      const ai = getAiClient();
      const messages = [
        ...session.messages,
        { role: "user", content: revision },
      ];
      const generated = await generateAiDraft({
        aiClient: ai,
        modelInfo: session.modelInfo,
        messages,
        sessionId: session.sessionId,
        config,
      });
      const updated = {
        ...session,
        messages: [
          ...messages,
          { role: "assistant", content: generated.raw },
        ],
        draft: generated.draft,
        expiresAt:
          Date.now() + Math.max(1, config.maxMessageAgeHours) * 3600 * 1000,
      };
      await saveAiSession(chatId, updated);
      await tg.send(
        chatId,
        aiPreviewText(
          updated.draft,
          { model: updated.modelId, date: updated.date },
          config,
        ),
        { reply_markup: aiPreviewKeyboard() },
      );
    } catch (exc) {
      await sendAiError(exc, "revisi");
    }
  }

  function isNotModified(exc) {
    return /message is not modified/i.test(errorMessage(exc));
  }

  async function answerCallback(callbackId, options = {}) {
    try {
      await tg.answerCallbackQuery(callbackId, options);
    } catch (exc) {
      console.log(`WARN: gagal jawab callback: ${errorMessage(exc)}`);
    }
  }

  async function editOrSend(
    targetChatId,
    messageId,
    text,
    replyMarkup,
  ) {
    if (messageId !== undefined && messageId !== null) {
      try {
        await tg.editMessageText(targetChatId, messageId, text, {
          reply_markup: replyMarkup,
        });
        return;
      } catch (exc) {
        if (isNotModified(exc)) return;
        console.log(`WARN: edit pesan gagal, kirim ulang: ${errorMessage(exc)}`);
      }
    }
    await tg.send(targetChatId, text, { reply_markup: replyMarkup });
  }

  async function clearMessageKeyboard(targetChatId, messageId) {
    if (messageId === undefined || messageId === null) return;
    try {
      await tg.editMessageReplyMarkup(targetChatId, messageId, {
        inline_keyboard: [],
      });
    } catch (exc) {
      if (!isNotModified(exc)) {
        console.log(`WARN: gagal hapus tombol: ${errorMessage(exc)}`);
      }
    }
  }

  async function handleCallbackQuery(callback) {
    const callbackId = callback.id;
    const data = String(callback.data || "");
    const targetChatId = callback.message?.chat?.id;
    const messageId = callback.message?.message_id;
    const userId = callback.from?.id;

    if (
      targetChatId === null ||
      targetChatId === undefined ||
      messageId === null ||
      messageId === undefined
    ) {
      await answerCallback(callbackId, {
        text: "Pesan tidak didukung.",
        showAlert: true,
      });
      return { handled: false, reason: "ignored" };
    }
    if (allowedChat && String(targetChatId) !== allowedChat) {
      await answerCallback(callbackId, {
        text: "Tidak diizinkan.",
        showAlert: true,
      });
      return { handled: false, reason: "chat_not_allowed" };
    }
    if (allowedUser && String(userId) !== allowedUser) {
      await answerCallback(callbackId, {
        text: "Tidak diizinkan.",
        showAlert: true,
      });
      return { handled: false, reason: "user_not_allowed" };
    }
    if (!allowedChat) {
      await answerCallback(callbackId, {
        text: "Bot belum aktif. Kirim /start.",
        showAlert: true,
      });
      return { handled: false, reason: "not_configured" };
    }

    try {
      if (data === "menu:home") {
        const active = await selectedModel(targetChatId);
        await editOrSend(
          targetChatId,
          messageId,
          helpText(null, active),
          helpKeyboard(config),
        );
        await answerCallback(callbackId);
      } else if (data === "menu:absen") {
        await editOrSend(
          targetChatId,
          messageId,
          absenHintText(),
          menuBackKeyboard(),
        );
        await answerCallback(callbackId);
      } else if (data === "menu:ai") {
        const running = Boolean(await getAiSession(targetChatId));
        await editOrSend(
          targetChatId,
          messageId,
          aiHintText(running),
          menuBackKeyboard(),
        );
        await answerCallback(callbackId);
      } else if (data === "menu:model") {
        const current = await selectedModel(targetChatId);
        await editOrSend(
          targetChatId,
          messageId,
          modelInfoText(current, config.opencodeModel),
          menuBackKeyboard(),
        );
        await answerCallback(callbackId);
      } else if (data === "menu:id") {
        await editOrSend(
          targetChatId,
          messageId,
          idText(targetChatId, userId),
          menuBackKeyboard(),
        );
        await answerCallback(callbackId);
      } else if (data === "status:refresh") {
        const home = await (await getClient()).home();
        await editOrSend(
          targetChatId,
          messageId,
          statusText(home, config),
          statusKeyboard(config),
        );
        await answerCallback(callbackId, { text: "Status diperbarui." });
      } else if (data === "ai:send") {
        const session = await getAiSession(targetChatId);
        if (!session) {
          await clearMessageKeyboard(targetChatId, messageId);
          await answerCallback(callbackId, {
            text: "Sesi AI sudah tidak ada · mulai /ai catatan",
            showAlert: true,
          });
          return {
            handled: true,
            command: "callback",
            chatId: targetChatId,
            ok: false,
          };
        }
        // Kosongkan sesi lebih dulu agar klik ganda tidak mengirim dua kali.
        await clearAiSession(targetChatId);
        let result;
        try {
          result = await (await getClient()).submitToday(
            session.draft.activity,
            session.draft.lesson,
            session.draft.obstacle,
            dryRun,
          );
        } catch (exc) {
          await saveAiSession(targetChatId, session);
          throw exc;
        }
        const resultText = submitResultText(result, config, session.modelId);
        try {
          await editOrSend(targetChatId, messageId, resultText, {
            inline_keyboard: [],
          });
        } catch (exc) {
          console.log(
            `WARN: gagal tampilkan hasil kirim: ${errorMessage(exc)}`,
          );
        }
        await answerCallback(callbackId, {
          text: result.reason === "dry_run" ? "Mode uji selesai." : "Terkirim.",
        });
      } else if (data === "ai:cancel") {
        const hadSession = Boolean(await getAiSession(targetChatId));
        await clearAiSession(targetChatId);
        await editOrSend(
          targetChatId,
          messageId,
          cancelText(hadSession),
          { inline_keyboard: [] },
        );
        await answerCallback(callbackId, {
          text: hadSession ? "Dibatalkan." : "Tidak ada sesi AI.",
        });
      } else {
        await answerCallback(callbackId, { text: "Aksi tidak dikenal." });
      }
      return { handled: true, command: "callback", chatId: targetChatId, action: data };
    } catch (exc) {
      const safeMessage = errorMessage(exc);
      console.error(`ERROR callback ${data || "-"}: ${safeMessage}`);
      await answerCallback(callbackId, {
        text: `Gagal: ${safeMessage}`,
        showAlert: true,
      });
      return {
        handled: true,
        command: "callback",
        chatId: targetChatId,
        action: data,
        ok: false,
      };
    }
  }

  try {
    if (command === "/start" || command === "/help") {
      const active = await selectedModel(chatId);
      await tg.send(chatId, helpText(allowedChat ? null : chatId, active), {
        reply_markup: allowedChat ? helpKeyboard(config) : undefined,
      });
    } else if (command === "/id") {
      const userId = (message.from || {}).id;
      await tg.send(chatId, idText(chatId, userId));
    } else if (command === "/status") {
      const home = await (await getClient()).home();
      await tg.send(chatId, statusText(home, config), {
        reply_markup: statusKeyboard(config),
      });
    } else if (command === "/models") {
      try {
        const models = await getAiClient().listModels();
        const sorted = [...models].sort((a, b) => a.id.localeCompare(b.id));
        const query = args.toLowerCase();
        const entries = sorted
          .map((model, index) => ({ number: index + 1, model }))
          .filter(
            ({ model }) =>
              !query ||
              model.id.toLowerCase().includes(query) ||
              model.name.toLowerCase().includes(query),
          );
        if (!entries.length) {
          await tg.send(chatId, noModelsText(args));
        } else {
          const active = await selectedModel(chatId);
          const chunks = modelListChunks(
            entries.map(({ number, model }) => ({
              number,
              id: model.id,
            })),
            {
              header: modelListHeader(entries.length, active),
              footer: modelListFooter(),
            },
          );
          for (const chunk of chunks) await tg.send(chatId, chunk);
        }
      } catch (exc) {
        await sendAiError(exc, "/models");
      }
    } else if (command === "/model") {
      try {
        const current = await selectedModel(chatId);
        if (!args) {
          await tg.send(chatId, modelInfoText(current, config.opencodeModel));
        } else {
          const target = args.replace(/^`+|`+$/g, "").trim();
          let model;
          if (/^\d+$/.test(target)) {
            const models = await getAiClient().listModels();
            const sorted = [...models].sort((a, b) =>
              a.id.localeCompare(b.id),
            );
            const index = Number.parseInt(target, 10) - 1;
            if (!Number.isInteger(index) || index < 0 || index >= sorted.length) {
              throw new OpenCodeError(
                `Nomor model tidak valid (1-${sorted.length}). Cek /models.`,
              );
            }
            model = sorted[index];
          } else {
            const requested =
              target === "default" ? config.opencodeModel : target;
            model = await getAiClient().resolveModel(requested);
          }
          await selectModel(chatId, model.id);
          const running = Boolean(await getAiSession(chatId));
          await tg.send(chatId, modelChangedText(model.id, running));
        }
      } catch (exc) {
        await sendAiError(exc, "/model");
      }
    } else if (command === "/batal") {
      const hadSession = Boolean(await getAiSession(chatId));
      await clearAiSession(chatId);
      await tg.send(chatId, cancelText(hadSession));
    } else if (command === "/kirim") {
      const session = await getAiSession(chatId);
      if (!session) {
        await tg.send(chatId, noPreviewText());
      } else {
        const result = await (await getClient()).submitToday(
          session.draft.activity,
          session.draft.lesson,
          session.draft.obstacle,
          dryRun,
        );
        await clearAiSession(chatId);
        await sendSubmitResult(result, config, tg, chatId, session.modelId);
      }
    } else if (command === "/ai") {
      if (!args) {
        const session = await getAiSession(chatId);
        await tg.send(chatId, aiHintText(Boolean(session)));
      } else if (
        await checkMessageDateAndReply(message, config, tg, chatId, "/ai")
      ) {
        try {
          const ai = getAiClient();
          const modelId = await selectedModel(chatId);
          const modelInfo = await ai.resolveModel(modelId);
          const messages = [{ role: "user", content: args }];
          const date = todayDate(now(), config.timeZone);
          const sessionId = newSessionId();
          const generated = await generateAiDraft({
            aiClient: ai,
            modelInfo,
            messages,
            sessionId,
            config,
          });
          const session = {
            sessionId,
            modelId: modelInfo.id,
            modelInfo,
            messages: [
              ...messages,
              { role: "assistant", content: generated.raw },
            ],
            draft: generated.draft,
            date,
            expiresAt:
              Date.now() +
              Math.max(1, config.maxMessageAgeHours) * 3600 * 1000,
          };
          await saveAiSession(chatId, session);
          await tg.send(
            chatId,
            aiPreviewText(
              session.draft,
              { model: session.modelId, date: session.date },
              config,
            ),
            { reply_markup: aiPreviewKeyboard() },
          );
        } catch (exc) {
          await sendAiError(exc, "/ai");
        }
      }
    } else if (command === "/revisi") {
      await handleAiRevision(args);
    } else if (command === "/absen") {
      // Jangan kirim laporan untuk hari yang salah kalau pesan
      // baru diproses setelah tengah malam.
      if (
        await checkMessageDateAndReply(message, config, tg, chatId, "/absen")
      ) {
        const { values, state } = parseAbsen(text);
        if (state === "empty") {
          await tg.send(chatId, absenHintText());
        } else {
          const errors = validateFields(values);
          if (errors.length) {
            await tg.send(chatId, validationText(errors));
          } else {
            const result = await (await getClient()).submitToday(
              values.activity,
              values.lesson,
              values.obstacle,
              dryRun,
            );
            await sendSubmitResult(result, config, tg, chatId);
          }
        }
      }
    } else if (!command) {
      if (await getAiSession(chatId)) {
        await handleAiRevision(text);
      } else {
        const active = await selectedModel(chatId);
        await tg.send(chatId, helpText(allowedChat ? null : chatId, active), {
          reply_markup: allowedChat ? helpKeyboard(config) : undefined,
        });
      }
    } else {
      await tg.send(chatId, unknownCommandText());
    }
    return { handled: true, command, chatId };
  } catch (exc) {
    const safeMessage = exc instanceof Error ? exc.message : String(exc);
    console.error(`ERROR memproses ${command || "pesan"}: ${safeMessage}`);
    console.error(exc);
    try {
      await tg.send(chatId, errorText(safeMessage));
    } catch (sendExc) {
      const sendMessage =
        sendExc instanceof Error ? sendExc.message : String(sendExc);
      console.log(`WARN: gagal kirim pesan error: ${sendMessage}`);
    }
    return { handled: true, command, chatId, ok: false };
  }
}
