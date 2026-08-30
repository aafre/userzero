/**
 * Passive browser evidence (spec §11).
 *
 * Privileged side of the perception boundary (§5.1, §13): the Recorder has
 * full access to Playwright's page events, but it must never import or call
 * into `src/agent.ts`, and nothing it captures is fed back into the agent's
 * `Observation`. It only ever produces `BrowserEvidence`, which reaches the
 * User Agent's decisions never — only the report and trace.
 *
 * Security (§22): request/response bodies are never recorded. Only method,
 * path, status and timing are kept for HTTP failures, so there is nothing to
 * redact in practice — but header names are checked defensively in case a
 * future capture ever carries them.
 */

import type { Page } from "playwright";
import type { BrowserEvidence } from "./types.js";

const SENSITIVE_HEADER = /^(authorization|cookie|set-cookie|x-api-key)$|token|secret|password/i;

/** Strip sensitive headers from a header map. Kept for any future capture
 *  path that might carry headers; nothing currently stored uses this. */
export function redactHeaders(headers: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [name, value] of Object.entries(headers)) {
    out[name] = SENSITIVE_HEADER.test(name) ? "[redacted]" : value;
  }
  return out;
}

/** Path only, no query string (query values can carry secrets/tokens). */
function pathOf(url: string): string {
  try {
    return new URL(url).pathname;
  } catch {
    return url;
  }
}

export class Recorder {
  private readonly page: Page;
  private readonly events: BrowserEvidence[] = [];
  private readonly onResponse = (response: import("playwright").Response) => {
    if (response.status() < 400) return;
    const path = pathOf(response.url());
    this.events.push({
      timestamp: Date.now(),
      type: "http_failure",
      summary: `${response.request().method()} ${path} → ${response.status()}`,
      detail: { method: response.request().method(), path, status: response.status() },
    });
  };
  private readonly onConsole = (msg: import("playwright").ConsoleMessage) => {
    if (msg.type() !== "error") return;
    const loc = msg.location();
    const file = loc?.url ? loc.url.split("/").pop() : undefined;
    const location = file ? `${file}:${loc.lineNumber}` : undefined;
    this.events.push({
      timestamp: Date.now(),
      type: "console_error",
      summary: location ? `${msg.text()} (${location})` : msg.text(),
      detail: { location },
    });
  };
  private readonly onPageError = (error: Error) => {
    this.events.push({
      timestamp: Date.now(),
      type: "page_error",
      summary: (error.message ?? String(error)).split("\n")[0] ?? "",
      detail: {},
    });
  };
  private readonly onFrameNavigated = (frame: import("playwright").Frame) => {
    if (frame !== this.page.mainFrame()) return;
    const path = pathOf(frame.url());
    this.events.push({
      timestamp: Date.now(),
      type: "navigation",
      summary: path,
      detail: { path },
    });
  };

  constructor(page: Page) {
    this.page = page;
  }

  start(): void {
    this.page.on("response", this.onResponse);
    this.page.on("console", this.onConsole);
    this.page.on("pageerror", this.onPageError);
    this.page.on("framenavigated", this.onFrameNavigated);
  }

  stop(): void {
    this.page.off("response", this.onResponse);
    this.page.off("console", this.onConsole);
    this.page.off("pageerror", this.onPageError);
    this.page.off("framenavigated", this.onFrameNavigated);
  }

  get evidence(): BrowserEvidence[] {
    return this.events;
  }

  /** Evidence captured within `windowMs` after the given timestamp. */
  since(timestamp: number, windowMs: number): BrowserEvidence[] {
    return this.events.filter((e) => e.timestamp >= timestamp && e.timestamp < timestamp + windowMs);
  }
}
