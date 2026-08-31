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
 *
 * RUNTIME ATTESTATION — on multi-turn stream-json mode, Claude Code emits a
 * system/init event before any model turn with its active tools, working directory,
 * and MCP servers. UserZero verifies this attestation before sending any turn.
 */

import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { Brain, BrainInput, BrainOptions } from "../brain.js";
import { CRITERIA_SYSTEM, resolveExecutable } from "../brain.js";
import { AgentUnavailableError, ContainmentError } from "../errors.js";

/** Restricted mode only confines the file tools from this version on. Fail closed. */
export const MIN_CLAUDE_VERSION: readonly [number, number, number] = [2, 1, 248];

const DEFAULT_TIMEOUT_MS = 60_000;

const CRITERIA_SCHEMA = {
  type: "object",
  properties: { observable_success: { type: "array", items: { type: "string" } } },
  required: ["observable_success"],
  additionalProperties: false,
};

/** Internal error for process-level failures that may be recovered by restarting. */
class RecoverableProcessError extends Error {}

/**
 * Every argument is fixed by this module or by config — never by the application
 * under test, whose text goes to stdin. `tools` is an allowlist: "" means none.
 */
export function buildClaudeArgs(opts: {
  model: string;
  system: string;
  schema: Record<string, unknown>;
  tools: string;
  stream?: boolean;
}): string[] {
  const isStream = opts.stream !== false;
  const args = ["--print"];

  if (isStream) {
    args.push(
      "--input-format",
      "stream-json",
      "--output-format",
      "stream-json",
      "--verbose",
    );
  } else {
    args.push("--output-format", "json");
  }

  args.push(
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
  );

  return args;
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
 * Validates the runtime attestation event emitted by Claude Code on startup.
 * Throws ContainmentError if any boundary guarantee is not confirmed by the process.
 */
export function verifyAttestation(
  event: Record<string, unknown>,
  expectedDir: string,
  expectedTools: readonly string[] = ["Read", "StructuredOutput"],
): void {
  if (event.type !== "system" || event.subtype !== "init") {
    throw new ContainmentError(
      `perception boundary breach: expected system/init event, received ${String(event.type)}/${String(event.subtype)}`,
    );
  }

  // 1. Tool roster check
  if (!Array.isArray(event.tools)) {
    throw new ContainmentError("perception boundary breach: CLI tools roster was not an array");
  }
  const reportedTools = [...event.tools].map(String).sort();
  const allowedTools = [...expectedTools].map(String).sort();
  if (
    reportedTools.length !== allowedTools.length ||
    !reportedTools.every((t, i) => t === allowedTools[i])
  ) {
    throw new ContainmentError(
      `perception boundary breach: CLI tools roster was ${JSON.stringify(event.tools)}, expected ${JSON.stringify(expectedTools)}`,
    );
  }

  // 2. MCP servers check
  if (!Array.isArray(event.mcp_servers) || event.mcp_servers.length !== 0) {
    throw new ContainmentError(
      `perception boundary breach: CLI reported non-empty mcp_servers: ${JSON.stringify(event.mcp_servers)}`,
    );
  }

  // 3. Working directory check
  const reportedCwd = path.resolve(String(event.cwd ?? ""));
  const targetDir = path.resolve(expectedDir);
  const cwdMatches =
    process.platform === "win32"
      ? reportedCwd.toLowerCase() === targetDir.toLowerCase()
      : reportedCwd === targetDir;
  if (!cwdMatches) {
    throw new ContainmentError(
      `perception boundary breach: CLI working directory was "${event.cwd}", expected "${expectedDir}"`,
    );
  }
}

/**
 * Line-buffered NDJSON parser. Handles JSON events split across multiple data chunks.
 */
export class NdjsonStreamBuffer {
  private buffer = "";

  feed(chunk: string | Buffer): Array<Record<string, unknown>> {
    this.buffer += chunk.toString();
    const lines = this.buffer.split("\n");
    this.buffer = lines.pop() ?? "";

    const events: Array<Record<string, unknown>> = [];
    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      try {
        events.push(JSON.parse(trimmed) as Record<string, unknown>);
      } catch (err) {
        throw new AgentUnavailableError(
          `the CLI produced unparseable stream line: ${trimmed.slice(0, 200)}`,
        );
      }
    }
    return events;
  }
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

export interface CliBrainOptions extends BrainOptions {
  /** Optional custom spawn function for unit testing. */
  spawnFn?: typeof spawn;
  /** Optional executable path override. */
  exe?: string;
  /** Per-turn timeout. Overridden only by tests, which cannot wait 60s. */
  timeoutMs?: number;
}

export class CliBrain implements Brain {
  private model: string;
  private exe: string;
  private spawnFn: typeof spawn;
  private onTrace?: (event: Record<string, unknown>) => void;
  private timeoutMs: number;

  // Session state
  private tempDir: string | undefined;
  private child: ChildProcess | undefined;
  private buffer: NdjsonStreamBuffer = new NdjsonStreamBuffer();
  private restartBudget = 1;
  private closed = false;
  private attested = false;

  // Turn tracking
  private activeTurn:
    | {
        resolve: (val: unknown) => void;
        reject: (err: unknown) => void;
        timer: NodeJS.Timeout;
      }
    | undefined;

  constructor(model: string, opts?: CliBrainOptions) {
    this.model = model;
    this.spawnFn = opts?.spawnFn ?? spawn;
    this.onTrace = opts?.onTrace;
    this.timeoutMs = opts?.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.exe = opts?.exe ?? requireClaude();
  }

  async criteria(goal: string): Promise<string[]> {
    // No screenshot to look at, so this turn gets no tools at all.
    const raw = await this.invokeOneShot({
      prompt: `Goal: ${goal}`,
      system: CRITERIA_SYSTEM,
      schema: CRITERIA_SCHEMA,
      tools: "",
    });
    const list = (raw as { observable_success?: unknown })?.observable_success;
    return Array.isArray(list) ? list.filter((s): s is string => typeof s === "string") : [];
  }

  async decide(input: BrainInput): Promise<unknown> {
    if (this.closed) {
      throw new AgentUnavailableError("the Brain has been closed");
    }

    if (!this.tempDir) {
      this.tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "userzero-brain-"));
    }

    // Overwrite screen.png in the persistent temp directory
    await fs.writeFile(path.join(this.tempDir, "screen.png"), input.screenshot);

    if (!this.child) {
      this.startSession(input);
    }

    const promptText = `Read screen.png — it is a screenshot of what you are looking at right now.\n\n${input.prompt}`;

    try {
      return await this.executeTurn(promptText);
    } catch (err) {
      if (err instanceof RecoverableProcessError) {
        if (this.restartBudget > 0) {
          this.restartBudget--;
          const step = input.step ?? 1;
          this.onTrace?.({
            type: "brain_session_restarted",
            step,
            continuity: "textual_history_restored_visual_memory_lost",
            timestamp: Date.now(),
          });
          process.stderr.write(
            `[userzero] Claude session restarted at step ${step} (visual memory lost, textual history preserved)\n`,
          );

          this.killChild();
          this.startSession(input);
          return await this.executeTurn(promptText);
        }
        throw new AgentUnavailableError(err.message);
      }
      throw err;
    }
  }

  private startSession(input: BrainInput): void {
    if (!this.tempDir) {
      throw new AgentUnavailableError("temp directory not initialized");
    }

    const args = buildClaudeArgs({
      model: this.model,
      system: input.system,
      schema: input.schema,
      tools: "Read",
      stream: true,
    });

    this.buffer = new NdjsonStreamBuffer();
    this.attested = false;

    const child = this.spawnFn(this.exe, args, {
      cwd: this.tempDir,
      shell: false,
      stdio: ["pipe", "pipe", "pipe"],
    });
    this.child = child;

    let stderrText = "";

    /**
     * A replaced session is still alive for a few milliseconds: SIGKILL does not
     * deliver "close" in the same tick. Without this guard the dead process's
     * handlers mutate the live one's state — clearing `this.child` so the next
     * step spawns a third process past the restart budget, and rejecting or
     * resolving a turn that belongs to its successor.
     */
    const owns = () => this.child === child;

    child.stdout?.on("data", (chunk: Buffer | string) => {
      if (!owns()) return;
      let events: Array<Record<string, unknown>>;
      try {
        events = this.buffer.feed(chunk);
      } catch (err) {
        if (this.activeTurn) {
          const turn = this.activeTurn;
          this.activeTurn = undefined;
          clearTimeout(turn.timer);
          turn.reject(err);
        }
        return;
      }

      for (const event of events) {
        if (!this.attested) {
          if (event.type === "system" && event.subtype === "init") {
            try {
              verifyAttestation(event, this.tempDir!, ["Read", "StructuredOutput"]);
              this.attested = true;
              this.onTrace?.({
                type: "brain_session_started",
                backend: "claude",
                version: String(event.claude_code_version ?? "unknown"),
                tools: event.tools,
                mcpServers: event.mcp_servers,
                perceptionBoundary: "verified",
                timestamp: Date.now(),
              });
            } catch (err) {
              this.killChild();
              if (this.activeTurn) {
                const turn = this.activeTurn;
                this.activeTurn = undefined;
                clearTimeout(turn.timer);
                turn.reject(err);
              }
              return;
            }
          } else if (event.type === "result") {
            this.killChild();
            if (this.activeTurn) {
              const turn = this.activeTurn;
              this.activeTurn = undefined;
              clearTimeout(turn.timer);
              turn.reject(
                new ContainmentError(
                  "perception boundary breach: CLI produced result before init attestation event",
                ),
              );
            }
            return;
          }
        }

        if (this.attested && event.type === "result") {
          if (this.activeTurn) {
            const turn = this.activeTurn;
            this.activeTurn = undefined;
            clearTimeout(turn.timer);

            if (
              event.is_error === true ||
              (typeof event.subtype === "string" && event.subtype !== "success")
            ) {
              turn.reject(
                new AgentUnavailableError(
                  `the CLI reported ${String(event.subtype ?? "an error")}: ${String(event.result ?? "").slice(0, 200)}`,
                ),
              );
            } else if (event.structured_output === undefined || event.structured_output === null) {
              turn.reject(
                new AgentUnavailableError(
                  `the CLI returned no structured output: ${String(event.result ?? "").slice(0, 200)}`,
                ),
              );
            } else {
              turn.resolve(event.structured_output);
            }
          }
        }
      }
    });

    child.stderr?.on("data", (chunk: Buffer | string) => {
      stderrText += chunk.toString();
    });

    child.on("error", (err) => {
      if (!owns()) return;
      if (this.activeTurn) {
        const turn = this.activeTurn;
        this.activeTurn = undefined;
        clearTimeout(turn.timer);
        if (!this.attested) {
          turn.reject(new AgentUnavailableError(`could not start the CLI backend: ${err.message}`));
        } else {
          turn.reject(new RecoverableProcessError(`CLI process error: ${err.message}`));
        }
      }
    });

    child.on("close", (code) => {
      if (!owns()) return;
      this.child = undefined;
      if (this.activeTurn) {
        const turn = this.activeTurn;
        this.activeTurn = undefined;
        clearTimeout(turn.timer);
        if (!this.attested) {
          turn.reject(
            new ContainmentError(
              `the CLI backend exited with code ${code} before runtime attestation: ${stderrText.trim() || "no output"}`,
            ),
          );
        } else {
          turn.reject(
            new RecoverableProcessError(
              `the CLI backend exited with code ${code}: ${stderrText.trim() || "no output"}`,
            ),
          );
        }
      }
    });
  }

  private executeTurn(promptText: string): Promise<unknown> {
    const child = this.child;
    if (!child || !child.stdin) {
      return Promise.reject(new RecoverableProcessError("CLI process is not running"));
    }
    const stdin = child.stdin;

    return new Promise<unknown>((resolve, reject) => {
      const timer = setTimeout(() => {
        if (this.activeTurn) {
          const turn = this.activeTurn;
          this.activeTurn = undefined;
          this.killChild();
          turn.reject(
            new RecoverableProcessError(
              `the CLI backend timed out after ${this.timeoutMs / 1000}s`,
            ),
          );
        }
      }, this.timeoutMs);

      this.activeTurn = {
        resolve: (val) => {
          clearTimeout(timer);
          resolve(val);
        },
        reject: (err) => {
          clearTimeout(timer);
          reject(err);
        },
        timer,
      };

      const turnJson =
        JSON.stringify({
          type: "user",
          message: {
            role: "user",
            content: [{ type: "text", text: promptText }],
          },
        }) + "\n";

      stdin.write(turnJson, (err) => {
        if (err && this.activeTurn) {
          const turn = this.activeTurn;
          this.activeTurn = undefined;
          clearTimeout(timer);
          turn.reject(new RecoverableProcessError(`stdin write failed: ${err.message}`));
        }
      });
    });
  }

  private killChild(): void {
    if (this.child) {
      const c = this.child;
      this.child = undefined;
      try {
        c.kill("SIGKILL");
      } catch {
        // ignore
      }
    }
  }

  async close(): Promise<void> {
    this.closed = true;
    if (this.activeTurn) {
      const turn = this.activeTurn;
      this.activeTurn = undefined;
      clearTimeout(turn.timer);
      turn.reject(new AgentUnavailableError("Brain session closed"));
    }

    this.killChild();

    if (this.tempDir) {
      const dir = this.tempDir;
      this.tempDir = undefined;
      await fs.rm(dir, { recursive: true, force: true }).catch(() => undefined);
    }
  }

  private async invokeOneShot(opts: {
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
        stream: false,
      });

      return await new Promise<unknown>((resolve, reject) => {
        const child = this.spawnFn(this.exe, args, {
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
          try {
            child.kill("SIGKILL");
          } catch {}
          finish(() =>
            reject(
              new AgentUnavailableError(
                `the CLI backend timed out after ${DEFAULT_TIMEOUT_MS / 1000}s`,
              ),
            ),
          );
        }, DEFAULT_TIMEOUT_MS);

        child.stdout?.on("data", (c: Buffer | string) => {
          stdout += c.toString();
        });
        child.stderr?.on("data", (c: Buffer | string) => {
          stderr += c.toString();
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

        child.stdin?.on("error", () => undefined);
        child.stdin?.end(opts.prompt);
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
