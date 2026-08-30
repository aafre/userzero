# UserZero V0.1 — Product Requirements & Engineering Specification

**Status:** Build specification
**Version:** V0.1
**Working name:** UserZero
**Tagline:** *Your first user is AI.*

---

## 1. Product Summary

UserZero is a local-first developer tool that independently verifies user-facing web application changes from the perspective of a constrained AI user.

Given:

* a local web application URL; and
* a natural-language user goal,

UserZero launches a real Chromium browser and attempts to accomplish the goal using only information available through the rendered user interface.

The acting AI user must not have access to:

* source code;
* Git history or diffs;
* application routes;
* hidden DOM state;
* `data-testid` attributes;
* API responses;
* network requests;
* console output;
* developer explanations;
* coding-agent context.

Separately, UserZero passively records browser telemetry such as failed HTTP requests, console errors and page exceptions.

After the user attempt finishes, UserZero correlates the user-visible experience with technical browser evidence and produces a concise Markdown report plus structured machine-readable artifacts.

### V0.1 answers one question

> **Can an independent AI user accomplish the intended goal through the rendered product interface?**

V0.1 does **not** attempt to determine whether a change has regressed compared with a previous version.

Experience-regression comparison is intentionally deferred until the core independent-user verification loop proves useful and reliable.

---

# 2. Problem

AI coding agents such as Claude Code, Codex and similar tools can implement user-facing features extremely quickly.

The same agent that implemented a feature is poorly positioned to independently verify its usability because it already knows:

* how the feature was implemented;
* which routes exist;
* which controls matter;
* which hidden states indicate success;
* what the intended interaction is.

Traditional automated testing also tends to verify predetermined behaviour rather than independently attempting the intended user outcome.

A feature can therefore be technically implemented while still containing obvious user-facing problems such as:

* a button that appears clickable but produces no feedback;
* validation errors that never reach the screen;
* a workflow whose next action cannot be discovered;
* lost form state;
* an incorrect navigation path;
* backend failures hidden from the user;
* a loading operation with no acknowledgement;
* UI controls that do not produce the expected visible result.

UserZero introduces an **independent perception boundary** between implementation and verification.

---

# 3. Target User

### Initial ICP

A product engineer or technical founder on a small web SaaS team who:

* frequently uses AI coding agents;
* ships frontend/product changes quickly;
* has limited or no dedicated QA capacity;
* runs the application locally during development;
* wants a second independent agent to use the feature after implementation.

### Primary workflow

```text
Developer / coding agent
        │
        │ implements feature
        ▼
Local web application
        │
        │
        ▼
UserZero
        │
        ├── independently attempts user goal
        │
        └── records passive browser evidence
        │
        ▼
Verification report
```

---

# 4. Primary Use Case

A coding agent implements a feature.

The developer then runs:

```bash
npx userzero run \
  --url http://localhost:3000 \
  "Create my first project"
```

UserZero opens Chromium and independently tries to create a project.

Example result:

```text
USERZERO

Goal
Create my first project

Result
FAIL

Journey
✓ Opened dashboard
✓ Found New Project
✓ Entered project name
✗ Create produced no visible result

Observed
After clicking Create, the interface gave no visible feedback.

Technical evidence
POST /api/projects → 422
console.error → ProjectCreateForm.tsx:84

Reproduction
Dashboard → New Project → enter "Demo" → Create
```

The value is not that UserZero knows the implementation is broken.

The value is that:

1. the constrained user discovered the problem independently;
2. the technical recorder explains what happened underneath.

---

# 5. Product Principles

## 5.1 Perception Boundary

The acting User Agent and the technical recorder must be logically isolated.

The User Agent sees only information plausibly available through the rendered application.

The User Agent must never receive browser telemetry, source information or implementation context while deciding what to do.

This is a hard architectural invariant, not merely a prompt instruction.

---

## 5.2 User-visible success

Goal success must be determined from observable UI evidence.

For:

```text
Create my first project
```

valid success evidence might include:

```text
✓ project name becomes visible
✓ project workspace is displayed
✓ creation confirmation appears
```

Invalid success evidence includes:

```text
✗ database row exists
✗ API returned HTTP 201
✗ internal React state contains project ID
✗ URL route exists in source code
```

Technical evidence may corroborate or diagnose the result afterward, but it cannot determine what the User Agent believes happened.

---

## 5.3 Evidence over opinion

V0.1 should favour observable facts over generic UX criticism.

Good:

```text
The user clicked Create twice because the first click produced
no visible acknowledgement for 3.1 seconds.
```

Bad:

```text
The interface feels slightly confusing.
```

---

## 5.4 Bounded autonomy

The agent is autonomous inside a strict execution envelope.

Default limits:

```yaml
max_actions: 15
timeout_seconds: 120
same_action_retries: 2
allow_external_navigation: false
allow_destructive_actions: false
```

The goal is not unrestricted browser exploration.

---

## 5.5 Local first

V0.1 requires no hosted UserZero infrastructure.

Browser execution, telemetry and reports remain local.

LLM calls may use whichever configured model provider is selected by the user.

---

# 6. V0.1 Scope

V0.1 contains exactly four core capabilities.

---

## Capability 1 — Goal-driven execution

### CLI

Required invocation:

```bash
npx userzero run \
  --url http://localhost:3000 \
  "Create my first project"
```

Alternative equivalent syntax may be supported:

```bash
userzero run \
  --url http://localhost:3000 \
  --goal "Create my first project"
```

### Optional configuration

```yaml
# .userzero/config.yaml

url: http://localhost:3000

browser:
  headless: false

limits:
  max_actions: 15
  timeout_seconds: 120
  same_action_retries: 2

auth:
  storage_state: .userzero/auth.json
```

CLI arguments override config values.

Do not implement automatic local-port discovery in V0.1.

---

# 7. Capability 2 — Constrained User Agent

The User Agent receives a compact observation of the current rendered application.

### Allowed information

```text
current goal
current screenshot
visible text
visible accessibility semantics
viewport dimensions
scroll position
visible interaction targets
own previous actions
visible outcome of previous action
remaining action/time budget
```

### Forbidden information

```text
source code
Git diff
Git history
application routes
full hidden DOM
hidden elements
data-testid
network requests
API payloads
console messages
CDP telemetry
database state
framework state
developer comments
coding-agent context
implementation explanation
```

### Perception mechanism

Initial implementation should use:

```text
Screenshot
+
visibility-filtered accessibility representation
+
interaction coordinates
```

Set-of-Marks overlays may be added if experiments show they improve reliability.

SoM is an implementation choice, not a product requirement.

### Agent action schema

Example:

```json
{
  "action": "click",
  "target": "@e7",
  "reason": "This appears to be the primary action for creating a project."
}
```

Supported initial actions should remain small:

```text
click
type
press_key
scroll
select
wait
navigate_back
finish
```

Avoid general-purpose browser scripting.

---

# 8. Goal Interpretation and Success Oracle

Before interaction begins, UserZero converts the supplied goal into observable success criteria.

Example input:

```text
Create my first project
```

Derived expectation:

```yaml
goal: Create my first project

observable_success:
  - evidence exists that a project has been created
  - the newly created project is visible to the user
```

The derived success criteria should remain simple.

They are not persisted as product requirements in V0.1.

The User Agent may finish when it believes sufficient visible evidence demonstrates success.

The final result must include the evidence used.

Example:

```text
PASS

Success evidence:
✓ "Demo Project" appeared in the project list
✓ project workspace opened
```

---

# 9. Capability 3 — Bounded Autonomous Navigation

Each run follows an observation/action loop.

```text
observe
   ↓
reason
   ↓
choose one action
   ↓
execute
   ↓
observe visible result
   ↓
continue / succeed / fail / stall
```

The browser execution layer must be deterministic.

The LLM chooses *what* to do.

Playwright performs *how* the browser action is executed.

### Interaction logging

Each action must record:

```json
{
  "step": 4,
  "timestamp": "...",
  "action": "click",
  "target": "Create project",
  "reason": "This appears to submit the project form.",
  "visible_result": "No visible change"
}
```

### Termination conditions

The run ends when:

```text
goal succeeds
goal visibly fails
agent stalls
external blocker encountered
execution budget reached
environment/runtime fails
```

---

# 10. Result Taxonomy

Every run must terminate with exactly one primary result.

## PASS

The goal was completed and there is sufficient visible evidence.

## PASS_WITH_FRICTION

The goal succeeded but obvious user-facing friction occurred.

Examples:

```text
repeated no-op interaction
unnecessary retry
temporarily missing feedback
recoverable validation issue
obvious wrong-path recovery
```

V0.1 should use this conservatively.

## FAIL

The rendered application visibly prevents completion of the goal.

## STALLED

The AI user cannot identify a reasonable next action within the execution budget.

A STALLED result does not necessarily mean the application is defective.

## BLOCKED

Testing cannot continue because of an external prerequisite.

Examples:

```text
CAPTCHA
external SSO
unavailable third-party service
payment requirement
missing credentials
```

## INCONCLUSIVE

UserZero itself or the environment prevented a trustworthy result.

Examples:

```text
model failure
browser crash
local application disappears
timeout unrelated to application behaviour
telemetry failure
```

Agent incompetence must never automatically be reported as application failure.

---

# 11. Capability 4 — Passive Browser Evidence

A recorder runs alongside the User Agent.

The recorder has privileged browser access but cannot influence User Agent reasoning.

### Capture in V0.1

Record:

```text
HTTP requests with 4xx/5xx responses
uncaught console errors
page exceptions
navigation events
request timestamps
action timestamps
browser crashes
```

### Defer

Do not attempt sophisticated V0.1 analysis of:

```text
layout shifts
Core Web Vitals
generic DOM mutation semantics
long performance traces
memory profiling
rendering diagnostics
```

### Correlation

Technical events should be correlated temporally with user actions.

Example:

```text
14:03:18.431
User clicked "Create"

14:03:18.482
POST /api/projects

14:03:18.611
HTTP 422

14:03:18.614
console.error(...)

14:03:21.431
Still no visible feedback
```

This correlation should initially be deterministic.

A second LLM investigator is not required for V0.1.

A model may optionally summarize collected evidence after the User Agent's verdict has been frozen.

---

# 12. Browser Architecture

Use:

```text
Playwright
+
Chromium
```

Playwright owns:

```text
browser lifecycle
browser context
navigation
input dispatch
screenshots
storageState
viewport
element interaction
```

CDP / Playwright browser events own:

```text
network telemetry
console telemetry
page errors
request timing
navigation telemetry
```

Do not build:

```text
custom browser
custom automation protocol
custom CDP wrapper beyond required adapters
hosted browser infrastructure
```

---

# 13. Runtime Architecture

```text
                    ┌───────────────────┐
                    │       CLI         │
                    └─────────┬─────────┘
                              │
                              ▼
                    ┌───────────────────┐
                    │ Goal Interpreter  │
                    └─────────┬─────────┘
                              │
                              ▼
                    ┌───────────────────┐
                    │  User Agent       │
                    │ isolated context  │
                    └─────────┬─────────┘
                              │
                       User actions only
                              │
                              ▼
                    ┌───────────────────┐
                    │ Playwright        │
                    │ Chromium          │
                    └───────┬───────────┘
                            │
                  ┌─────────┴──────────┐
                  │                    │
                  ▼                    ▼
          Visible observation    Passive recorder
                  │                    │
                  │                 CDP/events
                  │                    │
                  └─────────┬──────────┘
                            │
                       run complete
                            ▼
                    ┌───────────────────┐
                    │ Result Evaluator  │
                    └─────────┬─────────┘
                              │
                              ▼
                    ┌───────────────────┐
                    │ Report Generator  │
                    └───────────────────┘
```

Critical invariant:

```text
Passive recorder → User Agent
```

is never an allowed information path during execution.

---

# 14. Storage

V0.1 should preserve structured run data even though Markdown is the primary human-facing artifact.

```text
.userzero/
├── config.yaml
├── auth.json                 # optional, gitignored
└── runs/
    └── <run-id>/
        ├── result.json
        ├── report.md
        ├── trace.jsonl
        └── screenshots/
```

`.userzero/runs/` should be gitignored by default.

### `result.json`

Contains the normalized result:

```json
{
  "goal": "Create my first project",
  "status": "FAIL",
  "started_at": "...",
  "duration_ms": 28411,
  "actions": 6,
  "success_evidence": [],
  "finding_count": 1
}
```

### `trace.jsonl`

One event per line.

Possible events:

```text
observation
agent_action
visible_result
network_failure
console_error
navigation
page_error
termination
```

This becomes the foundation for future regression comparison.

---

# 15. Markdown Report

Example:

```markdown
# UserZero Run

## Goal

Create my first project.

## Result

FAIL

## Journey

✓ Opened dashboard  
✓ Found "New Project"  
✓ Entered project name  
✗ Create produced no visible result

## What the user experienced

After selecting Create, no confirmation, loading state or
validation message appeared.

The user attempted Create a second time before stopping.

## Technical evidence

At the time of the failed interaction:

- POST /api/projects → 422
- console error from ProjectCreateForm.tsx
- no navigation occurred

## Reproduction

1. Open dashboard
2. Select New Project
3. Enter "Demo"
4. Select Create

## Evidence

- screenshots/004-before-create.png
- screenshots/005-after-create.png
```

Reports should be concise.

Avoid generating generic UX essays.

---

# 16. Authentication

Support existing authenticated browser state using Playwright `storageState`.

Example:

```bash
userzero run \
  --url http://localhost:3000 \
  --storage-state .userzero/auth.json \
  "Create a project"
```

V0.1 does not implement:

```text
credential management
password vault
OAuth orchestration
SSO automation framework
CAPTCHA solving
```

---

# 17. Coding-Agent Integration

The CLI is the product runtime.

Coding-agent integrations should initially be thin instruction layers.

Example Claude/Codex skill behaviour:

```text
After implementing or modifying user-facing behaviour,
invoke UserZero with the intended user outcome.

Do not pass implementation details, file names, routes,
selectors, API details or explanations of how the feature
works to UserZero.
```

Example:

```text
/userzero "Create my first project"
```

may internally execute:

```bash
userzero run "Create my first project"
```

An MCP server is not required for V0.1.

---

# 18. Explicit Non-Goals

V0.1 MUST NOT expand into:

```text
baseline comparison
experience-regression scoring
semantic journey persistence
journey suites
whole-app exploration
automatic journey discovery
multiple personas
parallel synthetic users
test generation
Playwright test generation
self-healing tests
source-code investigation
automatic code fixes
GitHub Actions
PR comments
CI integration
dashboard
hosted SaaS
browser farm
cross-browser testing
mobile testing
production monitoring
visual regression testing
accessibility testing platform
performance testing platform
arbitrary UX scoring
MCP server
Jira integration
enterprise RBAC
```

Any proposed V0.1 feature should be rejected unless it directly improves:

> **the reliability of independently attempting one user goal and reporting useful evidence.**

---

# 19. Suggested Repository Structure

```text
userzero/
├── src/
│   ├── cli/
│   │   └── run.ts
│   ├── browser/
│   │   ├── browser.ts
│   │   ├── perception.ts
│   │   ├── actions.ts
│   │   └── recorder.ts
│   ├── agent/
│   │   ├── user-agent.ts
│   │   ├── goal.ts
│   │   ├── observation.ts
│   │   └── schemas.ts
│   ├── runtime/
│   │   ├── runner.ts
│   │   ├── limits.ts
│   │   └── result.ts
│   ├── report/
│   │   ├── markdown.ts
│   │   └── artifacts.ts
│   └── config/
│       └── config.ts
├── tests/
│   ├── fixtures/
│   ├── unit/
│   └── e2e/
├── examples/
├── package.json
├── tsconfig.json
└── README.md
```

Prefer small components and explicit interfaces.

Avoid premature framework abstractions.

---

# 20. Core Internal Interfaces

The implementation should roughly separate the following concepts.

### Observation

```typescript
interface Observation {
  screenshot: Buffer;
  visibleElements: VisibleElement[];
  viewport: ViewportState;
  previousAction?: UserAction;
  previousVisibleResult?: string;
}
```

### UserAction

```typescript
type UserAction =
  | ClickAction
  | TypeAction
  | KeyAction
  | ScrollAction
  | SelectAction
  | WaitAction
  | BackAction
  | FinishAction;
```

### BrowserEvidence

```typescript
interface BrowserEvidence {
  timestamp: number;
  type:
    | "http_failure"
    | "console_error"
    | "page_error"
    | "navigation";
  payload: unknown;
}
```

### RunResult

```typescript
type RunStatus =
  | "PASS"
  | "PASS_WITH_FRICTION"
  | "FAIL"
  | "STALLED"
  | "BLOCKED"
  | "INCONCLUSIVE";
```

Exact schemas may evolve.

The conceptual separation should not.

---

# 21. Reliability Requirements

UserZero V0.1 must:

1. never expose privileged browser telemetry to the acting User Agent;
2. never use source code to help the User Agent navigate;
3. produce evidence for every PASS;
4. distinguish agent/environment failure from application failure;
5. terminate within configured limits;
6. persist enough structured evidence to reproduce what happened;
7. correlate browser errors with user interactions using timestamps;
8. avoid destructive/external actions by default;
9. support local authenticated applications using storage state;
10. produce the same artifact schema regardless of model provider.

---

# 22. Security and Safety Constraints

Default-deny:

```text
external domains
downloads
file uploads
payments
account deletion
irreversible destructive actions
browser permission prompts
credential submission not explicitly configured
```

A V0.1 run should remain within the specified application origin unless explicitly overridden later.

Secrets must never be written into reports or traces.

Known sensitive request/response headers should be redacted from technical artifacts.

---

# 23. MVP Acceptance Tests

The MVP is not complete because Chromium opens or the model clicks buttons.

It is complete when it demonstrates useful independent verification.

Create controlled fixture applications containing scenarios such as:

### Scenario A — Healthy flow

Goal completes normally.

Expected:

```text
PASS
```

### Scenario B — Hidden backend validation

Button click sends a 422 response but displays no user-visible error.

Expected:

```text
FAIL or PASS_WITH_FRICTION depending on recoverability
technical evidence includes HTTP 422
```

### Scenario C — Dead interaction

CTA appears interactive but nothing happens.

Expected:

```text
FAIL or STALLED
interaction and absence of visible response captured
```

### Scenario D — Recoverable form issue

Invalid input produces a useful visible validation message and user can recover.

Expected:

```text
PASS or PASS_WITH_FRICTION
```

### Scenario E — Agent cannot understand UI

Application technically works but agent cannot identify the next action.

Expected:

```text
STALLED
```

Not:

```text
FAIL
```

### Scenario F — Environment failure

Local server disappears during execution.

Expected:

```text
INCONCLUSIVE
```

### Scenario G — CAPTCHA / third party

Expected:

```text
BLOCKED
```

---

# 24. Initial Quality Bar

Before considering V0.1 validated, test it against approximately 20–30 controlled user-facing scenarios.

Track:

```text
correct final status
false application failures
false passes
goal completion reliability
agent stalls
browser/environment failures
useful findings
runtime
model cost
```

The most important metric is:

> **When UserZero reports a high-confidence application problem, is it usually worth the developer's attention?**

Precision matters more than issue count.

A noisy UserZero has little product value.

---

# 25. First Demo

Use a simple SaaS-style project creation workflow.

### Developer

```text
Implement project creation.
```

Coding agent completes implementation.

Normal implementation-level tests pass.

Then:

```bash
npx userzero run \
  --url http://localhost:3000 \
  "As a new user, create my first project"
```

UserZero navigates independently.

The Create action silently returns HTTP 422.

The UI does not surface the validation problem.

UserZero produces:

```text
Result: FAIL

The Create button accepted the interaction but the
interface provided no confirmation or validation feedback.

The user retried once and could not progress.

Technical evidence:
POST /api/projects → 422
```

That is the V0.1 product demonstration.

---

# 26. Implementation Order

## Phase 1 — Browser skeleton

Build:

```text
CLI
Chromium launch
BrowserContext
screenshots
basic interaction actions
run artifact directory
```

No LLM sophistication.

---

## Phase 2 — User Agent

Implement:

```text
goal input
visible perception
structured action selection
action budget
termination
observable success evidence
```

Get healthy flows working reliably.

---

## Phase 3 — Passive recorder

Add:

```text
HTTP failures
console errors
page errors
navigation events
timestamp correlation
```

Verify recorder information never reaches the User Agent.

---

## Phase 4 — Results and reporting

Implement:

```text
result taxonomy
result.json
trace.jsonl
Markdown report
screenshots
```

---

## Phase 5 — Evaluation

Build fixture cases intentionally containing:

```text
dead click
silent HTTP error
missing validation
lost state
recoverable error
healthy flow
blocked flow
environment failure
```

Measure whether UserZero classifies them correctly.

Do not expand scope until this works.

---

# 27. Definition of Done for V0.1

UserZero V0.1 is complete when all of the following are true:

```text
✓ one command can launch a run
✓ one natural-language goal can be attempted
✓ Chromium is controlled through Playwright
✓ the User Agent receives only permitted perception
✓ observable success is required for PASS
✓ executions are bounded
✓ PASS / PASS_WITH_FRICTION / FAIL / STALLED /
  BLOCKED / INCONCLUSIVE are supported
✓ passive HTTP/console/page-error telemetry is recorded
✓ telemetry does not contaminate the User Agent
✓ browser evidence is correlated to user actions
✓ result.json is produced
✓ trace.jsonl is produced
✓ report.md is produced
✓ screenshots are captured
✓ authenticated storageState is supported
✓ healthy fixture flows pass
✓ deliberately broken fixture flows produce useful evidence
```

Everything else is post-V0.1.

---

# 28. What Comes Next — Only After Validation

If V0.1 repeatedly catches useful problems, evolve UserZero in this order.

### V0.2 — Persistent semantic journeys

```text
Can this user still accomplish this goal?
```

Introduce:

```text
.userzero/journeys/
```

and rerunnable named goals.

### V0.3 — Experience regression

```text
Did the same goal become harder?
```

Introduce:

```text
baseline
candidate
behavioural comparison
action-count delta
recovery delta
feedback-latency delta
state-loss detection
```

This is where the differentiated UserZero thesis becomes strongest.

### V0.4 — PR / CI integration

```text
Automatically verify important journeys after changes.
```

Add:

```text
GitHub Action
PR reporting
repeat runs
confidence thresholds
```

### Later

Only validated demand should justify:

```text
hosted execution
parallel agents
team history
managed baselines
dashboards
enterprise controls
```

---

# 29. Product Hypothesis

The V0.1 build exists to validate this hypothesis:

> **A constrained AI user, isolated from implementation knowledge, can independently exercise a newly changed web feature and surface user-facing failures or friction that are useful enough for developers to run after coding-agent changes.**

If that hypothesis fails, do not build the broader UserZero platform.

If it succeeds, the next hypothesis becomes:

> **The same independent user can compare semantic journeys across versions and reliably detect experience regressions even when functional tests remain green.**

That is the eventual product wedge.

---

# 30. North-Star Constraint

Whenever scope is uncertain, apply this test:

> **Does this make one independent AI user better at verifying one user goal on localhost?**

If not, it is not V0.1.
