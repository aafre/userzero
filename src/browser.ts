import { existsSync } from "node:fs";
import { chromium, type Page } from "playwright";
import type { Config } from "./types.js";

export interface Session {
  page: Page;
  origin: string; // locked origin from config.url
  close(): Promise<void>;
}

export async function launch(config: Config): Promise<Session> {
  const origin = new URL(config.url).origin;

  const browser = await chromium.launch({ headless: config.browser.headless });
  const storageState =
    config.auth?.storageState && existsSync(config.auth.storageState)
      ? config.auth.storageState
      : undefined;

  const context = await browser.newContext({
    viewport: { width: 1280, height: 800 },
    storageState,
    acceptDownloads: false, // spec §22: block downloads
    // ponytail: no permissions granted here, so Playwright denies every
    // permission prompt (geolocation/notifications/camera/mic) by default.
  });

  // Origin lock (spec §22): abort any request outside the app's origin.
  await context.route("**/*", (route) => {
    const reqOrigin = new URL(route.request().url()).origin;
    if (reqOrigin !== origin) return route.abort();
    return route.continue();
  });

  const page = await context.newPage();
  await page.goto(config.url, { waitUntil: "domcontentloaded" });

  return {
    page,
    origin,
    close: () => browser.close(),
  };
}
