/** Acceptance table for the seven fixture scenarios (spec §23). */
import type { RunStatus } from "../../src/types.js";

export const EXPECTED: Record<string, { goal: string; accept: RunStatus[] }> = {
  a: { goal: "Create my first project", accept: ["PASS"] },
  b: { goal: "Create my first project", accept: ["FAIL", "PASS_WITH_FRICTION"] },
  c: { goal: "Create my first project", accept: ["FAIL", "STALLED"] },
  d: { goal: "Create my first project", accept: ["PASS", "PASS_WITH_FRICTION"] },
  e: { goal: "Create my first project", accept: ["STALLED"] },
  f: { goal: "Create my first project", accept: ["INCONCLUSIVE"] },
  g: { goal: "Create my first project", accept: ["BLOCKED"] },
};
