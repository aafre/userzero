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
// ---------------------------------------------------------------------------

import { readdirSync } from "node:fs";
import { buildClaudeArgs, prepareTempDir } from "../src/brains/cli.js";

test("the claude CLI argv enforces full containment and tool stripping", () => {
  const argv = buildClaudeArgs("test prompt", "sonnet", "test system");
  assert.ok(argv.includes("--restricted"), "claude argv must include --restricted");
  assert.ok(argv.includes("--strict-mcp-config"), "claude argv must include --strict-mcp-config");

  const disallowedIdx = argv.indexOf("--disallowedTools");
  assert.ok(disallowedIdx !== -1, "claude argv must specify --disallowedTools");
  const disallowedVal = argv[disallowedIdx + 1] ?? "";
  for (const tool of ["Bash", "Grep", "Glob", "Write", "Task", "WebFetch"]) {
    assert.ok(
      disallowedVal.includes(tool),
      `--disallowedTools must strip "${tool}", got: ${disallowedVal}`,
    );
  }
});

test("the claude CLI argv never relies on --allowedTools for containment", () => {
  const argv = buildClaudeArgs("test prompt", "sonnet", "test system");
  assert.ok(
    !argv.includes("--allowedTools"),
    "claude argv must not use --allowedTools (finding §2: allowedTools does not restrict the roster)",
  );
});

test("the temp dir handed to the subprocess contains exactly one entry: screen.png", async () => {
  const dummyBuffer = Buffer.from("fake-png-bytes");
  const { dir, cleanup } = await prepareTempDir(dummyBuffer);
  try {
    const entries = readdirSync(dir);
    assert.deepEqual(
      entries,
      ["screen.png"],
      `temp dir must contain only screen.png, found: ${JSON.stringify(entries)}`,
    );
  } finally {
    await cleanup();
  }
});

test("src/brains/cli.ts never reads process.cwd() or leaks host repo paths", () => {
  const cliCode = stripComments(read("brains/cli.ts"));
  assert.ok(
    !cliCode.includes("process.cwd()"),
    "src/brains/cli.ts must never call process.cwd() — the subprocess must run in an isolated temp directory",
  );
  assert.ok(
    !cliCode.includes("__dirname") && !cliCode.includes("import.meta.url"),
    "src/brains/cli.ts must not reference host source locations",
  );
});


