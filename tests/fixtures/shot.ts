import { chromium } from "playwright";
import { startFixture } from "./server.js";
const f = await startFixture(process.argv[3] ?? "a");
const b = await chromium.launch({ headless: true });
const p = await b.newPage({ viewport: { width: 1280, height: 800 } });
await p.goto(f.url, { waitUntil: "domcontentloaded" });
await p.screenshot({ path: process.argv[2]! });
await b.close(); await f.close();
console.log("ok");
