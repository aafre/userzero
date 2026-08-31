/**
 * Anthropic SDK model backend (spec §7, §8).
 */

import Anthropic from "@anthropic-ai/sdk";
import { z } from "zod";
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";
import { jsonSchemaOutputFormat } from "@anthropic-ai/sdk/helpers/json-schema";
import type { Brain, BrainInput } from "../brain.js";
import { AgentUnavailableError } from "../agent.js";

export class SdkBrain implements Brain {
  private client: Anthropic;
  private model: string;

  constructor(model: string, client?: Anthropic) {
    this.client = client ?? new Anthropic();
    this.model = model;
  }

  async criteria(goal: string): Promise<string[]> {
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

  async decide(input: BrainInput): Promise<unknown> {
    const res = await this.client.messages.parse({
      model: this.model,
      max_tokens: 4096,
      system: input.system,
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
                data: input.screenshot.toString("base64"),
              },
            },
            { type: "text", text: input.prompt },
          ],
        },
      ],
      output_config: { format: jsonSchemaOutputFormat(input.schema as any) },
    });

    if (res.stop_reason === "refusal") {
      throw new AgentUnavailableError("the model declined to continue");
    }
    const d = res.parsed_output;
    if (!d) throw new AgentUnavailableError("the model returned no usable decision");
    return d;
  }
}
