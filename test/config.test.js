import assert from "node:assert/strict";
import test from "node:test";

import {
  DEFAULT_API_BASE,
  DEFAULT_APP_BASE,
  DEFAULT_OPENCODE_GO_INFERENCE_BASE,
  DEFAULT_OPENCODE_GO_MODELS_URL,
  DEFAULT_OPENCODE_INFERENCE_BASE,
  DEFAULT_OPENCODE_MAX_OUTPUT_TOKENS,
  DEFAULT_OPENCODE_MODEL,
  DEFAULT_OPENCODE_MODELS_URL,
  DEFAULT_OPENCODE_USER_AGENT,
  DEFAULT_SSO_BASE,
  DEFAULT_TIME_ZONE,
  MonevError,
  constantTimeEqual,
  createConfig,
  formatClock,
  isWeekend,
  isValidWebhookSecret,
  localDateFromTimestamp,
  localParts,
  needEnv,
  parseDate,
  requireConfigValue,
  slotFromClock,
  tanggalId,
  todayDate,
} from "../monev_bot.js";

test("createConfig memakai default yang aman", () => {
  const config = createConfig({});
  assert.equal(config.apiBase, DEFAULT_API_BASE);
  assert.equal(config.appBase, DEFAULT_APP_BASE);
  assert.equal(config.ssoBase, DEFAULT_SSO_BASE);
  assert.equal(config.timeZone, DEFAULT_TIME_ZONE);
  assert.match(config.userAgent, /Mozilla\/5\.0/);
  assert.equal(config.monevUsername, "");
  assert.equal(config.monevPassword, "");
  assert.equal(config.telegramBotToken, "");
  assert.equal(config.telegramChatId, "");
  assert.equal(config.telegramAllowedUserId, "");
  assert.equal(config.webhookSecret, "");
  assert.equal(config.webhookUrl, "");
  assert.equal(config.dryRun, false);
  assert.equal(config.maxMessageAgeHours, 12);
  assert.equal(config.skipWeekend, true);
  assert.equal(config.skipIfDone, true);
  assert.equal(config.opencodeApiKey, "");
  assert.equal(config.opencodeModel, DEFAULT_OPENCODE_MODEL);
  assert.equal(config.opencodeModel, "deepseek-v4.1-flash");
  assert.equal(config.opencodeModelsUrl, DEFAULT_OPENCODE_MODELS_URL);
  assert.equal(config.opencodeInferenceBase, DEFAULT_OPENCODE_INFERENCE_BASE);
  assert.equal(config.opencodeGoModelsUrl, DEFAULT_OPENCODE_GO_MODELS_URL);
  assert.equal(
    config.opencodeGoInferenceBase,
    DEFAULT_OPENCODE_GO_INFERENCE_BASE,
  );
  assert.equal(config.opencodeUserAgent, DEFAULT_OPENCODE_USER_AGENT);
  assert.equal(config.opencodeMaxOutputTokens, DEFAULT_OPENCODE_MAX_OUTPUT_TOKENS);
});

test("createConfig membaca override env, boolean, dan integer", () => {
  const config = createConfig({
    MONEV_API_BASE: "https://api.example.test/v1///",
    MONEV_APP_BASE: "https://app.example.test/",
    MONEV_SSO_BASE: "https://sso.example.test/",
    TZ_NAME: "Asia/Makassar",
    USER_AGENT: "custom-agent",
    MONEV_USERNAME: "  user  ",
    MONEV_PASSWORD: " pass with space ",
    TELEGRAM_BOT_TOKEN: " token ",
    TELEGRAM_CHAT_ID: " 123 ",
    TELEGRAM_ALLOWED_USER_ID: " 456 ",
    TELEGRAM_WEBHOOK_SECRET: " secret_123 ",
    WEBHOOK_URL: " https://bot.example.test/telegram/webhook ",
    DRY_RUN: "true",
    MAX_MESSAGE_AGE_HOURS: "6",
    SKIP_WEEKEND: "false",
    SKIP_IF_DONE: "0",
    OPENCODE_API_KEY: " oc_test ",
    OPENCODE_MODEL: "custom-model",
    OPENCODE_MODELS_URL: "https://models.example.test/v1/models",
    OPENCODE_INFERENCE_BASE: "https://inference.example.test///",
    OPENCODE_GO_MODELS_URL: "https://go-models.example.test/v1/models",
    OPENCODE_GO_INFERENCE_BASE: "https://go-inference.example.test///",
    OPENCODE_USER_AGENT: "custom-bot/2.0",
    OPENCODE_MAX_OUTPUT_TOKENS: "4096",
  });
  assert.equal(config.apiBase, "https://api.example.test/v1");
  assert.equal(config.appBase, "https://app.example.test");
  assert.equal(config.ssoBase, "https://sso.example.test");
  assert.equal(config.timeZone, "Asia/Makassar");
  assert.equal(config.userAgent, "custom-agent");
  assert.equal(config.monevUsername, "user");
  assert.equal(config.monevPassword, " pass with space ");
  assert.equal(config.telegramBotToken, "token");
  assert.equal(config.telegramChatId, "123");
  assert.equal(config.telegramAllowedUserId, "456");
  assert.equal(config.webhookSecret, "secret_123");
  assert.equal(config.webhookUrl, "https://bot.example.test/telegram/webhook");
  assert.equal(config.dryRun, true);
  assert.equal(config.maxMessageAgeHours, 6);
  assert.equal(config.skipWeekend, false);
  assert.equal(config.skipIfDone, false);
  assert.equal(config.opencodeApiKey, "oc_test");
  assert.equal(config.opencodeModel, "custom-model");
  assert.equal(config.opencodeModelsUrl, "https://models.example.test/v1/models");
  assert.equal(config.opencodeInferenceBase, "https://inference.example.test");
  assert.equal(config.opencodeGoModelsUrl, "https://go-models.example.test/v1/models");
  assert.equal(config.opencodeGoInferenceBase, "https://go-inference.example.test");
  assert.equal(config.opencodeUserAgent, "custom-bot/2.0");
  assert.equal(config.opencodeMaxOutputTokens, 4096);
  assert.equal(
    createConfig({ OPENCODE_MAX_OUTPUT_TOKENS: "0" }).opencodeMaxOutputTokens,
    DEFAULT_OPENCODE_MAX_OUTPUT_TOKENS,
  );

  for (const value of ["0", "false", "no", "off", "OFF", "False"]) {
    assert.equal(createConfig({ DRY_RUN: value }).dryRun, false);
  }
  assert.equal(createConfig({ MAX_MESSAGE_AGE_HOURS: "abc" }).maxMessageAgeHours, 12);
  assert.equal(
    createConfig({ MAX_MESSAGE_AGE_HOURS: "" }).maxMessageAgeHours,
    12,
  );
});

test("util waktu WIB, tanggal Indonesia, dan weekend", () => {
  const parts = localParts(new Date("2026-12-16T18:30:05Z"), "Asia/Jakarta");
  assert.equal(parts.date, "2026-12-17");
  assert.equal(parts.hour, 1);
  assert.equal(parts.minute, 30);
  assert.equal(parts.second, 5);
  assert.equal(formatClock(parts), "01:30");
  assert.equal(
    todayDate(new Date("2026-12-16T18:30:00Z"), "Asia/Jakarta"),
    "2026-12-17",
  );
  assert.equal(
    localDateFromTimestamp(Date.UTC(2026, 11, 16, 18, 30) / 1000, "Asia/Jakarta"),
    "2026-12-17",
  );
  assert.equal(parseDate("2026-12-16T08:00:00Z"), "2026-12-16");
  assert.match(parseDate("bukan-tanggal"), /^\d{4}-\d{2}-\d{2}$/);
  assert.equal(tanggalId("2026-12-16"), "Rabu, 16 Desember 2026");
  assert.equal(isWeekend("2026-12-19"), true);
  assert.equal(isWeekend("2026-12-20"), true);
  assert.equal(isWeekend("2026-12-16"), false);

  assert.equal(slotFromClock("Asia/Jakarta", new Date("2026-12-16T09:00:00Z")), "16:00");
  assert.equal(slotFromClock("Asia/Jakarta", new Date("2026-12-16T10:00:00Z")), "17:00");
  assert.equal(slotFromClock("Asia/Jakarta", new Date("2026-12-16T14:30:00Z")), "21:00");
  assert.equal(slotFromClock("Asia/Jakarta", new Date("2026-12-16T18:30:00Z")), "16:00");
});

test("helper env dan validasi secret", () => {
  assert.equal(requireConfigValue(" abc ", "TOKEN"), "abc");
  assert.throws(
    () => requireConfigValue("   ", "TOKEN"),
    (err) => err instanceof MonevError && /Secret\/env TOKEN belum diisi/.test(err.message),
  );
  assert.equal(needEnv("TOKEN", { TOKEN: " x " }), "x");
  assert.throws(() => needEnv("TOKEN", {}), /belum diisi/);

  assert.equal(isValidWebhookSecret("abc_123-XYZ"), true);
  assert.equal(isValidWebhookSecret("a".repeat(256)), true);
  assert.equal(isValidWebhookSecret("a".repeat(257)), false);
  assert.equal(isValidWebhookSecret(""), false);
  assert.equal(isValidWebhookSecret("ada spasi"), false);
  assert.equal(isValidWebhookSecret("tanda!salah"), false);

  assert.equal(constantTimeEqual("rahasia", "rahasia"), true);
  assert.equal(constantTimeEqual("rahasia", "rahasib"), false);
  assert.equal(constantTimeEqual("rahasia", "rahasia-panjang"), false);
  assert.equal(constantTimeEqual("", ""), true);
});
