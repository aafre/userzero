import type { Locator, Page } from "playwright";
import type { Observation, UserAction } from "./types.js";
import type { Perception } from "./perception.js";

const ACTION_TIMEOUT = 5000;

export async function execute(
  action: UserAction,
  perception: Perception,
  page: Page,
): Promise<{ targetLabel?: string; executionError?: string }> {
  try {
    switch (action.action) {
      case "click": {
        const locator = perception.resolve(action.target);
        if (!locator) return { executionError: `Unknown element ${action.target}` };
        const targetLabel = await describeTarget(locator);
        await locator.click({ timeout: ACTION_TIMEOUT });
        await settle(page);
        return targetLabel ? { targetLabel } : {};
      }
      case "type": {
        const locator = perception.resolve(action.target);
        if (!locator) return { executionError: `Unknown element ${action.target}` };
        const targetLabel = await describeTarget(locator);
        await locator.fill(action.text, { timeout: ACTION_TIMEOUT });
        await settle(page);
        return targetLabel ? { targetLabel } : {};
      }
      case "select": {
        const locator = perception.resolve(action.target);
        if (!locator) return { executionError: `Unknown element ${action.target}` };
        const targetLabel = await describeTarget(locator);
        await locator.selectOption({ label: action.option }, { timeout: ACTION_TIMEOUT });
        await settle(page);
        return targetLabel ? { targetLabel } : {};
      }
      case "press_key":
        await page.keyboard.press(action.key);
        await settle(page);
        return {};
      case "scroll":
        await page.mouse.wheel(0, action.direction === "down" ? 600 : -600);
        await settle(page);
        return {};
      case "wait":
        await page.waitForTimeout(1000);
        return {};
      case "navigate_back":
        await page.goBack({ timeout: ACTION_TIMEOUT, waitUntil: "domcontentloaded" });
        await settle(page);
        return {};
      case "finish":
        return {}; // handled by the runner
    }
  } catch (err) {
    return { executionError: err instanceof Error ? err.message : String(err) };
  }
}

async function describeTarget(locator: Locator): Promise<string | undefined> {
  try {
    const label = await locator.evaluate((el) => {
      const ariaLabel = el.getAttribute("aria-label");
      if (ariaLabel && ariaLabel.trim()) return ariaLabel.trim();
      const text = (el.textContent || "").trim().replace(/\s+/g, " ");
      if (text) return text.slice(0, 200);
      const placeholder = el.getAttribute("placeholder");
      if (placeholder && placeholder.trim()) return placeholder.trim();
      return "";
    });
    return label || undefined;
  } catch {
    return undefined;
  }
}

async function settle(page: Page): Promise<void> {
  try {
    await page.waitForLoadState("networkidle", { timeout: 2000 });
  } catch {
    // swallow: page may have ongoing polling/websockets that never go idle
  }
}

/** Deterministic, no LLM: a short user-language description of what changed. */
export async function describeVisibleChange(before: Observation, after: Observation): Promise<string> {
  const beforeNames = new Set(before.visibleElements.map((e) => `${e.role}:${e.name}`));
  const afterNames = new Set(after.visibleElements.map((e) => `${e.role}:${e.name}`));
  const added = [...afterNames].filter((n) => !beforeNames.has(n));
  const removed = [...beforeNames].filter((n) => !afterNames.has(n));

  if (before.visibleText === after.visibleText && added.length === 0 && removed.length === 0) {
    return "No visible change";
  }

  const similarity = jaccard(wordSet(before.visibleText), wordSet(after.visibleText));
  if (similarity < 0.3) {
    return "Navigated to a new page";
  }

  if (added.length >= 3) {
    return `${added.length} new controls appeared`;
  }
  if (added.length > 0) {
    const sample = added.map((n) => n.split(":").slice(1).join(":")).filter(Boolean);
    return sample.length ? `New controls appeared: ${sample.join(", ")}` : `${added.length} new control(s) appeared`;
  }

  if (after.visibleText.length > before.visibleText.length) {
    const diff = findNewText(before.visibleText, after.visibleText);
    if (diff) return `New text appeared: "${diff}"`;
  }

  if (removed.length > 0) {
    return `${removed.length} control(s) disappeared`;
  }

  return "Page content changed";
}

function wordSet(text: string): Set<string> {
  return new Set(text.toLowerCase().split(/\s+/).filter(Boolean));
}

function jaccard(a: Set<string>, b: Set<string>): number {
  if (a.size === 0 && b.size === 0) return 1;
  let intersection = 0;
  for (const w of a) if (b.has(w)) intersection++;
  const union = a.size + b.size - intersection;
  return union === 0 ? 1 : intersection / union;
}

function findNewText(before: string, after: string): string {
  const beforeSentences = new Set(
    before
      .split(/(?<=[.!?])\s+/)
      .map((s) => s.trim())
      .filter(Boolean),
  );
  const newOnes = after
    .split(/(?<=[.!?])\s+/)
    .map((s) => s.trim())
    .filter((s) => s && !beforeSentences.has(s));
  return newOnes.join(" ").slice(0, 150);
}
