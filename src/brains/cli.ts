/**
 * Constrained Claude Code subprocess backend (spec §7, §8).
 *
 * PERCEPTION BOUNDARY — enforced by allowlist, not by blacklist:
 *
 *   --tools Read           the roster is exactly { Read }, so a tool added in a
 *                          future Claude Code release cannot punch through
 *   --restricted           confines the file tools to the working directory and
 *                          removes the code-running tools outright
 *   cwd = fresh temp dir   containing only screen.png
 *
 * Verified against Claude Code 2.1.251: an attempted Read of an absolute path
 * outside the working directory is refused and reported in `permission_denials`.
 *
 * The subprocess is spawned from a resolved native executable with no shell, and
 * the prompt — the only text derived from the application under test — is written
 * to stdin. No page-derived content ever reaches argv.
 */

import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { Brain, BrainInput } from "../brain.js";
import { CRITERIA_SYSTEM, resolveExecutable } from "../brain.js";
import { AgentUnavailableError } from "../errors.js";

/** Restricted mode only confines the file tools from this version on. Fail closed. */
export const MIN_CLAUDE_VERSION: readonly [number, number, number] = [2, 1, 248];

const DEFAULT_TIMEOUT_MS = 60_000;

const CRITERIA_SCHEMA = {
  type: "object",
  properties: { observable_success: { type: "array", items: { type: "string" } } },
  required: ["observable_success"],
  additionalProperties: false,
};

/**
 * Every argument is fixed by this module or by config — never by the application
 * under test, whose text goes to stdin. `tools` is an allowlist: "" means none.
 */
export function buildClaudeArgs(opts: {
  model: string;
  system: string;
  schema: Record<string, unknown>;
  tools: string;
}): string[] {
  return [
    "--print",
    "--output-format",
    "json",
    "--model",
    opts.model,
    "--restricted",
    "--strict-mcp-config",
    "--no-chrome",
    "--no-session-persistence",
    "--tools",
    opts.tools,
    "--system-prompt",
    opts.system,
    "--json-schema",
    JSON.stringify(stripSchemaDialect(opts.schema)),
  ];
}

/**
 * `z.toJSONSchema` stamps a `$schema` dialect URI that the CLI's validator
 * refuses ("no schema with key or ref .../draft/2020-12/schema"). The schema
 * itself is fine — only the declaration has to go.
 */
export function stripSchemaDialect(schema: Record<string, unknown>): Record<string, unknown> {
  const { $schema: _dialect, ...rest } = schema;
  return rest;
}

export function parseVersion(output: string): [number, number, number] | undefined {
  const m = output.match(/(\d+)\.(\d+)\.(\d+)/);
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : undefined;
}

export function meetsMinimum(
  found: readonly [number, number, number],
  min: readonly [number, number, number] = MIN_CLAUDE_VERSION,
): boolean {
  for (let i = 0; i < 3; i++) {
    if (found[i]! > min[i]!) return true;
    if (found[i]! < min[i]!) return false;
  }
  return true;
}

/** The temp dir is the subprocess's entire visible filesystem. */
export async function prepareTempDir(
  screenshot?: Buffer,
): Promise<{ dir: string; cleanup: () => Promise<void> }> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "userzero-brain-"));
  if (screenshot) await fs.writeFile(path.join(dir, "screen.png"), screenshot);
  return {
    dir,
    cleanup: () => fs.rm(dir, { recursive: true, force: true }).catch(() => undefined),
  };
}

/**
 * `--json-schema` makes Claude Code validate the reply and return it in
 * `structured_output`. There is nothing to un-fence or brace-hunt: if the field
 * is absent the turn failed, and pretending otherwise would invent a decision.
 */
export function parseClaudeOutput(stdout: string): unknown {
  const trimmed = stdout.trim();
  if (!trimmed) throw new AgentUnavailableError("the CLI produced no output");

  let res: Record<string, unknown>;
  try {
    res = JSON.parse(trimmed) as Record<string, unknown>;
  } catch {
    throw new AgentUnavailableError(
      `the CLI produced unparseable output: ${trimmed.slice(0, 200)}`,
    );
  }

  if (res.is_error === true || (typeof res.subtype === "string" && res.subtype !== "success")) {
    throw new AgentUnavailableError(
      `the CLI reported ${String(res.subtype ?? "an error")}: ${String(res.result ?? "").slice(0, 200)}`,
    );
  }

  const structured = res.structured_output;
  if (structured === undefined || structured === null) {
    throw new AgentUnavailableError(
      `the CLI returned no structured output: ${String(res.result ?? "").slice(0, 200)}`,
    );
  }
  return structured;
}

export class CliBrain implements Brain {
  private model: string;
  private exe: string;

  constructor(model: string) {
    this.model = model;
    this.exe = requireClaude();
  }

  async criteria(goal: string): Promise<string[]> {
    // No screenshot to look at, so this turn gets no tools at all.
    const raw = await this.invoke({
      prompt: `Goal: ${goal}`,
      system: CRITERIA_SYSTEM,
      schema: CRITERIA_SCHEMA,
      tools: "",
    });
    const list = (raw as { observable_success?: unknown })?.observable_success;
    return Array.isArray(list) ? list.filter((s): s is string => typeof s === "string") : [];
  }

  async decide(input: BrainInput): Promise<unknown> {
    return this.invoke({
      prompt: `Read screen.png — it is a screenshot of what you are looking at right now.\n\n${input.prompt}`,
      system: input.system,
      schema: input.schema,
      tools: "Read",
      screenshot: input.screenshot,
    });
  }

  private async invoke(opts: {
    prompt: string;
    system: string;
    schema: Record<string, unknown>;
    tools: string;
    screenshot?: Buffer;
  }): Promise<unknown> {
    const { dir, cleanup } = await prepareTempDir(opts.screenshot);
    try {
      const args = buildClaudeArgs({
        model: this.model,
        system: opts.system,
        schema: opts.schema,
        tools: opts.tools,
      });

      return await new Promise<unknown>((resolve, reject) => {
        // shell: false — argv is passed as a vector, never concatenated into a
        // command string. This is what stops page-derived text from escaping.
        const child = spawn(this.exe, args, {
          cwd: dir,
          shell: false,
          stdio: ["pipe", "pipe", "pipe"],
        });

        let stdout = "";
        let stderr = "";
        let settled = false;
        const finish = (fn: () => void) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          fn();
        };

        const timer = setTimeout(() => {
          child.kill("SIGKILL"); // no shell wrapper, so this is the CLI itself
          finish(() =>
            reject(
              new AgentUnavailableError(
                `the CLI backend timed out after ${DEFAULT_TIMEOUT_MS / 1000}s`,
              ),
            ),
          );
        }, DEFAULT_TIMEOUT_MS);

        child.stdout.on("data", (c) => {
          stdout += c;
        });
        child.stderr.on("data", (c) => {
          stderr += c;
        });
        child.on("error", (err) =>
          finish(() =>
            reject(new AgentUnavailableError(`could not start the CLI backend: ${err.message}`)),
          ),
        );
        child.on("close", (code) =>
          finish(() => {
            if (code !== 0) {
              reject(
                new AgentUnavailableError(
                  `the CLI backend exited with code ${code}: ${stderr.trim() || stdout.trim() || "no output"}`,
                ),
              );
              return;
            }
            try {
              resolve(parseClaudeOutput(stdout));
            } catch (err) {
              reject(err);
            }
          }),
        );

        child.stdin.on("error", () => undefined); // child may exit before the write finishes
        child.stdin.end(opts.prompt);
      });
    } finally {
      await cleanup();
    }
  }
}

/** Resolve and version-gate the CLI once, at construction, before a browser is launched. */
function requireClaude(): string {
  const exe = resolveExecutable("claude");
  if (!exe) {
    throw new Error(
      "The claude backend needs Claude Code on PATH. Install it, or use --brain sdk with ANTHROPIC_API_KEY.",
    );
  }

  const probe = spawnSync(exe, ["--version"], { encoding: "utf8", shell: false });
  const found = probe.stdout ? parseVersion(probe.stdout) : undefined;
  const min = MIN_CLAUDE_VERSION.join(".");
  if (!found) {
    throw new Error(
      `Could not determine the Claude Code version (\`${exe} --version\`). ${min} or newer is required.`,
    );
  }
  if (!meetsMinimum(found)) {
    throw new Error(
      `Claude Code ${found.join(".")} is too old: UserZero needs ${min} or newer, whose --restricted mode confines the file tools to the working directory. Upgrade with \`npm i -g @anthropic-ai/claude-code\`.`,
    );
  }
  return exe;
}
