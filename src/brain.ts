/**
 * Pluggable model backends (spec §7, §8).
 *
 * Two backends, both proven to hold the perception boundary. A third is added
 * only once its containment is demonstrated, not because the type allows it.
 */

import { existsSync } from "node:fs";
import path from "node:path";
import { SdkBrain } from "./brains/sdk.js";
import { CliBrain } from "./brains/cli.js";

export interface Brain {
  /** Choose the next action. `screenshot` is PNG bytes. */
  decide(input: BrainInput): Promise<unknown>; // raw JSON, agent.ts narrows it
  /** Derive observable success criteria from the goal. */
  criteria(goal: string): Promise<string[]>;
  /** Release any long-lived resources. Safe to call more than once. */
  close?(): Promise<void>;
}

export interface BrainInput {
  system: string;
  prompt: string;
  screenshot: Buffer;
  /** JSON Schema the reply must satisfy. */
  schema: Record<string, unknown>;
  /** 1-based step counter for tracing. */
  step?: number;
}

export interface BrainOptions {
  /** Callback for backend lifecycle events to be written into trace.jsonl. */
  onTrace?: (event: Record<string, unknown>) => void;
}


/**
 * Only backends whose perception boundary has been demonstrated appear here.
 * Adding "codex" | "gemini" | ... before proving containment would make a
 * security capability into an aspirational type.
 */
export type BrainKind = "sdk" | "claude";

export const BRAIN_KINDS: readonly BrainKind[] = ["sdk", "claude"];

/** The wording is shared so the two backends cannot drift apart. */
export const CRITERIA_SYSTEM =
  "Given a user's goal in a web application, list the things that would be VISIBLE on screen if the goal had been accomplished. Two or three items. Each must be something a person could see. Never mention databases, APIs, network requests or internal state.";

/**
 * Locate a real executable on PATH, without running it.
 *
 * Returns a native binary only. On Windows npm installs a `claude.cmd` shim,
 * and spawning a `.cmd` requires `shell: true`, which concatenates argv into a
 * command string — the injection vector this backend must not have. The shim
 * wraps a real `claude.exe` inside the package, so we find that instead and
 * spawn it directly with no shell.
 */
export function resolveExecutable(cmd: string): string | undefined {
  const dirs = (process.env.PATH ?? "").split(path.delimiter).filter(Boolean);

  if (process.platform !== "win32") {
    for (const dir of dirs) {
      const full = path.join(dir, cmd);
      if (existsSync(full)) return full;
    }
    return undefined;
  }

  for (const dir of dirs) {
    const exe = path.join(dir, `${cmd}.exe`);
    if (existsSync(exe)) return exe;
  }
  // npm shim: <dir>/cmd.cmd wraps <dir>/node_modules/@anthropic-ai/claude-code/bin/cmd.exe
  for (const dir of dirs) {
    if (!existsSync(path.join(dir, `${cmd}.cmd`))) continue;
    const packaged = path.join(
      dir,
      "node_modules",
      "@anthropic-ai",
      "claude-code",
      "bin",
      `${cmd}.exe`,
    );
    if (existsSync(packaged)) return packaged;
  }
  return undefined;
}

/** Kept for the boundary tests and `auto` resolution: presence, not capability. */
export function isOnPath(cmd: string): boolean {
  return resolveExecutable(cmd) !== undefined;
}

export function createBrain(
  kind: BrainKind | "auto",
  model: string,
  options?: BrainOptions,
): Brain {
  if (kind === "sdk") return new SdkBrain(model);
  if (kind === "claude") return new CliBrain(model, options);

  if (process.env.ANTHROPIC_API_KEY?.trim()) return new SdkBrain(model);
  if (isOnPath("claude")) return new CliBrain(model, options);

  throw new Error(
    "No usable model backend found.\n" +
      "Either set ANTHROPIC_API_KEY, or install Claude Code (`claude` on PATH) and run with --brain claude.",
  );
}

