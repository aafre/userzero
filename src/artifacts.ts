/**
 * Run persistence (spec §14).
 *
 * Layout: `<outDir>/<runId>/{result.json,report.md,trace.jsonl,screenshots/}`.
 * Paths handed back to callers (for `result.json` and the report) are
 * forward-slash relative paths, portable in JSON and Markdown regardless of
 * host OS; only filesystem writes use the platform separator.
 */

import { appendFileSync, mkdirSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import type { RunResult } from "./types.js";

export interface RunDir {
  root: string;
  screenshotDir: string;
}

export async function createRunDir(outDir: string, runId: string): Promise<RunDir> {
  const root = path.join(outDir, runId);
  const screenshotDir = path.join(root, "screenshots");
  await mkdir(screenshotDir, { recursive: true });
  return { root, screenshotDir };
}

/** Returns the screenshot's path relative to the run root, e.g. "screenshots/004-after-create.png". */
export async function writeScreenshot(dir: RunDir, step: number, label: string, png: Buffer): Promise<string> {
  const name = `${String(step).padStart(3, "0")}-${label}.png`;
  await writeFile(path.join(dir.screenshotDir, name), png);
  return `screenshots/${name}`;
}

/** Synchronous so a crash mid-run still leaves a usable trace (spec §14). */
export function appendTrace(dir: RunDir, event: Record<string, unknown>): void {
  mkdirSync(dir.root, { recursive: true });
  appendFileSync(path.join(dir.root, "trace.jsonl"), JSON.stringify(event) + "\n");
}

export async function writeResult(dir: RunDir, result: RunResult): Promise<void> {
  await writeFile(path.join(dir.root, "result.json"), JSON.stringify(result, null, 2));
}
