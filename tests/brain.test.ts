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
