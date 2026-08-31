import { test } from "node:test";
import assert from "node:assert/strict";
import { createBrain, isOnPath } from "../src/brain.js";
import { SdkBrain } from "../src/brains/sdk.js";
import { CliBrain, parseClaudeOutput, extractJson, buildClaudeArgs } from "../src/brains/cli.js";

test("isOnPath detects real binaries and rejects missing ones", () => {
  // node is always present in this environment
  assert.equal(isOnPath("node"), true);
  assert.equal(isOnPath("definitely_nonexistent_binary_xyz123"), false);
});

test("createBrain resolves auto correctly", () => {
  const origKey = process.env.ANTHROPIC_API_KEY;
  const origBrain = process.env.USERZERO_BRAIN;
  try {
    delete process.env.USERZERO_BRAIN;

    // 1. With ANTHROPIC_API_KEY set
    process.env.ANTHROPIC_API_KEY = "sk-ant-test-key";
    const brainSdk = createBrain("auto", "claude-opus-5");
    assert.ok(brainSdk instanceof SdkBrain);

    // 2. Without ANTHROPIC_API_KEY, but claude on PATH
    delete process.env.ANTHROPIC_API_KEY;
    if (isOnPath("claude")) {
      const brainCli = createBrain("auto", "sonnet");
      assert.ok(brainCli instanceof CliBrain);
    }

    // 3. Explicit backend requests
    const explicitSdk = createBrain("sdk", "claude-opus-5");
    assert.ok(explicitSdk instanceof SdkBrain);

    const explicitCli = createBrain("claude", "sonnet");
    assert.ok(explicitCli instanceof CliBrain);

    // 4. Unsupported backend throws clear error
    assert.throws(
      () => createBrain("codex" as any, "model"),
      /not yet supported/,
    );
  } finally {
    if (origKey !== undefined) {
      process.env.ANTHROPIC_API_KEY = origKey;
    } else {
      delete process.env.ANTHROPIC_API_KEY;
    }
    if (origBrain !== undefined) {
      process.env.USERZERO_BRAIN = origBrain;
    } else {
      delete process.env.USERZERO_BRAIN;
    }
  }
});

test("extractJson parses direct JSON, fenced markdown, and embedded JSON", () => {
  // Direct JSON
  assert.deepEqual(extractJson('{"action":"click","target":"@e1"}'), {
    action: "click",
    target: "@e1",
  });

  // Fenced JSON
  const fenced = "```json\n{\n  \"action\": \"wait\",\n  \"reason\": \"loading\"\n}\n```";
  assert.deepEqual(extractJson(fenced), { action: "wait", reason: "loading" });

  // Fenced without json language tag
  const plainFenced = "```\n{\"action\":\"scroll\",\"direction\":\"down\"}\n```";
  assert.deepEqual(extractJson(plainFenced), { action: "scroll", direction: "down" });

  // Embedded in prose
  const prose = 'Here is the decision:\n{"action":"finish","outcome":"succeeded","evidence":["done"]}\nHope that helps!';
  assert.deepEqual(extractJson(prose), {
    action: "finish",
    outcome: "succeeded",
    evidence: ["done"],
  });

  // Array extraction
  assert.deepEqual(extractJson('["criterion 1", "criterion 2"]'), [
    "criterion 1",
    "criterion 2",
  ]);

  // Invalid JSON throws
  assert.throws(() => extractJson("no json here at all"), /could not extract valid JSON/);
});

test("parseClaudeOutput parses event arrays, result objects, and line streams", () => {
  // 1. Array of events from Claude Code CLI --output-format json
  const eventArray = JSON.stringify([
    { type: "system", content: "starting" },
    { type: "result", result: '{"action":"click","target":"@e2","reason":"press submit"}' },
  ]);
  assert.deepEqual(parseClaudeOutput(eventArray), {
    action: "click",
    target: "@e2",
    reason: "press submit",
  });

  // 2. Single object with type: "result"
  const singleResult = JSON.stringify({
    type: "result",
    result: '{"observable_success":["visible heading"]}',
  });
  assert.deepEqual(parseClaudeOutput(singleResult), {
    observable_success: ["visible heading"],
  });

  // 3. Line-delimited stream (ndjson)
  const ndjson = [
    JSON.stringify({ type: "progress", percent: 50 }),
    JSON.stringify({ type: "result", result: '{"action":"press_key","key":"Enter","reason":"submit"}' }),
  ].join("\n");
  assert.deepEqual(parseClaudeOutput(ndjson), {
    action: "press_key",
    key: "Enter",
    reason: "submit",
  });

  // 4. Empty output throws
  assert.throws(() => parseClaudeOutput("   \n  "), /empty output/);
});

test("buildClaudeArgs puts prompt first and appends system prompt", () => {
  const args = buildClaudeArgs("my prompt", "sonnet", "my system");
  assert.equal(args[0], "my prompt", "prompt must be positional FIRST argument");
  assert.ok(args.includes("--model"));
  assert.ok(args.includes("sonnet"));
  assert.ok(args.includes("--append-system-prompt"));
  assert.ok(args.includes("my system"));
});
