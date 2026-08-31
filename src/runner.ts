/**
 * The run loop (spec §9, §13).
 *
 * This is the one place that touches both sides of the perception boundary, so
 * it is the one place that can break it. The rule it enforces: the Recorder's
 * evidence is collected and set aside, and only re-enters the picture after the
 * User Agent's verdict has been frozen. Nothing from `recorder` is ever passed
 * into `agent.decide`.
 */

import { randomUUID } from "node:crypto";
import { launch } from "./browser.js";
import { Perception } from "./perception.js";
import { execute, describeVisibleChange } from "./actions.js";
import { Recorder } from "./recorder.js";
import { UserAgent, AgentUnavailableError } from "./agent.js";
import { createBrain, type Brain } from "./brain.js";
import { ContainmentError } from "./errors.js";
import { classify, type Termination } from "./result.js";
import { correlate, renderReport } from "./report.js";
import { createRunDir, writeScreenshot, appendTrace, writeResult } from "./artifacts.js";
import type { Config, Observation, RunResult, StepRecord, UserAction } from "./types.js";

export async function run(config: Config): Promise<RunResult> {
  const runId = `${new Date().toISOString().replace(/[:.]/g, "-")}-${randomUUID().slice(0, 8)}`;
  const startedAt = new Date();
  const deadline = startedAt.getTime() + config.limits.timeoutSeconds * 1000;

  const dir = await createRunDir(config.outDir, runId);
  const steps: StepRecord[] = [];
  const screenshots: string[] = [];

  let termination: Termination = { kind: "harness_failure", detail: "the run did not start" };
  let session: Awaited<ReturnType<typeof launch>> | undefined;
  let recorder: Recorder | undefined;
  let brain: Brain | undefined;

  try {
    session = await launch(config);
    const page = session.page;

    // Privileged side. Started immediately so evidence brackets every action,
    // and never read until the verdict is frozen below.
    recorder = new Recorder(page);
    recorder.start();

    const perception = new Perception(page);
    brain = createBrain(config.brain, config.model, {
      onTrace: (evt) => appendTrace(dir, evt),
    });
    const agent = new UserAgent({
      model: config.model,
      brain,
    });
    const criteria = await agent.deriveSuccessCriteria(config.goal);

    let previousAction: UserAction | undefined;
    let previousVisibleResult: string | undefined;

    while (true) {
      if (Date.now() > deadline) {
        termination = { kind: "timeout" };
        break;
      }
      if (steps.length >= config.limits.maxActions) {
        termination = { kind: "budget_exhausted" };
        break;
      }

      const budget = {
        actionsUsed: steps.length,
        actionsRemaining: config.limits.maxActions - steps.length,
        secondsRemaining: Math.max(0, Math.round((deadline - Date.now()) / 1000)),
      };

      const before: Observation = await perception.observe(
        budget,
        previousAction,
        previousVisibleResult,
      );
      appendTrace(dir, {
        type: "observation",
        step: steps.length + 1,
        timestamp: Date.now(),
        elements: before.visibleElements.length,
      });

      const action = await agent.decide(config.goal, criteria, before, steps);
      const step = steps.length + 1;
      const at = Date.now();
      appendTrace(dir, { type: "agent_action", step, timestamp: at, action });

      if (action.action === "finish") {
        const shot = await writeScreenshot(dir, step, "final", before.screenshot);
        screenshots.push(shot);
        termination = { kind: "finished", action };
        break;
      }

      const { targetLabel, executionError } = await execute(action, perception, page);

      const after = await perception.observe({ ...budget, actionsUsed: step });
      const visibleResult = executionError
        ? "The control could not be used"
        : await describeVisibleChange(before, after);

      const shot = await writeScreenshot(dir, step, action.action, after.screenshot);
      screenshots.push(shot);
      appendTrace(dir, { type: "visible_result", step, timestamp: Date.now(), visibleResult });

      steps.push({
        step,
        timestamp: new Date(at).toISOString(),
        action,
        targetLabel,
        visibleResult,
        screenshot: shot,
        executionError,
      });

      previousAction = action;
      previousVisibleResult = visibleResult;

      // Hard stop for a user going in circles. The agent is asked not to repeat
      // itself; this is the backstop when it does anyway (§6 same_action_retries).
      if (repeatedTooOften(steps, config.limits.sameActionRetries)) {
        termination = { kind: "budget_exhausted" };
        break;
      }
    }
  } catch (err) {
    termination = {
      kind: "harness_failure",
      detail:
        err instanceof AgentUnavailableError || err instanceof ContainmentError
          ? err.message
          : cleanFailure(err),
    };
  } finally {
    recorder?.stop();
    await session?.close().catch(() => {});
    await brain?.close?.().catch(() => {});
  }

  // ---- Verdict is frozen here. Only now may privileged evidence be read. ----
  const { status, successEvidence, summary } = classify(termination, steps);
  const evidence = recorder?.evidence ?? [];

  for (const e of evidence) {
    appendTrace(dir, { type: e.type, timestamp: e.timestamp, summary: e.summary });
  }
  appendTrace(dir, { type: "termination", timestamp: Date.now(), status });

  const result: RunResult = {
    runId,
    goal: config.goal,
    url: config.url,
    status,
    startedAt: startedAt.toISOString(),
    durationMs: Date.now() - startedAt.getTime(),
    actions: steps.length,
    successEvidence,
    summary,
    steps,
    evidence,
    screenshots,
  };

  await writeResult(dir, result);
  return result;
}

export function report(result: RunResult): string {
  correlate(result.steps, result.evidence);
  return renderReport(result);
}

/** Playwright errors carry a multi-line call log and ANSI colour codes. The
 *  report is read by a person, so keep the first line and drop the terminal
 *  formatting. */
function cleanFailure(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err);
  return (
    raw
      .split("\n")[0]
      // eslint-disable-next-line no-control-regex
      ?.replace(/\[[0-9;]*m/g, "")
      .trim() ?? "unknown error"
  );
}

/** True when the last `limit + 1` interactive steps are the same action with no
 *  visible effect — the user is stuck in a loop. */
function repeatedTooOften(steps: StepRecord[], limit: number): boolean {
  const window = steps.slice(-(limit + 1));
  if (window.length < limit + 1) return false;
  const first = window[0];
  if (!first) return false;
  const sig = signature(first.action);
  return window.every((s) => signature(s.action) === sig && s.visibleResult === "No visible change");
}

function signature(a: UserAction): string {
  return JSON.stringify(a, (k, v) => (k === "reason" ? undefined : v));
}
