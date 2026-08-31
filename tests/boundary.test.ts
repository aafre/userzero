/**
 * The perception boundary is the product (spec §5.1). It is an architectural
 * invariant, not a prompt instruction, so it gets a test that fails loudly the
 * moment someone wires privileged data back into the acting agent.
 *
 * This is deliberately a source-level check. A runtime test would only catch a
 * leak on the paths it happens to exercise; this catches the import that makes
 * a leak possible at all.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";

const src = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "src");
const read = (f: string) => readFileSync(path.join(src, f), "utf8");

/** Comments explain the boundary and name the types they forbid; only code can
 *  actually breach it. */
const stripComments = (s: string) =>
  s.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");

/** Modules that hold privileged browser access. If the agent can import one, it
 *  can be handed a Page, a Locator, or the recorder's evidence. */
const PRIVILEGED = ["recorder", "browser", "playwright", "actions", "perception"];

test("the user agent imports nothing that carries privileged browser access", () => {
  const agent = read("agent.ts");
  const imports = [...agent.matchAll(/^\s*import\s[\s\S]*?from\s+["']([^"']+)["']/gm)].map(
    (m) => m[1]!,
  );

  for (const spec of imports) {
    for (const forbidden of PRIVILEGED) {
      assert.ok(
        !spec.includes(forbidden),
        `src/agent.ts imports "${spec}", which crosses the perception boundary. The agent may only receive an Observation.`,
      );
    }
  }
});

test("the recorder cannot reach into the user agent", () => {
  const recorder = read("recorder.ts");
  assert.ok(
    !/from\s+["'][^"']*agent[^"']*["']/.test(recorder),
    "src/recorder.ts imports the agent module — privileged telemetry must never have a path back to the acting user.",
  );
});

test("no privileged telemetry is wired into what the agent is told", () => {
  const agent = stripComments(read("agent.ts"));
  // Precise rather than fuzzy: these are the type and tag names that only
  // appear if someone interpolates recorder output into the prompt. A plain
  // prohibition in the prompt ("never mention network requests") is the
  // boundary being enforced, not breached, so word-scanning prose would give
  // false positives here — these identifiers would not.
  for (const symbol of [
    "BrowserEvidence",
    "http_failure",
    "console_error",
    "page_error",
    "data-testid",
    "querySelector",
  ]) {
    assert.ok(
      !agent.includes(symbol),
      `src/agent.ts references "${symbol}". Privileged browser telemetry must never reach the acting user.`,
    );
  }
});

test("Observation carries no privileged fields", () => {
  const types = read("types.ts");
  const block = types.slice(
    types.indexOf("export interface Observation"),
    types.indexOf("// ---", types.indexOf("export interface Observation")),
  );
  for (const leak of ["evidence", "selector", "testid", "network", "console", "url", "route"]) {
    assert.ok(
      !block.toLowerCase().includes(leak),
      `Observation gained a "${leak}" field. Everything the acting user sees must be plausibly visible on screen.`,
    );
  }
});

// ---------------------------------------------------------------------------
// CLI containment boundary (spec §7, impl-plan §6)
//
// Containment is an ALLOWLIST. These assert the shape of the allowlist rather
// than the membership of a blacklist, so a tool added to a future Claude Code
// release cannot quietly widen what the acting user can reach.
// ---------------------------------------------------------------------------

import { readdirSync } from "node:fs";
import {
  buildClaudeArgs,
  prepareTempDir,
  meetsMinimum,
  MIN_CLAUDE_VERSION,
  verifyAttestation,
} from "../src/brains/cli.js";
import { ContainmentError } from "../src/errors.js";

const CONTAINMENT = { model: "sonnet", system: "s", schema: { type: "object" }, tools: "Read" };

/** The value that follows a flag in an argv vector. */
function flagValue(argv: string[], flag: string): string | undefined {
  const i = argv.indexOf(flag);
  return i === -1 ? undefined : argv[i + 1];
}

test("the acting user's tool roster is an allowlist of exactly Read", () => {
  const argv = buildClaudeArgs(CONTAINMENT);
  assert.equal(
    flagValue(argv, "--tools"),
    "Read",
    "--tools must name the entire roster; anything else lets a new built-in tool through",
  );
  assert.ok(
    !argv.includes("--disallowedTools"),
    "containment must not depend on a blacklist — a blacklist cannot know about tools added later",
  );
  assert.ok(
    !argv.includes("--allowedTools"),
    "--allowedTools controls prompting, not availability (impl-plan §2)",
  );
});

test("deriving success criteria needs no tools at all", () => {
  const argv = buildClaudeArgs({ ...CONTAINMENT, tools: "", stream: false });
  assert.equal(flagValue(argv, "--tools"), "", "a goal-only turn must run with zero tools");
  assert.equal(flagValue(argv, "--output-format"), "json");
  assert.ok(!argv.includes("--input-format"));
});

test("launch argv contains stream-json and verbose for persistent decide sessions", () => {
  const argv = buildClaudeArgs(CONTAINMENT);
  assert.equal(flagValue(argv, "--input-format"), "stream-json");
  assert.equal(flagValue(argv, "--output-format"), "stream-json");
  assert.ok(argv.includes("--verbose"));
});

test("the subprocess is confined to its working directory and stripped of ambient config", () => {
  const argv = buildClaudeArgs(CONTAINMENT);
  for (const flag of ["--restricted", "--strict-mcp-config", "--no-chrome", "--no-session-persistence"]) {
    assert.ok(argv.includes(flag), `claude argv must include ${flag}`);
  }
});

test("the acting user is given UserZero's identity, not Claude Code's", () => {
  const argv = buildClaudeArgs(CONTAINMENT);
  assert.ok(
    argv.includes("--system-prompt"),
    "--system-prompt replaces the coding-agent identity; --append-system-prompt would keep it",
  );
  assert.ok(!argv.includes("--append-system-prompt"), "must not append to the coding-agent prompt");
});

test("no page-derived text ever reaches argv", () => {
  // The prompt is the only input built from the application under test, and it
  // goes to stdin. Every argv entry is fixed by the module or by config.
  const pageText = "Welcome\" & echo PWNED";
  const argv = buildClaudeArgs(CONTAINMENT);
  assert.ok(
    !argv.some((a) => a.includes(pageText)),
    "observation text must not be passed as an argument",
  );
  const cliCode = stripComments(read("brains/cli.ts"));
  assert.ok(
    !/shell:\s*true/.test(cliCode),
    "src/brains/cli.ts must never spawn through a shell — argv would be concatenated into a command string",
  );
});

test("the version gate fails closed below the release that confines the file tools", () => {
  assert.equal(meetsMinimum([2, 1, 247]), false, "2.1.247 lacks confined file tools");
  assert.equal(meetsMinimum(MIN_CLAUDE_VERSION), true);
  assert.equal(meetsMinimum([2, 1, 251]), true);
  assert.equal(meetsMinimum([1, 9, 999]), false);
  assert.equal(meetsMinimum([3, 0, 0]), true);
});

test("the temp dir handed to the subprocess contains exactly one entry: screen.png", async () => {
  const { dir, cleanup } = await prepareTempDir(Buffer.from("fake-png-bytes"));
  try {
    assert.deepEqual(readdirSync(dir), ["screen.png"]);
  } finally {
    await cleanup();
  }
});

test("src/brains/cli.ts never reads process.cwd() or leaks host repo paths", () => {
  const cliCode = stripComments(read("brains/cli.ts"));
  assert.ok(
    !cliCode.includes("process.cwd()"),
    "src/brains/cli.ts must never call process.cwd() — the subprocess runs in an isolated temp directory",
  );
  assert.ok(
    !cliCode.includes("__dirname") && !cliCode.includes("import.meta.url"),
    "src/brains/cli.ts must not reference host source locations",
  );
});

test("verifyAttestation confirms tools, cwd and empty mcp_servers", () => {
  const validEvent = {
    type: "system",
    subtype: "init",
    cwd: "/tmp/userzero-test-123",
    tools: ["Read", "StructuredOutput"],
    mcp_servers: [],
    claude_code_version: "2.1.251",
  };

  // Valid passes without error
  assert.doesNotThrow(() => verifyAttestation(validEvent, "/tmp/userzero-test-123"));

  // Wrong tools roster fails closed
  assert.throws(
    () => verifyAttestation({ ...validEvent, tools: ["Read", "Bash"] }, "/tmp/userzero-test-123"),
    ContainmentError,
  );

  // Extra or missing tools fails closed
  assert.throws(
    () => verifyAttestation({ ...validEvent, tools: ["Read"] }, "/tmp/userzero-test-123"),
    ContainmentError,
  );

  // Non-empty MCP servers fails closed
  assert.throws(
    () =>
      verifyAttestation(
        { ...validEvent, mcp_servers: [{ name: "host-mcp" }] },
        "/tmp/userzero-test-123",
      ),
    ContainmentError,
  );

  // Wrong working directory fails closed
  assert.throws(
    () => verifyAttestation(validEvent, "/tmp/different-temp-dir"),
    ContainmentError,
  );

  // Wrong event type / missing init fails closed
  assert.throws(
    () => verifyAttestation({ type: "assistant" }, "/tmp/userzero-test-123"),
    ContainmentError,
  );
});

