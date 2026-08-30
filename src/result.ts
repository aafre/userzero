/**
 * Result classification (spec §10).
 *
 * One run terminates with exactly one status. The rule that shapes everything
 * here: agent or environment failure must never be reported as application
 * failure (§10, §21.4), and a PASS without visible evidence is not a PASS (§21.3).
 */

import type { RunStatus, StepRecord, UserAction } from "./types.js";

/** How the loop stopped, from the runner's point of view. */
export type Termination =
  | { kind: "finished"; action: Extract<UserAction, { action: "finish" }> }
  | { kind: "budget_exhausted" }
  | { kind: "timeout" }
  /** UserZero itself broke: model unavailable, browser crashed, app vanished. */
  | { kind: "harness_failure"; detail: string };

export interface Classification {
  status: RunStatus;
  successEvidence: string[];
  summary: string;
}

const NO_CHANGE = "No visible change";

export function classify(termination: Termination, steps: StepRecord[]): Classification {
  switch (termination.kind) {
    case "harness_failure":
      return {
        status: "INCONCLUSIVE",
        successEvidence: [],
        summary: `The run could not be completed reliably: ${termination.detail}`,
      };

    case "timeout":
      return {
        status: "STALLED",
        successEvidence: [],
        summary: "The run reached its time limit before the user finished the goal.",
      };

    case "budget_exhausted":
      return {
        status: "STALLED",
        successEvidence: [],
        summary: `The user ran out of actions after ${steps.length} attempts without reaching the goal.`,
      };

    case "finished": {
      const { outcome, evidence, reason } = termination.action;

      if (outcome === "succeeded") {
        // §21.3 — no visible evidence, no PASS. The agent claimed success it
        // cannot point at, which is a fault in the run, not in the application.
        if (evidence.length === 0) {
          return {
            status: "INCONCLUSIVE",
            successEvidence: [],
            summary:
              "The user reported success but could not point to anything on screen that showed it, so the result cannot be trusted.",
          };
        }
        const friction = detectFriction(steps);
        return friction
          ? {
              status: "PASS_WITH_FRICTION",
              successEvidence: evidence,
              summary: `The goal was reached, but not smoothly: ${friction}`,
            }
          : { status: "PASS", successEvidence: evidence, summary: reason };
      }

      if (outcome === "failed") {
        return { status: "FAIL", successEvidence: [], summary: reason };
      }
      if (outcome === "blocked") {
        return { status: "BLOCKED", successEvidence: [], summary: reason };
      }
      return { status: "STALLED", successEvidence: [], summary: reason };
    }
  }
}

/**
 * Friction is reported conservatively (§10): only signals a real user would
 * have felt. Returns a short description, or null when the run was clean.
 */
function detectFriction(steps: StepRecord[]): string | null {
  const deadInteractions = steps.filter(
    (s) => isInteractive(s.action) && s.visibleResult === NO_CHANGE,
  ).length;
  if (deadInteractions >= 2) {
    return `${deadInteractions} interactions produced no visible response`;
  }

  if (steps.some((s) => s.executionError)) {
    return "an element the user tried to use could not be interacted with";
  }

  const repeated = findRepeat(steps);
  if (repeated) return `the user had to repeat "${repeated}" before it took effect`;

  return null;
}

/** An action the user would expect a response to. Scrolling and waiting are not. */
function isInteractive(a: UserAction): boolean {
  return a.action === "click" || a.action === "type" || a.action === "select" || a.action === "press_key";
}

/** The same interactive action taken twice in a row on the same target. */
function findRepeat(steps: StepRecord[]): string | null {
  for (let i = 1; i < steps.length; i++) {
    const prev = steps[i - 1];
    const cur = steps[i];
    if (!prev || !cur) continue;
    if (!isInteractive(cur.action)) continue;
    if (signature(prev.action) === signature(cur.action)) {
      return cur.targetLabel ?? cur.action.action;
    }
  }
  return null;
}

function signature(a: UserAction): string {
  return JSON.stringify(a, (k, v) => (k === "reason" ? undefined : v));
}
