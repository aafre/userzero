/**
 * The fixture server (spec §23). Serves one of seven small, self-contained
 * project-management apps used to test UserZero against known-good and
 * known-broken user experiences. Plain node:http — no framework.
 */
import { createServer, type IncomingMessage, type ServerResponse, type Server } from "node:http";
import type { AddressInfo } from "node:net";

import { app as a } from "./apps/a-healthy.js";
import { app as b } from "./apps/b-hidden-validation.js";
import { app as c } from "./apps/c-dead-interaction.js";
import { app as d } from "./apps/d-recoverable-form.js";
import { app as e } from "./apps/e-inscrutable-ui.js";
import { app as f } from "./apps/f-environment-failure.js";
import { app as g } from "./apps/g-third-party-block.js";

export interface FixtureServer {
  url: string;
  close(): Promise<void>;
}

/** What each fixture app needs to plug into the server. */
export interface FixtureApp {
  html: string;
  /** Handle any request other than GET /. Leave unset to 404 on everything else. */
  handleApi?(req: IncomingMessage, res: ServerResponse, url: URL): void | Promise<void>;
  /** Fired once, right after the first page load — scenario F uses this to vanish mid-run. */
  onFirstLoad?(server: Server): void;
}

const APPS: Record<string, FixtureApp> = { a, b, c, d, e, f, g };

export async function startFixture(name: string, port = 0): Promise<FixtureServer> {
  const app = APPS[name];
  if (!app) {
    throw new Error(`unknown fixture "${name}"; known fixtures: ${Object.keys(APPS).join(", ")}`);
  }
  let firstLoadFired = false;

  const server = createServer((req, res) => {
    void (async () => {
      const url = new URL(req.url ?? "/", "http://localhost");
      if (req.method === "GET" && url.pathname === "/") {
        if (!firstLoadFired) {
          firstLoadFired = true;
          app.onFirstLoad?.(server);
        }
        res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
        res.end(app.html);
        return;
      }
      if (app.handleApi) {
        await app.handleApi(req, res, url);
        return;
      }
      res.writeHead(404).end();
    })();
  });

  await new Promise<void>((resolve) => server.listen(port, resolve));
  const { port: actualPort } = server.address() as AddressInfo;

  return {
    url: `http://localhost:${actualPort}`,
    close: () =>
      new Promise<void>((resolve) => {
        if (!server.listening) {
          resolve();
          return;
        }
        server.close(() => resolve());
      }),
  };
}
