/**
 * Scenario C — dead interaction. The Create button looks fully clickable
 * (cursor, hover state) but has no handler wired to it at all. No form, no
 * script reference to it, no network request — clicking it does nothing.
 */
import type { FixtureApp } from "../server.js";

const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<title>Projects · Acme PM</title>
<style>
  body { font-family: system-ui, sans-serif; max-width: 640px; margin: 40px auto; color: #1a1a1a; }
  h1 { font-size: 1.5rem; }
  #project-list { list-style: none; padding: 0; }
  #project-list li { padding: 10px 12px; border: 1px solid #ddd; border-radius: 6px; margin-bottom: 8px; }
  .empty { color: #777; }
  .new-project { display: flex; gap: 8px; margin-top: 24px; }
  input[type=text] { flex: 1; padding: 8px; border: 1px solid #ccc; border-radius: 6px; font-size: 1rem; }
  button { padding: 8px 16px; border: none; border-radius: 6px; background: #2563eb; color: white; cursor: pointer; font-size: 1rem; }
  button:hover { background: #1d4ed8; }
</style>
</head>
<body>
  <h1>Projects</h1>
  <ul id="project-list"></ul>
  <p class="empty" id="empty-state">No projects yet.</p>
  <div class="new-project">
    <label for="name">Project name</label>
    <input type="text" id="name" name="name" placeholder="e.g. Website redesign" />
    <button type="button" id="create-btn">Create project</button>
  </div>
</body>
</html>
`;

export const app: FixtureApp = { html };
