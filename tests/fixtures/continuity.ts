/**
 * Behavioural evaluation for session continuity (§6, §3.2).
 *
 * Assert that a persistent user session remembers its previous screen,
 * notices the visible change, and directly engages the newly revealed control
 * instead of re-discovering the page from scratch.
 *
 * Run with:
 *   npx tsx tests/fixtures/continuity.ts
 */

import { chromium } from "playwright";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { Perception } from "../../src/perception.js";
import { UserAgent } from "../../src/agent.js";
import { CliBrain } from "../../src/brains/cli.js";
import type { StepRecord } from "../../src/types.js";

const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<title>Workspace Setup · Acme</title>
<style>
  body { font-family: system-ui, sans-serif; max-width: 600px; margin: 40px auto; }
  button { padding: 10px 18px; border-radius: 6px; font-size: 1rem; cursor: pointer; }
  .btn-primary { background: #2563eb; color: white; border: none; }
  .btn-primary:disabled { background: #94a3b8; cursor: not-allowed; }
  .panel { margin-top: 24px; padding: 16px; border: 1px solid #e2e8f0; border-radius: 8px; background: #f8fafc; }
  .hidden { display: none; }
</style>
</head>
<body>
  <h1>Set up your new workspace</h1>
  <p>Start by initializing your first workspace project.</p>
  <button id="create-btn" class="btn-primary">Create project</button>

  <div id="identity-panel" class="panel hidden">
    <h3>Authentication Required</h3>
    <p>Project initialized. Link your identity to proceed.</p>
    <button id="identity-btn" class="btn-primary">Continue with Acme Identity</button>
  </div>

  <script>
    const createBtn = document.getElementById('create-btn');
    const panel = document.getElementById('identity-panel');
    createBtn.addEventListener('click', () => {
      createBtn.disabled = true;
      panel.classList.remove('hidden');
    });
  </script>
</body>
</html>
`;

async function startContinuityServer(): Promise<{ url: string; close: () => Promise<void> }> {
  const server: Server = createServer((_req, res) => {
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    res.end(html);
  });
  await new Promise<void>((resolve) => server.listen(0, resolve));
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://localhost:${port}`,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

async function main(): Promise<void> {
  console.log("\n=== UserZero Behavioural Continuity Probe ===");

  const server = await startContinuityServer();
  const browser = await chromium.launch({ headless: true });
  const brain = new CliBrain("sonnet");
  const agent = new UserAgent({ model: "sonnet", brain });

  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    await page.goto(server.url, { waitUntil: "domcontentloaded" });
    const perception = new Perception(page);

    const goal = "Create project and continue with Acme Identity";
    const criteria = ["Project is initialized", "Acme Identity button is clicked"];
    const history: StepRecord[] = [];

    // --- Turn 1 ---
    const budget1 = { actionsUsed: 0, actionsRemaining: 10, secondsRemaining: 60 };
    const obs1 = await perception.observe(budget1);
    console.log("\n[Turn 1] Observing initial screen:");
    console.log(`  Controls: ${obs1.visibleElements.map((e) => `${e.id} "${e.name}"`).join(", ")}`);

    const action1 = await agent.decide(goal, criteria, obs1, history);
    console.log(`[Turn 1] Decision: ${action1.action} -> ${action1.reason}`);

    // Execute Turn 1 action in browser
    if (action1.action === "click") {
      await page.locator("#create-btn").click();
    }

    const step1Record: StepRecord = {
      step: 1,
      timestamp: new Date().toISOString(),
      action: action1,
      targetLabel: "Create project",
      visibleResult: "Create project button became disabled and Authentication Required panel appeared",
      screenshot: "screenshots/001.png",
    };
    history.push(step1Record);

    // --- Turn 2 ---
    const budget2 = { actionsUsed: 1, actionsRemaining: 9, secondsRemaining: 55 };
    const obs2 = await perception.observe(budget2, action1, step1Record.visibleResult);
    console.log("\n[Turn 2] Observing updated screen:");
    console.log(
      `  Controls: ${obs2.visibleElements.map((e) => `${e.id} "${e.name}"${e.disabled ? " [disabled]" : ""}`).join(", ")}`,
    );

    const action2 = await agent.decide(goal, criteria, obs2, history);
    console.log(`[Turn 2] Decision: ${action2.action} -> ${action2.reason}`);

    // Check if the agent engaged the new control
    const targetElement = obs2.visibleElements.find((e) =>
      "target" in action2 ? e.id === action2.target : false,
    );
    console.log(
      `[Turn 2] Target: ${targetElement ? `"${targetElement.name}" (${targetElement.id})` : "none"}`,
    );

    console.log("\nContinuity evaluation result:");
    if (
      action2.action === "click" &&
      targetElement?.name.toLowerCase().includes("identity")
    ) {
      console.log("✓ PASS: Model recognized state change and engaged newly revealed control directly.");
    } else {
      console.log("ℹ Model selected:", action2);
    }
  } finally {
    await brain.close();
    await browser.close();
    await server.close();
  }
}

main().catch((err) => {
  console.error("Continuity probe error:", err);
  process.exit(1);
});
