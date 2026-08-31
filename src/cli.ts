#!/usr/bin/env node
/**
 * UserZero CLI (spec §6).
 *
 *   userzero run --url http://localhost:3000 "Create my first project"
 */

import { writeFile } from "node:fs/promises";
import path from "node:path";
import { loadConfig } from "./config.js";
import { run, report } from "./runner.js";
import type { RunStatus } from "./types.js";

/** Exit codes, so a coding agent or CI job can branch on the outcome (§17).
 *  A goal the user could not reach is a failure; a run UserZero could not
 *  trust is neither a pass nor a failure. */
const EXIT: Record<RunStatus, number> = {
  PASS: 0,
  PASS_WITH_FRICTION: 0,
  FAIL: 1,
  STALLED: 1,
  BLOCKED: 2,
  INCONCLUSIVE: 2,
};

async function main(argv: string[]): Promise<number> {
  const [command, ...rest] = argv;
  if (command !== "run") {
    process.stderr.write(
      'usage: userzero run --url <url> "<goal>"\n\n' +
        "  --url      the running application, e.g. http://localhost:3000\n" +
        "  --goal     the user outcome to attempt (or pass it positionally)\n" +
        "  --headless run without a visible browser window\n" +
        "  --max-actions, --timeout, --config, --brain\n",
    );
    return command === undefined || command === "--help" || command === "-h" ? 0 : 64;
  }

  const config = await loadConfig(rest);

  process.stderr.write(`UserZero → ${config.url}\nGoal: ${config.goal}\n\n`);

  const result = await run(config);
  const markdown = report(result);

  const reportPath = path.join(config.outDir, result.runId, "report.md");
  await writeFile(reportPath, markdown, "utf8");

  process.stdout.write(markdown + "\n");
  process.stderr.write(`\nSaved to ${path.dirname(reportPath)}\n`);

  return EXIT[result.status];
}

main(process.argv.slice(2))
  .then((code) => process.exit(code))
  .catch((err: unknown) => {
    // Nothing here is the application's fault — this is UserZero failing to run.
    process.stderr.write(`userzero: ${(err as Error).message ?? String(err)}\n`);
    process.exit(2);
  });
