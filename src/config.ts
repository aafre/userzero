import { parseArgs } from "node:util";
import { readFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { parse as parseYaml } from "yaml";
import type { Config } from "./types.js";
import type { BrainKind } from "./brain.js";

const DEFAULT_CONFIG_PATH = ".userzero/config.yaml";

const VALID_BRAINS: ReadonlySet<string> = new Set([
  "auto",
  "sdk",
  "claude",
  "codex",
  "gemini",
  "opencode",
  "pi",
  "ollama",
]);

// ponytail: config.yaml shape is loose/untyped — this is a local CLI tool, not a
// service boundary; zod schema validation would be one implementation for one caller.
interface RawFileConfig {
  url?: string;
  browser?: { headless?: boolean };
  limits?: { max_actions?: number; timeout_seconds?: number; same_action_retries?: number };
  auth?: { storage_state?: string };
  model?: string;
  brain?: BrainKind | "auto";
  out_dir?: string;
}

export async function loadConfig(argv: string[]): Promise<Config> {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      url: { type: "string" },
      goal: { type: "string" },
      headless: { type: "boolean" },
      "max-actions": { type: "string" },
      timeout: { type: "string" },
      config: { type: "string" },
      brain: { type: "string" },
    },
  });

  const configPath = values.config ?? DEFAULT_CONFIG_PATH;
  let file: RawFileConfig = {};
  if (existsSync(configPath)) {
    file = (parseYaml(await readFile(configPath, "utf8")) ?? {}) as RawFileConfig;
  }

  // positionals may include a leading subcommand (e.g. "run"); the goal is
  // whatever positional isn't that subcommand.
  const positionalGoal = positionals.find((p) => p !== "run");

  const url = values.url ?? file.url;
  const goal = values.goal ?? positionalGoal;

  if (!url) throw new Error("Missing required --url (or url: in .userzero/config.yaml)");
  if (!goal) throw new Error('Missing required goal: pass --goal "..." or a positional goal string');

  let parsedUrl: URL;
  try {
    parsedUrl = new URL(url);
  } catch {
    throw new Error(`--url is not a valid URL: ${url}`);
  }
  if (parsedUrl.protocol !== "http:" && parsedUrl.protocol !== "https:") {
    throw new Error(`--url must be http or https: ${url}`);
  }

  const rawBrain = values.brain ?? file.brain ?? "auto";
  if (!VALID_BRAINS.has(rawBrain)) {
    throw new Error(
      `Invalid --brain "${rawBrain}". Supported backends: ${[...VALID_BRAINS].join(", ")}`,
    );
  }
  const brain = rawBrain as BrainKind | "auto";
  process.env.USERZERO_BRAIN = brain;

  const config: Config = {
    url,
    goal,
    browser: { headless: values.headless ?? file.browser?.headless ?? false },
    limits: {
      maxActions: numArg(values["max-actions"]) ?? file.limits?.max_actions ?? 15,
      timeoutSeconds: numArg(values.timeout) ?? file.limits?.timeout_seconds ?? 120,
      sameActionRetries: file.limits?.same_action_retries ?? 2,
    },
    model: file.model ?? (brain === "claude" ? "sonnet" : "claude-opus-5"),
    brain,
    outDir: file.out_dir ?? ".userzero/runs",
  };

  const storageState = file.auth?.storage_state;
  if (storageState) config.auth = { storageState };

  return config;
}

function numArg(v: string | undefined): number | undefined {
  if (v === undefined) return undefined;
  const n = Number(v);
  if (Number.isNaN(n)) throw new Error(`Expected a number, got: ${v}`);
  return n;
}
