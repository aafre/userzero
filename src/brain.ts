/**
 * Pluggable model backends (spec §7, §8).
 *
 * Everything the agent needs from a model. Deliberately tiny: two calls.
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
}

export interface BrainInput {
  system: string;
  prompt: string;
  screenshot: Buffer;
  /** JSON Schema the reply must satisfy. */
  schema: Record<string, unknown>;
}

export type BrainKind = "sdk" | "claude" | "codex" | "gemini" | "opencode" | "pi" | "ollama";

/**
 * Check if an executable exists on the system PATH without executing it.
 */
export function isOnPath(cmd: string): boolean {
  const pathEnv = process.env.PATH ?? "";
  const sep = process.platform === "win32" ? ";" : ":";
  const exts =
    process.platform === "win32"
      ? (process.env.PATHEXT ?? ".EXE;.CMD;.BAT;.COM").split(";").map((e) => e.toLowerCase())
      : [""];
  const dirs = pathEnv.split(sep).filter(Boolean);
  for (const dir of dirs) {
    for (const ext of ["", ...exts]) {
      const full = path.join(dir, cmd + ext);
      try {
        if (existsSync(full)) return true;
      } catch {}
    }
  }
  return false;
}

export function createBrain(kind: BrainKind | "auto" = "auto", model: string): Brain {
  const resolvedKind =
    kind === "auto" && process.env.USERZERO_BRAIN && process.env.USERZERO_BRAIN !== "auto"
      ? (process.env.USERZERO_BRAIN as BrainKind)
      : kind;

  if (resolvedKind === "auto") {
    if (process.env.ANTHROPIC_API_KEY && process.env.ANTHROPIC_API_KEY.trim() !== "") {
      return new SdkBrain(model);
    }
    if (isOnPath("claude")) {
      return new CliBrain("claude", model);
    }
    throw new Error(
      "No usable model backend found.\n" +
        "Either set ANTHROPIC_API_KEY in your environment, or ensure Claude CLI is installed (`claude` on PATH).",
    );
  }

  if (resolvedKind === "sdk") {
    return new SdkBrain(model);
  }

  if (resolvedKind === "claude") {
    return new CliBrain("claude", model);
  }

  throw new Error(`Brain backend "${resolvedKind}" is not yet supported. Supported backends: sdk, claude.`);
}
