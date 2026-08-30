/**
 * Markdown report rendering (spec §15).
 *
 * `correlate` is deterministic and LLM-free (§11): it ties each step to the
 * evidence captured between that step's timestamp and the next step's, with
 * a short tail window for the final step. `renderReport` is the only place
 * that turns evidence into prose, and it stays out of every section except
 * "Technical evidence" — everywhere else is described in user language.
 */

import type { BrowserEvidence, RunResult, RunStatus, StepRecord, UserAction } from "./types.js";

export interface CorrelatedStep {
  step: StepRecord;
  evidence: BrowserEvidence[];
}

const FAILING_STATUSES: RunStatus[] = ["FAIL", "STALLED", "BLOCKED"];

export function correlate(steps: StepRecord[], evidence: BrowserEvidence[]): CorrelatedStep[] {
  return steps.map((step, i) => {
    const start = Date.parse(step.timestamp);
    const next = steps[i + 1];
    const end = next ? Date.parse(next.timestamp) : start + 1500;
    return {
      step,
      evidence: evidence.filter((e) => e.timestamp >= start && e.timestamp < end),
    };
  });
}

/** User-language description of a step. Never element handles or selectors. */
function describeStep(s: StepRecord): string {
  const a = s.action;
  switch (a.action) {
    case "click":
      return `Selected "${s.targetLabel ?? "the control"}"`;
    case "type":
      return `Entered ${s.targetLabel ?? "text"}`;
    case "select":
      return `Chose "${a.option}" for ${s.targetLabel ?? "the control"}`;
    case "press_key":
      return `Pressed "${a.key}"`;
    case "scroll":
      return `Scrolled ${a.direction}`;
    case "wait":
      return "Waited";
    case "navigate_back":
      return "Went back";
    case "finish":
      return a.outcome === "succeeded" ? "Confirmed the goal was reached" : "Stopped";
    default:
      return (a as UserAction).action;
  }
}

function journeyLines(result: RunResult): string[] {
  const failing = FAILING_STATUSES.includes(result.status);
  return result.steps.map((s, i) => {
    const isLast = i === result.steps.length - 1;
    const desc = describeStep(s);
    if (isLast && failing) return `✗ ${desc} — ${s.visibleResult}`;
    return `✓ ${desc}`;
  });
}

function reproductionLines(steps: StepRecord[]): string[] {
  return steps
    .filter((s) => s.action.action !== "finish")
    .map((s, i) => `${i + 1}. ${describeStep(s)}`);
}

/** Returns the section's body lines, or null when it should be omitted. */
function technicalEvidenceLines(result: RunResult, correlated: CorrelatedStep[]): string[] | null {
  if (result.evidence.length === 0) return null;

  const last = correlated[correlated.length - 1];
  const relevant = last && last.evidence.length > 0 ? last.evidence : result.evidence;
  const header = FAILING_STATUSES.includes(result.status)
    ? "At the time of the failed interaction:"
    : "During the run:";
  return [header, "", ...relevant.map((e) => `- ${e.summary}`)];
}

export function renderReport(result: RunResult): string {
  const correlated = correlate(result.steps, result.evidence);
  const lines: string[] = [];

  lines.push("# UserZero Run", "");
  lines.push("## Goal", "", result.goal, "");
  lines.push("## Result", "", result.status, "");
  lines.push("## Journey", "", ...journeyLines(result), "");
  lines.push("## What the user experienced", "", result.summary, "");

  const tech = technicalEvidenceLines(result, correlated);
  if (tech) lines.push("## Technical evidence", "", ...tech, "");

  lines.push("## Reproduction", "", ...reproductionLines(result.steps), "");
  lines.push("## Evidence", "", ...result.screenshots.map((s) => `- ${s}`), "");

  return lines.join("\n").trimEnd() + "\n";
}
