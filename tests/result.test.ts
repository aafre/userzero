import { test } from "node:test";
import assert from "node:assert/strict";
import { classify, type Termination } from "../src/result.js";
import type { StepRecord, UserAction } from "../src/types.js";

const finish = (
  outcome: "succeeded" | "failed" | "stuck" | "blocked",
  evidence: string[] = [],
): Termination => ({
  kind: "finished",
  action: { action: "finish", outcome, evidence, reason: "because" },
});

let n = 0;
const step = (action: UserAction, visibleResult: string, extra: Partial<StepRecord> = {}): StepRecord => ({
  step: ++n,
  timestamp: new Date().toISOString(),
  action,
  visibleResult,
  ...extra,
});

const click = (target = "@e1"): UserAction => ({ action: "click", target, reason: "r" });

test("success with visible evidence passes", () => {
  const r = classify(finish("succeeded", ['"Demo" appeared in the list']), [
    step(click(), "New text appeared"),
  ]);
  assert.equal(r.status, "PASS");
  assert.deepEqual(r.successEvidence, ['"Demo" appeared in the list']);
});

test("success without evidence is never a PASS", () => {
  const r = classify(finish("succeeded", []), [step(click(), "New text appeared")]);
  assert.equal(r.status, "INCONCLUSIVE");
  assert.equal(r.successEvidence.length, 0);
});

test("repeated dead interactions downgrade a pass to friction", () => {
  const r = classify(finish("succeeded", ["project visible"]), [
    step(click("@e1"), "No visible change"),
    step(click("@e2"), "No visible change"),
    step(click("@e3"), "New text appeared"),
  ]);
  assert.equal(r.status, "PASS_WITH_FRICTION");
  assert.deepEqual(r.successEvidence, ["project visible"]);
});

test("a single unresponsive click is not enough for friction", () => {
  const r = classify(finish("succeeded", ["project visible"]), [
    step(click("@e1"), "No visible change"),
    step(click("@e2"), "New text appeared"),
  ]);
  assert.equal(r.status, "PASS");
});

test("scrolling that changes nothing is not friction", () => {
  const scroll: UserAction = { action: "scroll", direction: "down", reason: "r" };
  const r = classify(finish("succeeded", ["project visible"]), [
    step(scroll, "No visible change"),
    step(scroll, "No visible change"),
    step(click(), "New text appeared"),
  ]);
  assert.equal(r.status, "PASS");
});

test("outcomes map to their statuses", () => {
  assert.equal(classify(finish("failed"), []).status, "FAIL");
  assert.equal(classify(finish("stuck"), []).status, "STALLED");
  assert.equal(classify(finish("blocked"), []).status, "BLOCKED");
});

test("exhausting the budget stalls, it does not fail the application", () => {
  assert.equal(classify({ kind: "budget_exhausted" }, []).status, "STALLED");
  assert.equal(classify({ kind: "timeout" }, []).status, "STALLED");
});

test("harness failure is inconclusive, never the application's fault", () => {
  const r = classify({ kind: "harness_failure", detail: "browser crashed" }, []);
  assert.equal(r.status, "INCONCLUSIVE");
  assert.match(r.summary, /browser crashed/);
});
