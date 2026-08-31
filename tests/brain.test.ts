import { test } from "node:test";
import assert from "node:assert/strict";
import { createBrain, isOnPath, resolveExecutable, BRAIN_KINDS } from "../src/brain.js";
import { SdkBrain } from "../src/brains/sdk.js";
import {
  CliBrain,
  buildClaudeArgs,
  parseClaudeOutput,
  parseVersion,
  stripSchemaDialect,
} from "../src/brains/cli.js";
import { z } from "zod";
import { AgentUnavailableError } from "../src/errors.js";

const claudeInstalled = isOnPath("claude");

/** Run `fn` with the given env vars applied, restoring whatever was there before. */
function withEnv(vars: Record<string, string | undefined>, fn: () => void): void {
  const saved = new Map(Object.keys(vars).map((k) => [k, process.env[k]]));
  try {
    for (const [k, v] of Object.entries(vars)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    fn();
  } finally {
    for (const [k, v] of saved) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
}

test("only backends with a proven perception boundary are offered", () => {
  assert.deepEqual([...BRAIN_KINDS], ["sdk", "claude"]);
});

test("resolveExecutable finds a real binary and returns a path, not a shim name", () => {
  const node = resolveExecutable("node");
  assert.ok(node, "node must be resolvable on PATH");
  assert.ok(node!.length > "node".length, "must return a full path");
  if (process.platform === "win32") {
    assert.ok(node!.toLowerCase().endsWith(".exe"), "Windows must resolve to a native .exe, never a .cmd shim");
  }
  assert.equal(resolveExecutable("definitely_nonexistent_binary_xyz123"), undefined);
});

test("createBrain picks the SDK when an API key is present", () => {
  withEnv({ ANTHROPIC_API_KEY: "sk-ant-test-key" }, () => {
    assert.ok(createBrain("auto", "claude-opus-5") instanceof SdkBrain);
    assert.ok(createBrain("sdk", "claude-opus-5") instanceof SdkBrain);
  });
});

test("createBrain falls back to the CLI with no API key", { skip: !claudeInstalled }, () => {
  withEnv({ ANTHROPIC_API_KEY: undefined }, () => {
    assert.ok(createBrain("auto", "sonnet") instanceof CliBrain);
    assert.ok(createBrain("claude", "sonnet") instanceof CliBrain);
  });
});

test("createBrain reads no ambient configuration of its own", () => {
  // The brain kind is passed in, never smuggled through the environment.
  withEnv({ ANTHROPIC_API_KEY: "sk-ant-test-key", USERZERO_BRAIN: "claude" }, () => {
    assert.ok(
      createBrain("auto", "claude-opus-5") instanceof SdkBrain,
      "USERZERO_BRAIN must have no effect — the kind comes from config",
    );
  });
});

test("parseVersion reads the CLI version banner", () => {
  assert.deepEqual(parseVersion("2.1.251 (Claude Code)"), [2, 1, 251]);
  assert.deepEqual(parseVersion("  2.1.248\n"), [2, 1, 248]);
  assert.equal(parseVersion("no version here"), undefined);
});

test("parseClaudeOutput returns the schema-validated structured output", () => {
  const out = JSON.stringify({
    type: "result",
    subtype: "success",
    is_error: false,
    result: '{"action":"click"}',
    structured_output: { action: "click", target: "@e2", reason: "press submit" },
  });
  assert.deepEqual(parseClaudeOutput(out), {
    action: "click",
    target: "@e2",
    reason: "press submit",
  });
});

test("parseClaudeOutput never invents a decision", () => {
  // Absent structured output means the turn failed. Scraping prose for a JSON
  // object would manufacture an action the model did not commit to.
  const noStructured = JSON.stringify({
    type: "result",
    subtype: "success",
    is_error: false,
    result: 'Sure! Here you go:\n```json\n{"action":"click","target":"@e1"}\n```',
  });
  assert.throws(() => parseClaudeOutput(noStructured), AgentUnavailableError);

  const errored = JSON.stringify({
    type: "result",
    subtype: "error_max_turns",
    is_error: true,
    result: "ran out of turns",
  });
  assert.throws(() => parseClaudeOutput(errored), /error_max_turns/);

  assert.throws(() => parseClaudeOutput("   \n  "), /no output/);
  assert.throws(() => parseClaudeOutput("not json at all"), /unparseable/);
});

test("a zod-generated schema is accepted by the CLI validator", () => {
  // Regression: the CLI refuses "$schema" with
  // `no schema with key or ref "https://json-schema.org/draft/2020-12/schema"`,
  // which failed every decide() while criteria() (a hand-written schema) passed.
  const zodSchema = z.toJSONSchema(
    z.object({ reason: z.string(), action: z.string() }),
  ) as Record<string, unknown>;
  assert.ok("$schema" in zodSchema, "zod still stamps a dialect URI — this test is the guard for it");

  const stripped = stripSchemaDialect(zodSchema);
  assert.ok(!("$schema" in stripped));
  assert.deepEqual(stripped.required, ["reason", "action"], "the schema itself must survive intact");

  const argv = buildClaudeArgs({ model: "sonnet", system: "s", schema: zodSchema, tools: "Read" });
  const sent = JSON.parse(argv[argv.indexOf("--json-schema") + 1]!);
  assert.ok(!("$schema" in sent), "the dialect URI must never reach the CLI");
});

// ---------------------------------------------------------------------------
// Deterministic Session Mechanism Tests (§6)
// ---------------------------------------------------------------------------

import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import fs from "node:fs";
import type { ChildProcess } from "node:child_process";
import { NdjsonStreamBuffer } from "../src/brains/cli.js";
import { ContainmentError } from "../src/errors.js";

function createFakeChild(opts?: {
  getCwd?: () => string;
  initEvent?: Record<string, unknown>;
  onTurn?: (
    turn: Record<string, unknown>,
    stdout: PassThrough,
    child: ChildProcess,
  ) => void;
}): ChildProcess {
  const child = new EventEmitter() as unknown as ChildProcess;
  const stdin = new PassThrough();
  const stdout = new PassThrough();
  const stderr = new PassThrough();

  child.stdin = stdin;
  child.stdout = stdout;
  child.stderr = stderr;
  // A real SIGKILL does not deliver "close" in the same tick. Emitting it
  // synchronously hides races between a replaced session and its successor.
  (child as any).kill = (signal?: string) => {
    setTimeout(() => child.emit("close", 0, signal), 5);
    return true;
  };

  const cwd = opts?.getCwd?.() ?? "";
  const init = opts?.initEvent ?? {
    type: "system",
    subtype: "init",
    cwd,
    tools: ["Read", "StructuredOutput"],
    mcp_servers: [],
    claude_code_version: "2.1.251",
  };
  stdout.write(JSON.stringify(init) + "\n");

  let turnBuffer = "";
  stdin.on("data", (chunk: Buffer | string) => {
    turnBuffer += chunk.toString();
    const lines = turnBuffer.split("\n");
    turnBuffer = lines.pop() ?? "";
    for (const line of lines) {
      if (!line.trim()) continue;
      const turn = JSON.parse(line);
      setImmediate(() => {
        if (opts?.onTurn) {
          opts.onTurn(turn, stdout, child);
        } else {
          stdout.write(
            JSON.stringify({
              type: "result",
              subtype: "success",
              is_error: false,
              structured_output: { action: "click", target: "@e1", reason: "test reason" },
            }) + "\n",
          );
        }
      });
    }
  });

  return child;
}

test("two decide() calls use the same child; child is spawned once", async () => {
  let spawnCount = 0;
  let capturedCwd = "";
  const mockSpawn = ((_cmd: string, _args: string[], options: { cwd: string }) => {
    spawnCount++;
    capturedCwd = options.cwd;
    return createFakeChild({ getCwd: () => options.cwd });
  }) as unknown as typeof import("node:child_process").spawn;

  const traceEvents: Array<Record<string, unknown>> = [];
  const brain = new CliBrain("sonnet", {
    spawnFn: mockSpawn,
    exe: "claude",
    onTrace: (e) => traceEvents.push(e),
  });

  const res1 = await brain.decide({
    system: "sys",
    prompt: "prompt1",
    screenshot: Buffer.from("shot1"),
    schema: {},
    step: 1,
  });
  assert.equal(spawnCount, 1);
  assert.deepEqual(res1, { action: "click", target: "@e1", reason: "test reason" });

  const res2 = await brain.decide({
    system: "sys",
    prompt: "prompt2",
    screenshot: Buffer.from("shot2"),
    schema: {},
    step: 2,
  });
  assert.equal(spawnCount, 1, "second turn must reuse the same child process");
  assert.deepEqual(res2, { action: "click", target: "@e1", reason: "test reason" });

  // Verify trace was recorded for started session
  assert.ok(traceEvents.some((e) => e.type === "brain_session_started"));

  // Verify temp dir contains exactly screen.png
  const entries = fs.readdirSync(capturedCwd);
  assert.deepEqual(entries, ["screen.png"]);

  await brain.close();
  // Safe to call close twice
  await brain.close();
  assert.ok(!fs.existsSync(capturedCwd), "temp dir must be removed on close");
});

test("a child that exits mid-journey is replaced exactly once; second death gives AgentUnavailableError", async () => {
  let spawnCount = 0;
  const mockSpawn = ((_cmd: string, _args: string[], options: { cwd: string }) => {
    spawnCount++;
    return createFakeChild({
      getCwd: () => options.cwd,
      onTurn: (turn, stdout, childInst) => {
        const text = String((turn as any).message?.content?.[0]?.text ?? "");
        if (spawnCount === 1 && text.includes("crash-turn-1")) {
          childInst.emit("close", 1);
          return;
        }
        if (spawnCount === 2 && text.includes("crash-turn-2")) {
          childInst.emit("close", 1);
          return;
        }
        stdout.write(
          JSON.stringify({
            type: "result",
            subtype: "success",
            is_error: false,
            structured_output: { action: "click", target: "@e1", reason: "recovered" },
          }) + "\n",
        );
      },
    });
  }) as unknown as typeof import("node:child_process").spawn;

  const traceEvents: Array<Record<string, unknown>> = [];
  const brain = new CliBrain("sonnet", {
    spawnFn: mockSpawn,
    exe: "claude",
    onTrace: (e) => traceEvents.push(e),
  });

  // Step 1: crash-turn-1 triggers a restart, recovers on spawn 2
  const res1 = await brain.decide({
    system: "sys",
    prompt: "crash-turn-1",
    screenshot: Buffer.from("shot"),
    schema: {},
    step: 1,
  });
  assert.equal(spawnCount, 2, "must have restarted once");
  assert.deepEqual(res1, { action: "click", target: "@e1", reason: "recovered" });

  // Trace event verified
  assert.ok(
    traceEvents.some(
      (e) => e.type === "brain_session_restarted" && e.step === 1,
    ),
  );

  // Step 2: crash-turn-2 triggers second death, budget exhausted -> AgentUnavailableError
  await assert.rejects(
    () =>
      brain.decide({
        system: "sys",
        prompt: "crash-turn-2",
        screenshot: Buffer.from("shot"),
        schema: {},
        step: 2,
      }),
    AgentUnavailableError,
  );

  await brain.close();
});

test("restart counter is per journey — subsequent successful steps do not refresh the budget", async () => {
  let spawnCount = 0;
  const mockSpawn = ((_cmd: string, _args: string[], options: { cwd: string }) => {
    spawnCount++;
    return createFakeChild({
      getCwd: () => options.cwd,
      onTurn: (turn, stdout, childInst) => {
        const text = String((turn as any).message?.content?.[0]?.text ?? "");
        if (spawnCount === 1 && text.includes("fail-step-1")) {
          childInst.emit("close", 1);
          return;
        }
        if (spawnCount === 2 && text.includes("fail-step-3")) {
          childInst.emit("close", 1);
          return;
        }
        stdout.write(
          JSON.stringify({
            type: "result",
            subtype: "success",
            is_error: false,
            structured_output: { action: "click", target: "@e1", reason: "ok" },
          }) + "\n",
        );
      },
    });
  }) as unknown as typeof import("node:child_process").spawn;

  const brain = new CliBrain("sonnet", { spawnFn: mockSpawn, exe: "claude" });

  // Step 1: fails and uses the 1 restart budget
  await brain.decide({
    system: "s",
    prompt: "fail-step-1",
    screenshot: Buffer.from("s"),
    schema: {},
    step: 1,
  });
  assert.equal(spawnCount, 2);

  // Step 2: succeeds without crashing
  await brain.decide({
    system: "s",
    prompt: "ok-step-2",
    screenshot: Buffer.from("s"),
    schema: {},
    step: 2,
  });
  assert.equal(spawnCount, 2);

  // Step 3: crashes — budget was NOT refreshed by step 2, so it fails
  await assert.rejects(
    () =>
      brain.decide({
        system: "s",
        prompt: "fail-step-3",
        screenshot: Buffer.from("s"),
        schema: {},
        step: 3,
      }),
    AgentUnavailableError,
  );

  await brain.close();
});

test("an init event with invalid tools roster aborts with ContainmentError and does not restart", async () => {
  let spawnCount = 0;
  const mockSpawn = ((_cmd: string, _args: string[], options: { cwd: string }) => {
    spawnCount++;
    return createFakeChild({
      getCwd: () => options.cwd,
      initEvent: {
        type: "system",
        subtype: "init",
        cwd: options.cwd,
        tools: ["Read", "Bash"],
        mcp_servers: [],
      },
    });
  }) as unknown as typeof import("node:child_process").spawn;

  const brain = new CliBrain("sonnet", { spawnFn: mockSpawn, exe: "claude" });
  await assert.rejects(
    () =>
      brain.decide({
        system: "s",
        prompt: "p",
        screenshot: Buffer.from("s"),
        schema: {},
      }),
    ContainmentError,
  );
  assert.equal(spawnCount, 1, "containment failure must never restart");
  await brain.close();
});

test("NdjsonStreamBuffer reassembles a result event split across three chunks and ignores intermediate events", () => {
  const buf = new NdjsonStreamBuffer();
  const c1 = '{"type":"assistant","message":{}}\n{"type":"result","sub';
  const c2 = 'type":"success","is_error":false,"stru';
  const c3 = 'ctured_output":{"action":"wait","reason":"testing split"}}\n';

  const ev1 = buf.feed(c1);
  assert.equal(ev1.length, 1);
  assert.equal(ev1[0]?.type, "assistant");

  const ev2 = buf.feed(c2);
  assert.equal(ev2.length, 0);

  const ev3 = buf.feed(c3);
  assert.equal(ev3.length, 1);
  assert.equal(ev3[0]?.type, "result");
  assert.deepEqual(ev3[0]?.structured_output, { action: "wait", reason: "testing split" });
});


test("a replaced session cannot disturb its successor", async () => {
  // Regression: the killed child's "close" fired ~5ms after the replacement was
  // already live. Its handler cleared `this.child`, so the next step spawned a
  // third process — past the restart budget, and leaking the second.
  let spawnCount = 0;
  const mockSpawn = ((_cmd: string, _args: string[], o: { cwd: string }) => {
    spawnCount++;
    const hangs = spawnCount === 1;
    return createFakeChild({
      getCwd: () => o.cwd,
      onTurn: (_turn, stdout) => {
        if (hangs) return; // never answers -> the turn timeout fires and kills it
        setTimeout(
          () =>
            stdout.write(
              JSON.stringify({
                type: "result",
                subtype: "success",
                is_error: false,
                structured_output: { action: "click", target: "@e1", reason: "recovered" },
              }) + "\n",
            ),
          25, // outlives the dead session's pending "close", inside the turn budget
        );
      },
    });
  }) as unknown as typeof import("node:child_process").spawn;

  const brain = new CliBrain("sonnet", { spawnFn: mockSpawn, exe: "claude", timeoutMs: 60 });

  const step1 = await brain.decide({
    system: "sys", prompt: "p1", screenshot: Buffer.from("a"), schema: {}, step: 1,
  });
  assert.equal(spawnCount, 2, "the hung session must be replaced once");
  assert.deepEqual(step1, { action: "click", target: "@e1", reason: "recovered" });

  const step2 = await brain.decide({
    system: "sys", prompt: "p2", screenshot: Buffer.from("b"), schema: {}, step: 2,
  });
  assert.deepEqual(step2, { action: "click", target: "@e1", reason: "recovered" });
  assert.equal(spawnCount, 2, "step 2 must reuse the replacement, not spawn past the budget");

  await brain.close();
});
