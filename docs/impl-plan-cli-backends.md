# Implementation plan — pluggable model backends

**Goal:** let UserZero run without `ANTHROPIC_API_KEY`, by driving an already-authenticated local `claude` CLI instead of the Anthropic SDK.

**Scope:** two backends only — `sdk` and `claude`. Not `codex`/`gemini`/`opencode`/`pi`/`ollama`. Each coding CLI has its own containment model, and supporting six turns UserZero into a coding-agent compatibility project. A backend ships when its perception boundary is demonstrated, not because the type union allows it. Model portability is infrastructure; the perception boundary is the product.

**Status of this plan:** revised after implementation. The §2 findings that drove the first cut have been **superseded** — see §2.1. Treat §2.1 as current.

---

## 1. The invariant this must not break

UserZero's entire product claim is the *perception boundary* (spec §5.1): the acting user sees only what is on screen. It has no source, no routes, no `data-testid`, no network or console data.

A CLI backend threatens this in a way the SDK never did, because these CLIs are **coding agents with filesystem tools**. If the acting user is a `claude -p` session with `Grep` and `Read`, it can simply read the source of the application it is supposed to be testing blind. That is not a hypothetical: it is the default configuration.

> **The single most important requirement in this plan:** the subprocess must be spawned with its tools stripped and its working directory isolated. Everything in §4 exists to enforce that. If a change makes the backend simpler but loosens this, the change is wrong.

`tests/boundary.test.ts` currently guards the SDK path structurally. It must be extended to guard the CLI path too (§6).

---

## 2. What has already been proven (do not re-test)

All six CLIs are installed and on `PATH`.

**`claude -p` can act as the model, with vision, and no API key.** Verified end to end: given a fixture screenshot it returned exactly the controls the perception layer independently found.

```bash
cd <dir containing only screen.png>
claude -p 'Read screen.png. Reply with ONLY compact JSON: {"heading":"...","buttons":["..."]}' \
  --output-format json --model sonnet
# → {"heading":"Projects","buttons":["Create project"]}
```

Four findings shaped the first cut:

| Finding | Consequence |
|---|---|
| `--allowedTools Read` does **not** restrict the roster | Never rely on `--allowedTools` for containment |
| `--disallowedTools "A,B,C"` **does** strip them | Superseded — see §2.1 |
| Space-separated flag values silently swallow the prompt argument | Superseded — the prompt no longer goes in argv at all |
| One decision cost **$0.099 and took 2 turns** | Cost is the main downside vs the SDK |

## 2.1 Superseding findings (verified against Claude Code 2.1.251)

The blacklist was the wrong mechanism. Four measurements replace it:

| Finding | Evidence | Consequence |
|---|---|---|
| `--tools <list>` is a true **allowlist** over the built-in set; `""` disables all tools | asked the subprocess to enumerate its own tools → `["Read","StructuredOutput"]` | Use `--tools Read`. A tool added in a future release cannot punch through a blacklist that predates it |
| `--restricted` **confines the file tools to the working directory** | a `Read` of `C:\projects\UserZero\package.json` was refused and logged in `permission_denials` | The worry that `Read` escapes via absolute paths is resolved. Requires **≥ 2.1.248** — version-gate and fail closed |
| `--json-schema` returns validated output in a top-level `structured_output` field | fixture screenshot → `{"heading":"Projects","buttons":["Create project"]}` | Delete the fence-stripping and brace-hunting parser. No `structured_output` means the turn failed |
| `claude -p` reads the prompt from **stdin**, and the npm `claude.cmd` shim wraps a native `claude.exe` | `spawnSync(exe, ["--version"], {shell:false})` succeeds | Spawn the resolved `.exe` with no shell. Page-derived text never touches argv |

**Why the last one matters most.** The first cut used `shell: true` with hand-rolled cmd.exe quoting. `escapeCmdArg` escaped `"` as `\"`, which cmd.exe does not honour, so a page whose visible text contained `x" & <command>` achieved arbitrary code execution on the host — reached through `renderPrompt`, which embeds `observation.visibleText`. A malicious page compromising the developer's machine is the worst possible failure for this product. The rule is now absolute:

> **No content derived from the application under test may appear in argv.** It goes to stdin.

Cost after the change: **$0.018** for the tool-roster probe against $0.099 for the original blacklist invocation — a smaller system prompt and a two-tool roster pay for themselves.

The image is still read via the `Read` tool, so `Read` **must** stay enabled — which is exactly why the working directory must contain nothing else.

---

## 3. Files

| File | Action |
|---|---|
| `src/brain.ts` | **new** — the interface + backend selection |
| `src/brains/sdk.ts` | **new** — move the existing Anthropic calls here |
| `src/brains/cli.ts` | **new** — the subprocess backend |
| `src/agent.ts` | **modify** — depend on `Brain`, not on `Anthropic` |
| `src/config.ts` | **modify** — add `brain` config + `--brain` flag |
| `src/types.ts` | **modify** — add `brain` to `Config` only. Do not touch anything else in this file. |
| `tests/boundary.test.ts` | **modify** — add the CLI containment assertions |
| `tests/brain.test.ts` | **new** |

An interface with two real implementations is justified. Do **not** add a third abstraction layer, a plugin registry, or a factory-of-factories.

---

## 4. `src/brain.ts`

```ts
export interface Brain {
  decide(input: BrainInput): Promise<unknown>;   // raw JSON, agent.ts narrows it
  criteria(goal: string): Promise<string[]>;
  close?(): Promise<void>;
}

export type BrainKind = "sdk" | "claude";

export function createBrain(kind: BrainKind | "auto", model: string): Brain;
```

`"auto"` resolution order: `ANTHROPIC_API_KEY` set → `sdk`; else `claude` on `PATH` → `claude`; else throw naming both.

The kind is **passed in**, never read from the environment. `runner.ts` builds the brain and injects it; `UserAgent` takes a required `brain` and never constructs one. That also keeps `agent.ts` from importing the backends that import it back — `AgentUnavailableError` lives in `src/errors.ts` for the same reason.

`resolveExecutable` returns a path to a **native binary**, never a name. On Windows npm installs `claude.cmd`, and spawning a `.cmd` needs `shell: true`; the shim wraps `node_modules/@anthropic-ai/claude-code/bin/claude.exe`, so resolve that and spawn it directly.

## 5. `src/brains/cli.ts` — the constrained subprocess

**Per call:** fresh `fs.mkdtemp` dir containing **only** `screen.png`; `cwd` set to it; deleted in a `finally`, always.

**Invocation** — every argument fixed by the module or by config, prompt on stdin:

```ts
const child = spawn(resolvedExe, [
  "--print",
  "--output-format", "json",
  "--model", model,
  "--restricted",                 // confines file tools to cwd; drops code-running tools
  "--strict-mcp-config",          // drops all MCP servers
  "--no-chrome",
  "--no-session-persistence",
  "--tools", tools,               // ALLOWLIST: "Read" to see the screen, "" for none
  "--system-prompt", system,      // REPLACES the coding-agent identity
  "--json-schema", JSON.stringify(schema),
], { cwd: tempDir, shell: false });

child.stdin.end(prompt);          // the only page-derived text, and it never hits argv
```

Notes:
- `--system-prompt`, not `--append-system-prompt`. The acting user should think *I am using a website*, not *I am Claude Code, currently pretending to use a website*.
- `criteria()` has no screenshot to look at, so it runs with `--tools ""` — zero tools.
- Read the reply from `structured_output`. If it is absent, or `is_error` is true, or `subtype !== "success"`, raise `AgentUnavailableError`. Never scrape prose for a JSON object: that manufactures a decision the model did not commit to.
- Strip `$schema` before passing the schema — the CLI validator rejects the dialect URI `z.toJSONSchema` stamps on. This failed every `decide()` while `criteria()` passed, because the criteria schema is a hand-written literal.
- Version-gate at construction, before the browser launches: `< 2.1.248` throws, because `--restricted` did not confine the file tools before then. Fail closed, never silently downgrade.
- 60s timeout, killing the CLI directly — with no shell wrapper there is no orphaned `cmd.exe`.

## 6. Boundary tests

Containment is an **allowlist**, so the tests assert the shape of the allowlist rather than membership of a blacklist — otherwise a tool added to a future Claude Code release silently widens the boundary while the tests stay green.

1. `--tools` is exactly `Read`; neither `--disallowedTools` nor `--allowedTools` appears.
2. A criteria turn passes `--tools ""`.
3. `--restricted`, `--strict-mcp-config`, `--no-chrome`, `--no-session-persistence` are all present.
4. `--system-prompt` is used and `--append-system-prompt` is not.
5. No page-derived text reaches argv, and `cli.ts` contains no `shell: true`.
6. `meetsMinimum` rejects 2.1.247 and accepts 2.1.248.
7. The temp dir contains exactly one entry, `screen.png`.
8. `cli.ts` never reads `process.cwd()`, `__dirname` or `import.meta.url`.

These are unit-testable without spawning anything: the argv builder, the dir preparation and the version comparison are exported separately from the spawn.

## 7. Verification

```bash
npm run typecheck      # clean, tests included
npm test               # 43 tests
npm run build
npx tsx tests/fixtures/probe.ts    # unchanged output
```

Then a real run with **no API key set**:

```bash
env -u ANTHROPIC_API_KEY npx tsx src/cli.ts run --url <fixture> --headless --brain claude "Create my first project"
```

Result on fixture `a`: **PASS**, two actions, three screenshots. This run is what caught the `$schema` bug — the unit tests could not, because they did not talk to the real validator.

## 8. Out of scope — do not do these

- Do not modify `src/perception.ts`, `src/result.ts`, `src/report.ts`, or the seven fixtures. They are complete and tested. `src/runner.ts` changes by exactly one statement: it builds the brain and injects it.
- Do not change the `UserAction` union or `Observation` in `src/types.ts`.
- Do not add a caching layer, a retry-with-backoff framework, or a model-router. One timeout and one clear error is enough.
- Do not add a second CLI backend. See **Scope** at the top.
- Do not "improve" the agent's system prompt while you are in there.

---

## Appendix — why not just run UserZero inside a Claude Code session?

Tempting, and it needs no subprocess at all. But the session that implemented the feature already has the codebase in context, and spec §2 is explicit that this is the thing UserZero exists to avoid: *"The same agent that implemented a feature is poorly positioned to independently verify it."*

An in-session skill would produce a verifier that knows which button matters and what success looks like — the exact failure the product is sold against. A subprocess with stripped tools and an isolated cwd is the cheapest thing that is still honest.
