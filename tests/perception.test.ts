import { test } from "node:test";
import assert from "node:assert/strict";
import { writeFileSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { chromium } from "playwright";
import { Perception } from "../src/perception.js";

const HTML = `<!doctype html>
<html><body>
  <button data-testid="submit-btn" aria-label="Create project">Create</button>
  <input data-testid="email-input" placeholder="Email address" />
  <button data-testid="hidden-btn" style="display:none">Hidden Button</button>
  <p>Welcome to the app</p>
</body></html>`;

test("perception finds visible elements, never leaks testids, skips display:none", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "userzero-"));
  const file = path.join(dir, "fixture.html");
  writeFileSync(file, HTML, "utf8");

  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    await page.goto(pathToFileURL(file).href);

    const perception = new Perception(page);
    const obs = await perception.observe({ actionsUsed: 0, actionsRemaining: 15, secondsRemaining: 120 });

    // (a) visible elements found with sensible accessible names
    const names = obs.visibleElements.map((e) => e.name);
    assert.ok(
      names.includes("Create project"),
      `expected accessible name from aria-label, got ${JSON.stringify(names)}`,
    );
    assert.ok(
      names.includes("Email address"),
      `expected accessible name from placeholder, got ${JSON.stringify(names)}`,
    );

    // (b) a data-testid value never appears anywhere in the returned Observation
    const serialized = JSON.stringify({ ...obs, screenshot: undefined });
    assert.ok(!serialized.includes("submit-btn"));
    assert.ok(!serialized.includes("email-input"));
    assert.ok(!serialized.includes("hidden-btn"));
    assert.ok(!serialized.includes("data-testid"));

    // (c) a display:none button is not listed
    assert.ok(!names.includes("Hidden Button"));
  } finally {
    await browser.close();
  }
});
