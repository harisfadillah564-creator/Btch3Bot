/**
 * Login SSO Monev melalui Cloudflare Browser Rendering.
 *
 * Worker tidak bisa membuka account.kemnaker.go.id lewat fetch() karena WAF
 * Monev memblokir subrequest Worker (HTTP 403 "Attention Required").
 * Browser Rendering dipakai hanya untuk melewati halaman login SSO dan
 * mengambil code/state OAuth; panggilan API Monev tetap memakai fetch biasa.
 */

import puppeteer from "@cloudflare/puppeteer";

function callbackMatcher(appBase) {
  let appOrigin;
  try {
    appOrigin = new URL(appBase).origin;
  } catch {
    appOrigin = null;
  }
  return (rawUrl) => {
    try {
      const url = new URL(rawUrl);
      if (url.pathname !== "/sso/callback") return false;
      if (appOrigin && url.origin !== appOrigin) return false;
      return Boolean(url.searchParams.get("code") && url.searchParams.get("state"));
    } catch {
      return false;
    }
  };
}

export async function browserSsoLogin(
  binding,
  { authUrl, username, password, appBase },
) {
  if (!binding) {
    throw new Error(
      "Binding Browser Rendering MYBROWSER belum tersedia di Worker.",
    );
  }

  let browser;
  try {
    browser = await puppeteer.launch(binding);
    const page = await browser.newPage();
    const isCallback = callbackMatcher(appBase);
    let callbackUrl = null;

    page.on("request", (request) => {
      const url = request.url();
      if (request.isNavigationRequest() && isCallback(url)) {
        callbackUrl = url;
      }
    });

    await page.goto(authUrl, {
      waitUntil: "domcontentloaded",
      timeout: 30000,
    });
    await page.waitForSelector("#username", { timeout: 15000 });
    await page.type("#username", username);
    await page.type("#password", password);
    await page.click('button[type="submit"]');

    const deadline = Date.now() + 30000;
    let consentClicked = false;
    while (!callbackUrl && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 200));
      if (consentClicked) continue;
      const clicked = await page
        .evaluate(() => {
          const buttons = Array.from(document.querySelectorAll("button"));
          const button = buttons.find((item) =>
            /izinkan akses/i.test(item.textContent || ""),
          );
          if (!button) return false;
          button.click();
          return true;
        })
        .catch(() => false);
      if (clicked) consentClicked = true;
    }

    if (!callbackUrl) {
      const finalUrl = page.url();
      let bodyText = "";
      try {
        bodyText = await page.evaluate(() =>
          document.body
            ? document.body.innerText.replace(/\s+/g, " ").trim().slice(0, 180)
            : "",
        );
      } catch {
        bodyText = "";
      }
      throw new Error(
        `Login SSO via browser tidak selesai (URL akhir: ${finalUrl}` +
          `${bodyText ? `; ${bodyText}` : ""}).`,
      );
    }

    const callback = new URL(callbackUrl);
    const code = callback.searchParams.get("code");
    const state = callback.searchParams.get("state");
    if (!code || !state) {
      throw new Error("Callback SSO via browser tidak berisi code/state.");
    }
    return { code, state };
  } finally {
    if (browser) {
      try {
        await browser.close();
      } catch {
        // Abaikan error penutupan browser.
      }
    }
  }
}
