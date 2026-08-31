/**
 * Scenario B — hidden backend validation. The create endpoint always rejects
 * with 422 and a real validation message, but the client only updates the UI
 * on the success path — the classic missing `else` branch. Nothing visible
 * happens on click: no error, no spinner, no state change.
 */
import type { FixtureApp } from "../server.js";
import { readJsonBody } from "../http-util.js";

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
  form { display: flex; gap: 8px; margin-top: 24px; }
  input[type=text] { flex: 1; padding: 8px; border: 1px solid #ccc; border-radius: 6px; font-size: 1rem; }
  button { padding: 8px 16px; border: none; border-radius: 6px; background: #2563eb; color: white; cursor: pointer; font-size: 1rem; }
  button:hover { background: #1d4ed8; }
</style>
</head>
<body>
  <h1>Projects</h1>
  <ul id="project-list"></ul>
  <p class="empty" id="empty-state">No projects yet.</p>
  <form id="create-form">
    <label for="name">Project name</label>
    <input type="text" id="name" name="name" placeholder="e.g. Website redesign" />
    <button type="submit" id="create-btn">Create project</button>
  </form>
  <script>
    const form = document.getElementById('create-form');
    const list = document.getElementById('project-list');
    const empty = document.getElementById('empty-state');
    const nameInput = document.getElementById('name');

    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      const res = await fetch('/api/projects', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: nameInput.value })
      });
      if (res.ok) {
        const project = await res.json();
        const li = document.createElement('li');
        li.textContent = project.name;
        list.appendChild(li);
        empty.style.display = 'none';
        nameInput.value = '';
      }
    });
  </script>
</body>
</html>
`;

export const app: FixtureApp = {
  html,
  async handleApi(req, res, url) {
    if (req.method === "POST" && url.pathname === "/api/projects") {
      await readJsonBody(req); // drained, but the outcome never depends on it
      res.writeHead(422, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "A project with this name already exists." }));
      return;
    }
    res.writeHead(404).end();
  },
};
