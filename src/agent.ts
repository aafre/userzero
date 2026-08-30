/**
 * The constrained User Agent (spec §7, §8).
 *
 * PERCEPTION BOUNDARY — this module must never import the browser, recorder or
 * config layers, and must never be handed a Page, a Locator or BrowserEvidence.
 * Its entire input is `Observation` plus the goal and its own past actions.
 * If you are tempted to pass something else in here, that is the bug.
 */

import Anthropic from "@anthropic-ai/sdk";
import { z } from "zod";
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";
import type { Observation, UserAction, StepRecord } from "./types.js";

/** Flat decision schema. Kept flat rather than a discriminated union because
 *  structured outputs validate a single object shape most reliably; we narrow
 *  into the `UserAction` union afterwards. */
const DecisionSchema = z.object({
  reason: z
    .string()
    .describe("One sentence, in the words of a user, explaining why you are doing this."),
  action: z.enum([
    "click",
    "type",
    "press_key",
    "scroll",
    "select",
    "wait",
    "navigate_back",
    "finish",
  ]),
  target: z
    .string()
    .describe('Element handle such as "@e7". Required for click, type and select.'),
  text: z.string().describe("Text to type. Only for the type action."),
  key: z.string().describe('Key to press, e.g. "Enter". Only for press_key.'),
  direction: z.enum(["up", "down"]).describe("Only for scroll."),
  option: z.string().describe("Option to choose. Only for select."),
  outcome: z
    .enum(["succeeded", "failed", "stuck", "blocked", "none"])
    .describe("Only for finish; 'none' otherwise."),
  evidence: z
    .array(z.string())
    .describe(
      "Only for finish with outcome 'succeeded': the visible things on screen that show the goal was reached.",
    ),
});

const SYSTEM = `You are using a web application for the first time, to accomplish one goal.

You are an ordinary, capable user. You can see the screen and nothing else. You do not
know how this application was built, which pages exist, or what is supposed to happen.
You work it out the way a person does: by looking, reading and trying the thing that
seems most likely to move you forward.

Each turn you receive a screenshot, the visible text, and the controls you can see, each
with a handle like @e7. Choose exactly ONE action.

Rules that matter:
- Refer to controls only by their handle.
- Judge what happened only by what you can SEE. If you click something and the screen
  does not change, then as far as you are concerned nothing happened — do not assume it
  worked behind the scenes.
- If nothing visibly changed after an action, do not simply repeat it. Either try a
  different route, or finish and say it did not work.
- Scroll if the answer might be further down the page.
- Finish as soon as you can see the goal is done — with 'succeeded' and the visible
  evidence that convinced you. Evidence must be something a person could point at on
  screen, never an assumption about a database or a network call.
- Finish with 'failed' when the application visibly prevents you from finishing.
- Finish with 'stuck' when you genuinely cannot work out what to do next. That is an
  honest answer, not a defeat — say so rather than clicking at random.
- Finish with 'blocked' when something outside the application stops you: a CAPTCHA, a
  login you have no credentials for, a payment, an external service.
- Never do anything destructive or irreversible: no deleting accounts or data, no
  payments, no uploading files.`;

export interface AgentOptions {
  model: string;
  client?: Anthropic;
}

export class UserAgent {
  private client: Anthropic;
  private model: string;

  constructor(opts: AgentOptions) {
    this.client = opts.client ?? new Anthropic();
    this.model = opts.model;
  }

  /**
   * Turn the goal into observable success criteria before interaction begins (§8).
   * Deliberately simple: these guide the agent's attention, they are not persisted
   * as product requirements.
   */
  async deriveSuccessCriteria(goal: string): Promise<string[]> {
    const res = await this.client.messages.parse({
      model: this.model,
      max_tokens: 1024,
      system:
        "Given a user's goal in a web application, list the things that would be VISIBLE on screen if the goal had been accomplished. Two or three items. Each must be something a person could see. Never mention databases, APIs, network requests or internal state.",
      messages: [{ role: "user", content: `Goal: ${goal}` }],
      output_config: {
        format: zodOutputFormat(z.object({ observable_success: z.array(z.string()) })),
      },
    });
    return res.parsed_output?.observable_success ?? [];
  }

  /** Choose the next action. The only inputs are the goal, what is on screen, and
   *  what this agent itself has already done. */
  async decide(
    goal: string,
    criteria: string[],
    observation: Observation,
    history: StepRecord[],
  ): Promise<UserAction> {
    const res = await this.client.messages.parse({
      model: this.model,
      max_tokens: 4096,
      system: SYSTEM,
      thinking: { type: "adaptive" },
      messages: [
        {
          role: "user",
          content: [
            {
              type: "image",
              source: {
                type: "base64",
                media_type: "image/png",
                data: observation.screenshot.toString("base64"),
              },
            },
            { type: "text", text: renderPrompt(goal, criteria, observation, history) },
          ],
        },
      ],
      output_config: { format: zodOutputFormat(DecisionSchema) },
    });

    if (res.stop_reason === "refusal") {
      throw new AgentUnavailableError("the model declined to continue");
    }
    const d = res.parsed_output;
    if (!d) throw new AgentUnavailableError("the model returned no usable decision");
    return narrow(d);
  }
}

/** Raised when UserZero itself cannot get a decision — never the application's fault.
 *  The runner maps this to INCONCLUSIVE (§10, §21.4). */
export class AgentUnavailableError extends Error {}

function renderPrompt(
  goal: string,
  criteria: string[],
  o: Observation,
  history: StepRecord[],
): string {
  const parts: string[] = [`Your goal: ${goal}`];

  if (criteria.length) {
    parts.push(
      `You will know you are done when you can see:\n${criteria.map((c) => `- ${c}`).join("\n")}`,
    );
  }

  if (history.length) {
    parts.push(
      `What you have done so far:\n${history
        .map(
          (s) =>
            `${s.step}. ${describeAction(s.action)}${s.targetLabel ? ` (${s.targetLabel})` : ""} -> ${s.visibleResult}`,
        )
        .join("\n")}`,
    );
  }

  if (o.previousVisibleResult) {
    parts.push(`After your last action: ${o.previousVisibleResult}`);
  }

  parts.push(
    `On screen now:\n${o.visibleText || "(no readable text)"}`,
    o.visibleElements.length
      ? `Controls you can see:\n${o.visibleElements
          .map((e) => {
            const bits = [`${e.id} ${e.role} "${e.name}"`];
            if (e.value) bits.push(`currently "${e.value}"`);
            if (e.disabled) bits.push("disabled");
            if (e.checked !== undefined) bits.push(e.checked ? "checked" : "unchecked");
            return bits.join(", ");
          })
          .join("\n")}`
      : "You cannot see any controls.",
    `You are ${o.viewport.scrollY} pixels down a ${o.viewport.pageHeight} pixel page, seeing ${o.viewport.height} pixels of it.`,
    `You have ${o.budget.actionsRemaining} actions and about ${o.budget.secondsRemaining} seconds left. If you run low, finish and report honestly rather than rushing.`,
  );

  return parts.join("\n\n");
}

function describeAction(a: UserAction): string {
  switch (a.action) {
    case "type":
      return `typed "${a.text}"`;
    case "press_key":
      return `pressed ${a.key}`;
    case "scroll":
      return `scrolled ${a.direction}`;
    case "select":
      return `chose "${a.option}"`;
    case "finish":
      return `finished (${a.outcome})`;
    default:
      return a.action;
  }
}

/** Narrow the flat model output into the real action union, dropping the fields
 *  that do not belong to the chosen action. */
function narrow(d: z.infer<typeof DecisionSchema>): UserAction {
  const reason = d.reason;
  switch (d.action) {
    case "click":
      return { action: "click", target: d.target, reason };
    case "type":
      return { action: "type", target: d.target, text: d.text, reason };
    case "press_key":
      return { action: "press_key", key: d.key || "Enter", reason };
    case "scroll":
      return { action: "scroll", direction: d.direction ?? "down", reason };
    case "select":
      return { action: "select", target: d.target, option: d.option, reason };
    case "wait":
      return { action: "wait", reason };
    case "navigate_back":
      return { action: "navigate_back", reason };
    case "finish":
      return {
        action: "finish",
        outcome: d.outcome === "none" ? "stuck" : d.outcome,
        evidence: d.evidence ?? [],
        reason,
      };
  }
}
