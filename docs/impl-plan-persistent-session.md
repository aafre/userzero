# Implementation plan — one model session per journey

**Goal:** `decide()` runs against a single long-lived constrained Claude process for the whole journey, instead of a fresh subprocess per decision.

**Why:** not cost. The measured saving is real but modest (§2). The reason is *continuity of experience* — the acting user remembers what it just did and can reason about what **changed**, which is most of what a human tester actually does.

**Status:** the risky assumptions have been measured on this machine (§2). Treat them as established, do not re-derive. Prerequisite work — allowlist containment, shell-free spawn, `--json-schema`, injected backend — is already landed (see `impl-plan-cli-backends.md` §2.1).

---

## 1. The invariant this must not break

Unchanged from `impl-plan-cli-backends.md` §1: the acting user sees only what is on screen.

A long-lived process makes one new thing possible and one new thing dangerous.

Possible: the process reports its **actual** tool roster at startup, so containment can be *verified* rather than merely requested (§3, finding 4). Take that win — it is the strongest boundary guarantee in the codebase.

Dangerous: a process that survives across steps also survives across *screens*. Its cwd is a directory whose `screen.png` is being overwritten underneath it. Writes must never overlap a turn (§5).

---

## 2. What has already been proven (do not re-test)

A single constrained process served two decisions across two different screens, containment intact on both turns.

| | cost | cumulative | cache read |
|---|---|---|---|
| turn 1 (cold) | $0.0153 | $0.0153 | 1,337 |
| turn 2 (same process) | **$0.0128** | $0.0281 | 5,903 |

**~16% cheaper per marginal decision.** That is the smaller half of the case. The larger half: unprompted, turn 2 said *"the 'Create project' button is now greyed out/disabled"* and *"a new panel appeared reading 'Continue with Acme Identity'"*. It **diffed the screens**. A cold process cannot do that.

Four findings that shape the design:

| Finding | Evidence | Consequence |
|---|---|---|
| Multi-turn `--input-format stream-json` works with every containment flag still set | 2 results, one process, `exit=0` | The design is available |
| `--verbose` is **mandatory** with `--output-format stream-json` under `--print` | `Error: When using --print, --output-format=stream-json requires --verbose` | Pass it. Its extra events are ignored by the reader |
| The `system`/`init` event reports the real roster **before any model turn** | `tools=["Read","StructuredOutput"] cwd=<temp> mcp_servers=[]` | Verify containment at runtime; abort if it differs |
| `structured_output` is present on the `result` event of **every** turn | both turns | The per-turn contract is unchanged from the one-shot backend |

---

## 3. The critique of the proposal, and what changes because of it

The proposal was: build a UserZero-owned `JourneyMemory`, and on process death reconstruct the user from it once before giving up. The failure taxonomy (integrity vs runtime) is right and is adopted as written. Three corrections:

### 3.1 Journey memory already exists — do not build it

`renderPrompt` (`src/agent.ts:136`) already sends, on **every** `decide()` call:

- the goal
- the derived success criteria
- `What you have done so far:` — the **entire** `StepRecord[]`, each as `action (targetLabel) -> visibleResult`
- `After your last action:` — `previousVisibleResult`
- the full current observation: visible text, every control with role/name/value/disabled/checked, scroll position, remaining budget

That is exactly the proposed `JourneyMemory`, it is already observable-only, and `tests/boundary.test.ts` already guards it structurally. `steps: StepRecord[]` in `src/runner.ts` **is** the store.

So do not add a `JourneyMemory` type, a reconstruction prefix, or a summariser. **Reconstruction after a crash is: spawn a new process and send the next prompt.** It already carries the whole history. The recovery path is a restart counter and nothing else.

> Be honest about what reconstruction loses: the restarted session has the textual history but not the *earlier screenshots*. It keeps what it did; it loses what those screens looked like. That is precisely why the restart is recorded (§4.3) rather than being invisible.

### 3.2 The continuity test cannot live in `npm test`

The proposed behavioural assertion — a persistent user preferentially engages the newly revealed control instead of rediscovering the page — is the right thing to measure and the wrong thing to put in the default suite. It is non-deterministic, needs the network, and costs money per run. `npm test` is currently hermetic and finishes in under three seconds; keep it that way.

Split it:

- **Deterministic, in `npm test`:** the *mechanism*. Same process across two `decide()` calls; a new process after the old one dies; exactly one restart per journey; `close()` kills the child and removes the directory. All of this is testable with a fake child — no CLI, no network, no cost.
- **Opt-in, not in `npm test`:** the *behaviour*. A script beside `tests/fixtures/probe.ts` (same precedent: a real thing you run deliberately), asserting the continuity claim against a live model. Document the expected outcome; do not gate CI on a model's word choice.

### 3.3 Restart budget is per journey, not per step

"Restart once" must be a counter that lives as long as the run. Once per *step* would let a persistently broken CLI restart on every step and turn a hard failure into a slow one.

---

## 4. Design

### 4.1 Shape

`criteria()` stays a one-shot process, unchanged. This is not a wart: `--json-schema` and `--tools` are **launch flags**, so one process serves exactly one schema and one roster. `criteria()` needs a different schema and zero tools, runs once per journey, and is test orchestration rather than user cognition. Leave it alone.

`decide()` gets the session. `DecisionSchema` is constant, so a schema fixed at launch is not a constraint.

Do **not** refactor `Brain` into `startUser()`/`UserSession`. The optional `close()` already on the interface is sufficient. Revisit only when a second backend makes it awkward.

### 4.2 Session lifecycle

```
first decide()          spawn, read init event, VERIFY ROSTER, then send turn
subsequent decide()     write screen.png, send turn, await that turn's result
close()                 kill child, remove temp dir      (idempotent)
```

Launch argv is today's `buildClaudeArgs` plus `--input-format stream-json`, with `--output-format` changed to `stream-json`, and `--verbose` added.

Per turn, on stdin:

```json
{"type":"user","message":{"role":"user","content":[{"type":"text","text":"<renderPrompt output>"}]}}
```

Read stdout as NDJSON. **Buffer across chunk boundaries** — a JSON object is routinely split across `data` events. Ignore every event whose `type` is not `result`; take `structured_output` from the one that is, with the same `is_error` / `subtype` / missing-field handling `parseClaudeOutput` already implements.

One turn is in flight at a time (`decide()` is awaited by the runner), so `screen.png` is only ever written between turns. Keep it that way; do not pipeline.

### 4.3 Failure taxonomy

Adopted from the proposal, made concrete.

**Integrity failure — stop the run immediately, never restart.** These mean the boundary cannot be trusted, and a retry would only produce an untrustworthy result faster.

- `claude` not resolvable, or version `< 2.1.248`
- the `init` event's `tools` is not exactly the roster we asked for
- the `init` event's `cwd` is not the temp dir we created
- the `init` event's `mcp_servers` is non-empty
- no `init` event before the first turn's result

The first two of these already fail before the browser launches. The rest are new and should surface as a distinct error type so the runner cannot accidentally treat them as recoverable.

**Runtime failure — restart once, then INCONCLUSIVE.**

- child exits non-zero mid-journey
- turn timeout (60s)
- stdin `EPIPE`
- a `result` event with `is_error`, a non-success `subtype`, or no `structured_output`

On restart: record it, spawn again, re-verify the roster (a restarted process is a new process and gets the same integrity gate), and re-send the same turn. The prompt already carries the full history.

Record with the existing trace API — no new types, no report changes:

```ts
appendTrace(dir, { type: "brain_session_restarted", step, timestamp: Date.now(), reason });
```

and one line to stderr. Do **not** put it in the journey narrative: a model restart is UserZero infrastructure, not something the user experienced.

### 4.4 Temp directory lifetime

Now per journey, not per call. Created on first `decide()`, holds exactly one file, `screen.png`, overwritten in place each turn. Removed in `close()`. `close()` must also run when the run fails — wire it into the runner's existing `finally`, which is currently the only place that can leak a child process.

---

## 5. Files

| File | Action |
|---|---|
| `src/brains/cli.ts` | **modify** — session lifecycle, stream-json reader, init verification, restart |
| `src/runner.ts` | **modify** — `await brain.close()` in the existing `finally`; trace the restart |
| `src/errors.ts` | **modify** — add `ContainmentError` (integrity failures; never recoverable) |
| `tests/boundary.test.ts` | **modify** — init-event verification assertions |
| `tests/brain.test.ts` | **modify** — session mechanism against a fake child |
| `tests/fixtures/continuity.ts` | **new** — opt-in live continuity probe |

Keep `buildClaudeArgs` a pure function and keep the stream reader separate from the spawn, so everything above is unit-testable without a subprocess.

---

## 6. Tests

Deterministic, in `npm test`:

1. Two `decide()` calls use the same child; the child is spawned once.
2. A child that exits mid-journey is replaced exactly once; a second death gives `AgentUnavailableError`.
3. The restart counter is per journey — a second step does not refresh the budget.
4. An `init` event whose `tools` is `["Read","Bash"]` aborts with the integrity error and does **not** restart.
5. Likewise for a `cwd` outside the temp dir, and for non-empty `mcp_servers`.
6. The NDJSON reader reassembles a `result` event split across three chunks, and ignores `assistant`/`system` events.
7. `close()` kills the child and removes the directory, and is safe to call twice.
8. Across three turns the temp dir still contains exactly one entry, `screen.png`.
9. Launch argv contains `--input-format stream-json`, `--output-format stream-json` and `--verbose`.

Opt-in, `npx tsx tests/fixtures/continuity.ts`:

10. Screen A offers `Create project`; after the click, screen B disables it and reveals `Continue with Acme Identity`. Assert the second decision engages the newly revealed control rather than re-deriving the page from scratch. Print the reasoning for a human to read. This is the regression test for the feature's actual product value — and the reason it is not in CI.

---

## 7. Verification

```bash
npm run typecheck
npm test                              # 43 existing + the new deterministic ones
npm run build
npx tsx tests/fixtures/probe.ts       # unchanged output
npx tsx tests/fixtures/continuity.ts  # the behavioural claim
```

Then, with no API key:

```bash
env -u ANTHROPIC_API_KEY npx tsx src/cli.ts run --url <fixture> --headless --brain claude "Create my first project"
```

Fixture `a` must still PASS. Then confirm from `trace.jsonl` that one journey spawned **one** decide-session, not one per step — that is the whole point, and the run passing does not by itself prove it.

---

## 8. Out of scope — do not do these

- No `JourneyMemory` type, reconstruction prefix, summariser, vector store, checkpoint file or event-sourcing layer. §3.1 — the history is already in the prompt.
- No `startUser()`/`UserSession` refactor of `Brain`. §4.1.
- No unlimited retry, no backoff, no silent recovery loop. One restart, recorded.
- Do not move `criteria()` onto the session. Different schema, different roster, once per run.
- Do not add a second CLI backend.
- Do not change `renderPrompt`, the `UserAction` union, `Observation`, `src/perception.ts`, `src/result.ts` or `src/report.ts`.

---

## Appendix — why verifying the roster matters more than requesting it

Every containment guarantee in this codebase is currently a *request*: we pass `--tools Read` and trust the flag means what the help text says. That was verified by hand against 2.1.251, and `tests/boundary.test.ts` asserts we still pass the flag — but no test can tell whether a future Claude Code release changed what the flag does.

The `init` event closes that gap. The process states its own roster, cwd and MCP servers before it does any work, and UserZero can refuse to proceed if any of it is wrong. That converts the perception boundary from a claim about our argv into a check against the subprocess's own report of itself — the difference between "we asked for containment" and "containment was confirmed".

It costs one comparison and it is the strongest argument for landing this change.
