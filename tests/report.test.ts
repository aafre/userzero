import { test } from "node:test";
import assert from "node:assert/strict";
import { correlate, renderReport } from "../src/report.js";
import type { BrowserEvidence, RunResult, StepRecord, UserAction } from "../src/types.js";

const T0 = Date.parse("2024-01-01T00:00:00.000Z");
const iso = (ms: number) => new Date(ms).toISOString();

let n = 0;
function step(action: UserAction, visibleResult: string, atMs: number, extra: Partial<StepRecord> = {}): StepRecord {
  return { step: ++n, timestamp: iso(atMs), action, visibleResult, ...extra };
}

const click = (target: string): UserAction => ({ action: "click", target, reason: "r" });
const typeText = (target: string, text: string): UserAction => ({ action: "type", target, text, reason: "r" });

function baseSteps(): StepRecord[] {
  return [
    step(click("@e1"), "Form appeared", T0, { targetLabel: "New Project" }),
    step(typeText("@e2", "Demo"), "Text entered", T0 + 1000, { targetLabel: "Project name" }),
    step(click("@e3"), "No visible change", T0 + 2000, { targetLabel: "Create" }),
  ];
}

function makeResult(overrides: Partial<RunResult> = {}): RunResult {
  return {
    runId: "run-1",
    goal: "Create my first project",
    url: "https://example.com",
    status: "FAIL",
    startedAt: iso(T0),
    durationMs: 3000,
    actions: 3,
    successEvidence: [],
    summary: "Create produced no visible confirmation.",
    steps: baseSteps(),
    evidence: [],
    screenshots: ["screenshots/001-x.png"],
    ...overrides,
  };
}

test("correlate attaches evidence to the step it followed, not an earlier one", () => {
  const steps = baseSteps();
  const httpFailure: BrowserEvidence = {
    timestamp: T0 + 1500,
    type: "http_failure",
    summary: "POST /api/projects → 422",
    detail: {},
  };
  const correlated = correlate(steps, [httpFailure]);
  assert.deepEqual(correlated[0]?.evidence, []);
  assert.deepEqual(correlated[1]?.evidence, [httpFailure]);
  assert.deepEqual(correlated[2]?.evidence, []);
});

test("a FAIL report shows the failing journey line and technical evidence", () => {
  const evidence: BrowserEvidence = {
    timestamp: T0 + 2100,
    type: "http_failure",
    summary: "POST /api/projects → 422",
    detail: {},
  };
  const report = renderReport(makeResult({ evidence: [evidence] }));
  assert.match(report, /✗ Selected "Create" — No visible change/);
  assert.match(report, /## Technical evidence/);
  assert.match(report, /POST \/api\/projects → 422/);
});

test("a report with no evidence omits the technical evidence section", () => {
  const report = renderReport(makeResult({ evidence: [] }));
  assert.doesNotMatch(report, /## Technical evidence/);
});

test("an authorization header value never reaches the rendered report", () => {
  const secret = "Bearer super-secret-token-xyz";
  const evidence: BrowserEvidence = {
    timestamp: T0 + 2100,
    type: "http_failure",
    summary: "POST /api/projects → 401",
    detail: { headers: { authorization: secret } },
  };
  const report = renderReport(makeResult({ evidence: [evidence] }));
  assert.ok(!report.includes(secret));
});
