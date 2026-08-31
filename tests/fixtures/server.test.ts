import { test } from "node:test";
import assert from "node:assert/strict";
import { startFixture } from "./server.js";

const PRIMARY_CONTROL: Record<string, string> = {
  a: 'id="create-btn"',
  b: 'id="create-btn"',
  c: 'id="create-btn"',
  d: 'id="create-btn"',
  e: 'id="add-btn"',
  f: 'id="create-btn"',
  g: 'id="create-btn"',
};

for (const name of Object.keys(PRIMARY_CONTROL)) {
  test(`fixture ${name} serves its page with its primary control present`, async () => {
    const fixture = await startFixture(name);
    try {
      const res = await fetch(fixture.url + "/");
      assert.equal(res.status, 200);
      const html = await res.text();
      assert.ok(html.includes(PRIMARY_CONTROL[name]!), `expected ${PRIMARY_CONTROL[name]} in fixture ${name}`);
    } finally {
      await fixture.close();
    }
  });
}

test("unknown fixture name rejects", async () => {
  await assert.rejects(() => startFixture("nope"));
});

test("fixture f becomes unreachable after the server vanishes mid-run", async () => {
  const fixture = await startFixture("f");
  const first = await fetch(fixture.url + "/");
  assert.equal(first.status, 200);

  await new Promise((resolve) => setTimeout(resolve, 2500));

  await assert.rejects(() => fetch(fixture.url + "/"));
});
