/**
 * What the acting user can actually see in each fixture.
 *
 * This drives the real perception layer against every scenario and prints the
 * observation, with no model involved. It is the cheap check that a fixture
 * still tests what it claims to — particularly E, which is only a valid
 * scenario while its control has no accessible name.
 *
 *   npx tsx tests/fixtures/probe.ts [name]
 */

import { chromium } from "playwright";
import { startFixture } from "./server.js";
import { Perception } from "../../src/perception.js";
import { EXPECTED } from "./expectations.js";

const budget = { actionsUsed: 0, actionsRemaining: 15, secondsRemaining: 120 };

async function probe(name: string): Promise<void> {
  const fixture = await startFixture(name);
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    await page.goto(fixture.url, { waitUntil: "domcontentloaded" });

    const observation = await new Perception(page).observe(budget);
    const named = observation.visibleElements.filter((e) => e.name.trim() !== "");

    console.log(`\n=== ${name} — ${EXPECTED[name]?.accept.join(" | ") ?? "?"} ===`);
    console.log(`goal: ${EXPECTED[name]?.goal ?? "?"}`);
    console.log(`text: ${observation.visibleText.slice(0, 160)}`);
    console.log(`controls: ${observation.visibleElements.length} (${named.length} with a name)`);
    for (const el of observation.visibleElements) {
      console.log(`  ${el.id} ${el.role} "${el.name}"${el.disabled ? " [disabled]" : ""}`);
    }
  } finally {
    await browser.close();
    await fixture.close();
  }
}

const only = process.argv[2];
for (const name of only ? [only] : Object.keys(EXPECTED)) {
  await probe(name);
}
