# UserZero

**Your first user is AI.**

UserZero independently verifies user-facing web changes by attempting a goal through the rendered interface, with no access to your code.

The agent that implemented a feature is poorly placed to judge whether it is usable — it already knows which button matters and what success looks like. UserZero introduces a perception boundary between implementation and verification: a constrained AI user that can see only the screen, and a passive recorder that watches the browser underneath.

```bash
npx userzero run --url http://localhost:3000 "Create my first project"
```

```text
Goal    Create my first project
Result  FAIL

Journey
✓ Opened dashboard
✓ Found "New Project"
✓ Entered project name
✗ Create produced no visible result

Technical evidence
POST /api/projects → 422
console error from ProjectCreateForm.tsx
```

The value is not that UserZero knows the code is broken. It is that the user discovered the problem independently, and the recorder explains what happened underneath.

## Install

```bash
npm install
npx playwright install chromium
export ANTHROPIC_API_KEY=sk-ant-...
```

## Use

```bash
userzero run --url http://localhost:3000 "Create my first project"
userzero run --url http://localhost:3000 --goal "Invite a teammate" --headless
```

| Flag | Default | |
|---|---|---|
| `--url` | — | the running application (required) |
| `--goal` | — | the outcome to attempt; may be positional |
| `--headless` | off | run without a visible window |
| `--max-actions` | 15 | action budget |
| `--timeout` | 120 | seconds |
| `--config` | `.userzero/config.yaml` | |

Optional `.userzero/config.yaml`, overridden by CLI flags:

```yaml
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

For an authenticated app, save a Playwright `storageState` to `.userzero/auth.json`.

## Results

| Status | Meaning | Exit |
|---|---|---|
| `PASS` | goal reached, with visible evidence | 0 |
| `PASS_WITH_FRICTION` | reached, but the user hit friction | 0 |
| `FAIL` | the interface visibly prevented completion | 1 |
| `STALLED` | no reasonable next action was found | 1 |
| `BLOCKED` | an external prerequisite (CAPTCHA, SSO, payment) | 2 |
| `INCONCLUSIVE` | UserZero or the environment failed | 2 |

Two rules the taxonomy exists to protect: a `PASS` requires evidence the user could point at on screen, and UserZero's own failures are never reported as your application's.

Each run writes `.userzero/runs/<id>/` containing `report.md`, `result.json`, `trace.jsonl` and screenshots.

## The perception boundary

The acting user receives a screenshot, the visible text, the controls it can see, and its own history. It never receives source, routes, `data-testid`, network traffic, console output or hidden DOM — and the passive recorder's evidence never reaches it during execution. Evidence is correlated with the user's actions only after the verdict is frozen.

This is structural, not a prompt instruction: the agent has no browser handle, and `tests/boundary.test.ts` fails if anyone gives it one.

## Development

```bash
npm run typecheck
npm test
npx tsx tests/fixtures/probe.ts    # what the user sees in each fixture
```

`tests/fixtures/` holds seven controlled applications covering the acceptance scenarios — a healthy flow, hidden backend validation, a dead interaction, a recoverable form, an inscrutable UI, an environment failure and a third-party block. Scenarios A–D deliberately present an identical initial screen; only behaviour distinguishes them.

## Scope

V0.1 answers one question: *can an independent AI user accomplish the goal through the rendered interface?* It does not compare against a previous version. Experience-regression is deferred until this loop proves reliable.
