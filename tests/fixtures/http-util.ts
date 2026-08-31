/** Tiny body reader shared by the fixture apps that accept a POST. Not a
 * template engine — just the couple of lines node:http makes you write for
 * every JSON endpoint. */
import type { IncomingMessage } from "node:http";

export async function readJsonBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk as Buffer);
  const raw = Buffer.concat(chunks).toString("utf8");
  if (!raw) return {};
  try {
    return JSON.parse(raw) as Record<string, unknown>;
  } catch {
    return {};
  }
}
