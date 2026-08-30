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

test("the agent's prompt never asks for forbidden information", () => {
  const agent = read("agent.ts").toLowerCase();
  // §7 forbidden list — these words appearing in the agent module suggest
  // implementation detail is being described to the acting user.
  for (const term of ["data-testid", "queryselector", "network request", "console.error", "api response"]) {
    assert.ok(
      !agent.includes(term),
      `src/agent.ts mentions "${term}". The acting user must not be told about implementation detail.`,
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
