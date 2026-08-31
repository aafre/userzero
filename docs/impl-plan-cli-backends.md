# Implementation plan — pluggable model backends

**Goal:** let UserZero run without `ANTHROPIC_API_KEY`, by driving an already-authenticated local CLI (`claude`, `codex`, `gemini`, `opencode`, `pi`, `ollama`) instead of the Anthropic SDK.

**Status of this plan:** the risky assumptions have already been tested on this machine. Findings are in §2 — treat them as established, do not re-derive.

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

Four findings that shape the design:

| Finding | Consequence |
|---|---|
| `--allowedTools Read` does **not** restrict the roster — `Bash`, `Grep`, `Glob`, `Write`, `Task`, `WebFetch` all remained | Never rely on `--allowedTools` for containment |
| `--disallowedTools "A,B,C"` **does** strip them (verified: all dangerous tools absent, `Read` retained) | This is the containment mechanism |
| Space-separated flag values silently swallow the prompt argument | Always comma-separate; always pass the prompt **before** the flags |
| One decision cost **$0.099 and took 2 turns** | The full Claude Code harness (141 tools) is re-sent per call. Cost/latency is the main downside vs the SDK |

`--restricted` and `--strict-mcp-config` exist and should be used to drop settings files and the 141 MCP tools.

The image is read via the `Read` tool, so `Read` **must** stay enabled — which is exactly why the working directory must contain nothing else.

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
/** Everything the agent needs from a model. Deliberately tiny: two calls. */
export interface Brain {
  /** Choose the next action. `screenshot` is PNG bytes. */
  decide(input: BrainInput): Promise<unknown>;   // raw JSON, agent.ts narrows it
  /** Derive observable success criteria from the goal. */
  criteria(goal: string): Promise<string[]>;
}

export interface BrainInput {
  system: string;
  prompt: string;
  screenshot: Buffer;
  /** JSON Schema the reply must satisfy. */
  schema: Record<string, unknown>;
}

export type BrainKind = "sdk" | "claude" | "codex" | "gemini" | "opencode" | "pi" | "ollama";

export function createBrain(kind: BrainKind | "auto", model: string): Brain;
```

`"auto"` resolution order, first that is usable:
1. `ANTHROPIC_API_KEY` set → `sdk`
2. `claude` on `PATH` → `claude`
3. else throw a clear error naming both options.

Keep `auto` dumb — probe `PATH` with a `which`/`where` lookup, do not execute the CLIs to feature-detect them.

## 5. `src/brains/cli.ts` — the constrained subprocess

This is the security-sensitive file. Required behaviour:

**Per call:**
1. Create a fresh temp dir (`fs.mkdtemp`), e.g. `userzero-brain-XXXX`.
2. Write **only** `screen.png` into it. Nothing else — no goal file, no history file, no config.
3. Spawn the CLI with `cwd` set to that dir.
4. Delete the dir in a `finally`, always.

**Exact `claude` invocation** — prompt first, flags after, commas not spaces:

```ts
spawn("claude", [
  prompt,                                   // positional, FIRST
  "--print",
  "--output-format", "json",
  "--model", model,
  "--restricted",                           // drop project/local settings
  "--strict-mcp-config",                    // drop all MCP servers
  "--disallowedTools",
  "Bash,PowerShell,Grep,Glob,Edit,Write,NotebookEdit,Task,WebFetch,WebSearch,Skill,ToolSearch,SendMessage,ListAgents,Monitor,CronCreate,CronDelete,CronList",
  "--append-system-prompt", system,
], { cwd: tempDir })
```

Notes:
- `Read` is intentionally **not** in the deny list — the screenshot cannot be seen without it.
- Parse `--output-format json`: the response is an **array** of events; take the object with `type === "result"` and read its `.result` string. Then extract the JSON object from that string (the model may wrap it in prose or a fenced block — strip fences, then take the outermost `{...}`).
- Never pass the goal, history, or anything else as a file in the temp dir; it all goes in the prompt text.
- Set a timeout (60s) and kill the child on expiry; surface it as an error, never a silent empty decision.

**Other CLIs:** implement `claude` first and verify it. Add `codex`/`gemini` only after, behind the same interface, each with its own containment flags — do not assume the flags transfer. If a CLI cannot be constrained, do not ship a backend for it.

## 6. Boundary tests to add

In `tests/boundary.test.ts` (these are the point of the exercise):

1. The `claude` argv built by `cli.ts` includes `--restricted`, `--strict-mcp-config`, and a `--disallowedTools` value containing at least `Bash`, `Grep`, `Glob`, `Write`, `Task`, `WebFetch`.
2. The argv does **not** use `--allowedTools` for containment (finding §2).
3. The temp dir handed to the subprocess contains exactly one entry, `screen.png`.
4. `src/brains/cli.ts` never reads `process.cwd()` of the host project or interpolates a repo path into the prompt.

These must be unit-testable without spawning anything: export the argv builder and the dir-preparation function separately from the spawn.

## 7. Verification

```bash
npm run typecheck      # must be clean, tests included
npm test               # 26 existing tests must still pass
npx tsx tests/fixtures/probe.ts    # unchanged output
```

Then a real run with no API key set:

```bash
npx tsx src/cli.ts run --url <fixture> --headless --brain claude "Create my first project"
```

## 8. Out of scope — do not do these

- Do not modify `src/perception.ts`, `src/result.ts`, `src/runner.ts`, `src/report.ts`, or the seven fixtures. They are complete and tested.
- Do not change the `UserAction` union or `Observation` in `src/types.ts`.
- Do not add a caching layer, a retry-with-backoff framework, or a model-router. One timeout and one clear error is enough.
- Do not "improve" the agent's system prompt while you are in there.

---

## Appendix — why not just run UserZero inside a Claude Code session?

Tempting, and it needs no subprocess at all. But the session that implemented the feature already has the codebase in context, and spec §2 is explicit that this is the thing UserZero exists to avoid: *"The same agent that implemented a feature is poorly positioned to independently verify it."*

An in-session skill would produce a verifier that knows which button matters and what success looks like — the exact failure the product is sold against. A subprocess with stripped tools and an isolated cwd is the cheapest thing that is still honest.
