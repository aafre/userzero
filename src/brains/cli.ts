/**
 * Constrained subprocess CLI backend for UserZero (spec §7, §8).
 *
 * PERCEPTION BOUNDARY ENFORCEMENT:
 * The subprocess runs inside a completely isolated temporary directory containing
 * ONLY screen.png. All dangerous filesystem/coding tools are stripped via
 * --disallowedTools, and --restricted + --strict-mcp-config are enabled.
 * This file must never read process.cwd() or pass host paths to the child.
 */

import { spawn } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { Brain, BrainInput } from "../brain.js";
import { AgentUnavailableError } from "../agent.js";

const CLAUDE_DISALLOWED_TOOLS = [
  "Bash",
  "PowerShell",
  "Grep",
  "Glob",
  "Edit",
  "Write",
  "NotebookEdit",
  "Task",
  "WebFetch",
  "WebSearch",
  "Skill",
  "ToolSearch",
  "SendMessage",
  "ListAgents",
  "Monitor",
  "CronCreate",
  "CronDelete",
  "CronList",
].join(",");

const DEFAULT_TIMEOUT_MS = 60_000;

export function buildClaudeArgs(prompt: string, model: string, system: string): string[] {
  return [
    prompt,
    "--print",
    "--output-format",
    "json",
    "--model",
    model,
    "--restricted",
    "--strict-mcp-config",
    "--disallowedTools",
    CLAUDE_DISALLOWED_TOOLS,
    "--append-system-prompt",
    system,
  ];
}

export async function prepareTempDir(
  screenshot?: Buffer,
): Promise<{ dir: string; cleanup: () => Promise<void> }> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "userzero-brain-"));
  if (screenshot) {
    await fs.writeFile(path.join(dir, "screen.png"), screenshot);
  }
  const cleanup = async () => {
    await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
  };
  return { dir, cleanup };
}

function escapeCmdArg(arg: string): string {
  const singleLine = arg.replace(/[\r\n]+/g, " ");
  if (/^[a-zA-Z0-9_\-\/,.:]+$/.test(singleLine)) return singleLine;
  return `"${singleLine.replace(/"/g, '\\"')}"`;
}

export function extractJson(text: string): unknown {
  const trimmed = text.trim();
  try {
    return JSON.parse(trimmed);
  } catch {}

  // Strip markdown code fences if present
  const fenceMatch = trimmed.match(/```(?:json)?\s*([\s\S]*?)\s*```/);
  const clean = fenceMatch ? fenceMatch[1]!.trim() : trimmed;

  try {
    return JSON.parse(clean);
  } catch {}

  // Find outermost object { ... }
  const firstBrace = clean.indexOf("{");
  const lastBrace = clean.lastIndexOf("}");
  if (firstBrace !== -1 && lastBrace !== -1 && lastBrace > firstBrace) {
    try {
      return JSON.parse(clean.slice(firstBrace, lastBrace + 1));
    } catch {}
  }

  // Find outermost array [ ... ]
  const firstBracket = clean.indexOf("[");
  const lastBracket = clean.lastIndexOf("]");
  if (firstBracket !== -1 && lastBracket !== -1 && lastBracket > firstBracket) {
    try {
      return JSON.parse(clean.slice(firstBracket, lastBracket + 1));
    } catch {}
  }

  throw new AgentUnavailableError(`could not extract valid JSON from model response: ${text.slice(0, 200)}`);
}

export function parseClaudeOutput(stdout: string): unknown {
  const trimmed = stdout.trim();
  if (!trimmed) {
    throw new AgentUnavailableError("CLI produced empty output");
  }

  // 1. Try parsing full output as JSON
  let topLevel: unknown;
  try {
    topLevel = JSON.parse(trimmed);
  } catch {
    // 2. If not top-level JSON, try line-by-line event parsing
    const lines = trimmed.split("\n").map((l) => l.trim()).filter(Boolean);
    for (const line of lines) {
      try {
        const item = JSON.parse(line);
        if (item && typeof item === "object" && (item as Record<string, unknown>).type === "result") {
          topLevel = item;
          break;
        }
      } catch {}
    }
  }

  if (Array.isArray(topLevel)) {
    const resultEvent = topLevel.find(
      (ev) => ev && typeof ev === "object" && (ev as Record<string, unknown>).type === "result",
    );
    if (resultEvent && typeof resultEvent.result === "string") {
      return extractJson(resultEvent.result);
    }
    if (resultEvent && resultEvent.result && typeof resultEvent.result === "object") {
      return resultEvent.result;
    }
  } else if (topLevel && typeof topLevel === "object") {
    const obj = topLevel as Record<string, unknown>;
    if (obj.type === "result") {
      if (typeof obj.result === "string") {
        return extractJson(obj.result);
      }
      if (obj.result && typeof obj.result === "object") {
        return obj.result;
      }
    }
    if (typeof obj.result === "string") {
      return extractJson(obj.result);
    }
    return obj;
  }

  // Fallback: extract json from raw text
  return extractJson(trimmed);
}

export class CliBrain implements Brain {
  private kind: "claude";
  private model: string;

  constructor(kind: "claude", model: string) {
    this.kind = kind;
    this.model = model;
  }

  async criteria(goal: string): Promise<string[]> {
    const prompt =
      `Given a user's goal in a web application, list 2-3 things that would be VISIBLE on screen if the goal had been accomplished. ` +
      `Each must be something a person could see. Never mention databases, APIs, network requests or internal state.\n\n` +
      `Goal: ${goal}\n\n` +
      `Reply with ONLY compact JSON: {"observable_success":["visible thing 1","visible thing 2"]}`;

    const system =
      "You are an automated user testing a web application. Always reply with concise, valid JSON.";

    const raw = await this.invokeCli(prompt, system);
    if (raw && typeof raw === "object") {
      const obj = raw as Record<string, unknown>;
      if (Array.isArray(obj.observable_success)) {
        return obj.observable_success.filter((s): s is string => typeof s === "string");
      }
    }
    if (Array.isArray(raw)) {
      return raw.filter((s): s is string => typeof s === "string");
    }
    return [];
  }

  async decide(input: BrainInput): Promise<unknown> {
    const prompt =
      `Read screen.png. ${input.prompt}\n\n` +
      `Reply with ONLY valid JSON matching this schema:\n${JSON.stringify(input.schema)}`;

    return this.invokeCli(prompt, input.system, input.screenshot);
  }

  private async invokeCli(
    prompt: string,
    system: string,
    screenshot?: Buffer,
  ): Promise<unknown> {
    const { dir, cleanup } = await prepareTempDir(screenshot);
    try {
      const rawArgs = buildClaudeArgs(prompt, this.model, system);
      const args = process.platform === "win32" ? rawArgs.map(escapeCmdArg) : rawArgs;

      return await new Promise<unknown>((resolve, reject) => {
        const child = spawn("claude", args, {
          cwd: dir,
          shell: process.platform === "win32",
          stdio: ["ignore", "pipe", "pipe"],
        });

        let stdout = "";
        let stderr = "";
        let timer: NodeJS.Timeout | undefined;

        const killChild = () => {
          try {
            child.kill("SIGKILL");
          } catch {}
        };

        timer = setTimeout(() => {
          killChild();
          reject(new AgentUnavailableError(`CLI model backend timed out after ${DEFAULT_TIMEOUT_MS / 1000}s`));
        }, DEFAULT_TIMEOUT_MS);

        child.stdout.on("data", (chunk) => {
          stdout += chunk.toString();
        });

        child.stderr.on("data", (chunk) => {
          stderr += chunk.toString();
        });

        child.on("error", (err) => {
          clearTimeout(timer);
          reject(new AgentUnavailableError(`failed to spawn CLI backend: ${err.message}`));
        });

        child.on("close", (code) => {
          clearTimeout(timer);
          if (code !== 0) {
            reject(
              new AgentUnavailableError(
                `CLI model backend exited with code ${code}: ${stderr.trim() || stdout.trim() || "unknown error"}`,
              ),
            );
            return;
          }

          try {
            const parsed = parseClaudeOutput(stdout);
            resolve(parsed);
          } catch (err) {
            reject(
              err instanceof AgentUnavailableError
                ? err
                : new AgentUnavailableError(`failed to parse CLI output: ${(err as Error).message}`),
            );
          }
        });
      });
    } finally {
      await cleanup();
    }
  }
}
