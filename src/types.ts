/**
 * The UserZero contract.
 *
 * The single most important property of this file is the perception boundary
 * (spec §5.1): what the acting User Agent may see is exactly `Observation`,
 * and nothing else. Privileged browser telemetry lives in `BrowserEvidence`,
 * which the agent layer must never import or receive. This is enforced
 * structurally — the agent is a pure function of `Observation` and has no
 * browser handle — not by prompt instruction.
 */

// ---------------------------------------------------------------------------
// Perception — everything the User Agent is allowed to see (§7)
// ---------------------------------------------------------------------------

/** A control the user can plausibly see and interact with. */
export interface VisibleElement {
  /** Stable per-observation handle, e.g. "@e7". The only way the agent can
   *  refer to an element. Selectors and testids never cross this boundary. */
  id: string;
  role: string;
  /** Accessible name as a sighted user would read it. */
  name: string;
  /** Current visible value, for inputs. */
  value?: string;
  disabled?: boolean;
  checked?: boolean;
}

export interface ViewportState {
  width: number;
  height: number;
  scrollY: number;
  /** Full scrollable height, so the agent can tell there is more below. */
  pageHeight: number;
}

/** The complete, and only, input to the User Agent's decision. */
export interface Observation {
  screenshot: Buffer;
  /** Rendered text a user could read, visibility-filtered. */
  visibleText: string;
  visibleElements: VisibleElement[];
  viewport: ViewportState;
  previousAction?: UserAction;
  /** What visibly changed after the previous action, in user terms. */
  previousVisibleResult?: string;
  budget: { actionsUsed: number; actionsRemaining: number; secondsRemaining: number };
}

// ---------------------------------------------------------------------------
// Action — the small, deliberately non-general vocabulary (§7)
// ---------------------------------------------------------------------------

export type UserAction =
  | { action: "click"; target: string; reason: string }
  | { action: "type"; target: string; text: string; reason: string }
  | { action: "press_key"; key: string; reason: string }
  | { action: "scroll"; direction: "up" | "down"; reason: string }
  | { action: "select"; target: string; option: string; reason: string }
  | { action: "wait"; reason: string }
  | { action: "navigate_back"; reason: string }
  | {
      action: "finish";
      /** The agent's own read of whether the goal was met, from visible evidence only. */
      outcome: "succeeded" | "failed" | "stuck" | "blocked";
      /** Visible evidence supporting `outcome`. Required for a PASS (§5.2). */
      evidence: string[];
      reason: string;
    };

export type ActionName = UserAction["action"];

// ---------------------------------------------------------------------------
// Privileged side — never reaches the User Agent (§11)
// ---------------------------------------------------------------------------

export type EvidenceType =
  | "http_failure"
  | "console_error"
  | "page_error"
  | "navigation";

export interface BrowserEvidence {
  timestamp: number;
  type: EvidenceType;
  /** Human-readable one-liner for the report, e.g. "POST /api/projects -> 422". */
  summary: string;
  detail: Record<string, unknown>;
}

// ---------------------------------------------------------------------------
// Result (§10, §14)
// ---------------------------------------------------------------------------

export type RunStatus =
  | "PASS"
  | "PASS_WITH_FRICTION"
  | "FAIL"
  | "STALLED"
  | "BLOCKED"
  | "INCONCLUSIVE";

/** One executed step, as it appears in the journey and the trace. */
export interface StepRecord {
  step: number;
  timestamp: string;
  action: UserAction;
  /** Resolved from the element id at execution time, for human reading only. */
  targetLabel?: string;
  visibleResult: string;
  screenshot?: string;
  /** True when Playwright could not carry the action out. */
  executionError?: string;
}

export interface RunResult {
  runId: string;
  goal: string;
  url: string;
  status: RunStatus;
  startedAt: string;
  durationMs: number;
  actions: number;
  /** Visible evidence for success. Must be non-empty when status is PASS (§21.3). */
  successEvidence: string[];
  /** Why the run ended, in user-facing terms. */
  summary: string;
  steps: StepRecord[];
  evidence: BrowserEvidence[];
  screenshots: string[];
}

// ---------------------------------------------------------------------------
// Config (§6)
// ---------------------------------------------------------------------------

import type { BrainKind } from "./brain.js";

export interface Config {
  url: string;
  goal: string;
  browser: { headless: boolean };
  limits: {
    maxActions: number;
    timeoutSeconds: number;
    sameActionRetries: number;
  };
  auth?: { storageState: string };
  model: string;
  brain: BrainKind | "auto";
  outDir: string;
}

