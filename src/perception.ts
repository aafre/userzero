import type { Locator, Page } from "playwright";
import type { Observation, UserAction, VisibleElement } from "./types.js";

const ATTR = "data-userzero-id";

const INTERACTIVE_SELECTOR =
  "button, a, input, select, textarea, [role=button], [role=link], [role=checkbox], [role=tab], [contenteditable]";

interface RawElement {
  role: string;
  name: string;
  value?: string;
  disabled?: boolean;
  checked?: boolean;
}

interface RawPageState {
  elements: RawElement[];
  visibleText: string;
  scrollY: number;
  pageHeight: number;
}

/**
 * The perception boundary (spec §5.1, §7). Converts the live page into an
 * Observation. Never reads or emits data-testid/id/class/name attributes or
 * CSS selectors into anything that leaves this module — accessible names
 * come only from aria-label, visible text, placeholder, or associated
 * labels (via the `labels`/`closest("label")` DOM APIs, never by string-
 * matching an id).
 */
export class Perception {
  private page: Page;
  private validIds = new Set<string>();

  constructor(page: Page) {
    this.page = page;
  }

  async observe(
    budget: Observation["budget"],
    previousAction?: UserAction,
    previousVisibleResult?: string,
  ): Promise<Observation> {
    const screenshot = await this.page.screenshot({ type: "png" });
    const state = await this.page.evaluate(collectPageState, {
      selector: INTERACTIVE_SELECTOR,
      attr: ATTR,
    });

    this.validIds = new Set();
    const visibleElements: VisibleElement[] = state.elements.map((el, i) => {
      const id = `@e${i + 1}`;
      this.validIds.add(id);
      const ve: VisibleElement = { id, role: el.role, name: el.name };
      if (el.value !== undefined) ve.value = el.value;
      if (el.disabled) ve.disabled = true;
      if (el.checked !== undefined) ve.checked = el.checked;
      return ve;
    });

    const viewportSize = this.page.viewportSize();
    const observation: Observation = {
      screenshot,
      visibleText: state.visibleText,
      visibleElements,
      viewport: {
        width: viewportSize?.width ?? 0,
        height: viewportSize?.height ?? 0,
        scrollY: state.scrollY,
        pageHeight: state.pageHeight,
      },
      budget,
    };
    if (previousAction) observation.previousAction = previousAction;
    if (previousVisibleResult !== undefined) observation.previousVisibleResult = previousVisibleResult;
    return observation;
  }

  /** "@e7" -> Locator. Used only by actions.ts to carry out an agent action. */
  resolve(id: string): Locator | undefined {
    if (!this.validIds.has(id)) return undefined;
    const idx = id.slice(2);
    return this.page.locator(`[${ATTR}="${idx}"]`);
  }
}

// Runs inside the page. Kept as one function (rather than importable
// helpers) since page.evaluate serializes it into the browser and can't
// close over module scope.
function collectPageState(args: { selector: string; attr: string }): RawPageState {
  // esbuild (via tsx) rewrites the named inner functions below into
  // `__name(fn, "...")` calls, and that helper lives in module scope, which is
  // not serialized into the page. Provide it before those definitions run so
  // this body stays self-contained under both tsx and tsc.
  (globalThis as unknown as { __name?: unknown }).__name ??= (fn: unknown) => fn;

  const { selector, attr } = args;

  document.querySelectorAll(`[${attr}]`).forEach((el) => el.removeAttribute(attr));

  const isVisible = (el: Element): boolean => {
    const style = getComputedStyle(el);
    if (style.display === "none" || style.visibility === "hidden" || style.opacity === "0") return false;
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return false;
    const margin = 400; // "intersecting or near the current viewport"
    if (rect.bottom < -margin || rect.top > window.innerHeight + margin) return false;
    let node: Element | null = el;
    while (node) {
      if (node.getAttribute("aria-hidden") === "true") return false;
      if (node instanceof HTMLElement && node.hidden) return false;
      node = node.parentElement;
    }
    return true;
  }

  const labelText = (el: Element): string => {
    const labelable = el as { labels?: NodeListOf<HTMLLabelElement> };
    if (labelable.labels && labelable.labels.length) {
      return Array.from(labelable.labels)
        .map((l) => l.textContent || "")
        .join(" ")
        .trim()
        .replace(/\s+/g, " ");
    }
    const parentLabel = el.closest("label");
    if (parentLabel) return (parentLabel.textContent || "").trim().replace(/\s+/g, " ");
    return "";
  }

  const accessibleName = (el: Element): string => {
    const ariaLabel = el.getAttribute("aria-label");
    if (ariaLabel && ariaLabel.trim()) return ariaLabel.trim();
    const text = (el.textContent || "").trim().replace(/\s+/g, " ");
    if (text) return text.slice(0, 200);
    const placeholder = el.getAttribute("placeholder");
    if (placeholder && placeholder.trim()) return placeholder.trim();
    const label = labelText(el);
    if (label) return label;
    return "";
  }

  const roleOf = (el: Element): string => {
    const explicit = el.getAttribute("role");
    if (explicit) return explicit;
    const tag = el.tagName.toLowerCase();
    if (tag === "a") return "link";
    if (tag === "button") return "button";
    if (tag === "select") return "combobox";
    if (tag === "textarea") return "textbox";
    if (tag === "input") {
      const type = (el.getAttribute("type") || "text").toLowerCase();
      if (type === "checkbox") return "checkbox";
      if (type === "radio") return "radio";
      if (type === "submit" || type === "button" || type === "reset") return "button";
      return "textbox";
    }
    if (el.hasAttribute("contenteditable")) return "textbox";
    return "generic";
  }

  const candidates = Array.from(document.querySelectorAll(selector));
  const elements: RawElement[] = [];
  let idx = 0;
  for (const el of candidates) {
    if (!isVisible(el)) continue;
    idx++;
    el.setAttribute(attr, String(idx));

    const tag = el.tagName.toLowerCase();
    const role = roleOf(el);
    const item: RawElement = { role, name: accessibleName(el) };

    if (tag === "input" || tag === "textarea" || tag === "select") {
      const valued = el as HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement;
      item.value = valued.value ?? "";
    }

    const disabled = (el as HTMLButtonElement).disabled === true || el.getAttribute("aria-disabled") === "true";
    if (disabled) item.disabled = true;

    if (role === "checkbox" || role === "radio") {
      const checked = (el as HTMLInputElement).checked === true || el.getAttribute("aria-checked") === "true";
      item.checked = checked;
    }

    elements.push(item);
  }

  const visibleText = (document.body.innerText || "").replace(/\s+/g, " ").trim().slice(0, 4000);

  return {
    elements,
    visibleText,
    scrollY: window.scrollY,
    pageHeight: document.documentElement.scrollHeight,
  };
}
