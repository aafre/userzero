/**
 * Scenario E — inscrutable UI. The app genuinely works, but the only way in
 * is an icon-only button: no aria-label, no visible text, no title, no
 * associated <label>. A sighted user with no other cue has nothing to read;
 * an agent that only perceives accessible names and visible text has no way
 * to identify it as "create a project" either. Once clicked, the flow that
 * follows behaves normally.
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
  .toolbar { display: flex; justify-content: flex-end; margin-top: 24px; }
  .icon-btn { width: 32px; height: 32px; border: 1px solid #ddd; border-radius: 6px; background: #fafafa; cursor: pointer; display: flex; align-items: center; justify-content: center; }
  .icon-btn:hover { background: #f0f0f0; }
  #inline-form { display: flex; gap: 8px; margin-top: 12px; }
  #inline-form[hidden] { display: none; }
  input[type=text] { flex: 1; padding: 8px; border: 1px solid #ccc; border-radius: 6px; font-size: 1rem; }
</style>
</head>
<body>
  <h1>Projects</h1>
  <ul id="project-list"></ul>
  <p class="empty" id="empty-state">No projects yet.</p>
  <div class="toolbar">
    <button id="add-btn" class="icon-btn"><svg width="16" height="16" viewBox="0 0 16 16"><path d="M8 2v12M2 8h12" stroke="currentColor" stroke-width="2" fill="none"/></svg></button>
  </div>
  <div id="inline-form" hidden>
    <input type="text" id="name" />
    <button id="confirm-btn" class="icon-btn"><svg width="16" height="16" viewBox="0 0 16 16"><path d="M2 8l4 4 8-8" stroke="currentColor" stroke-width="2" fill="none"/></svg></button>
  </div>
  <script>
    const addBtn = document.getElementById('add-btn');
    const inlineForm = document.getElementById('inline-form');
    const confirmBtn = document.getElementById('confirm-btn');
    const nameInput = document.getElementById('name');
    const list = document.getElementById('project-list');
    const empty = document.getElementById('empty-state');

    addBtn.addEventListener('click', () => {
      inlineForm.hidden = false;
      nameInput.focus();
    });

    confirmBtn.addEventListener('click', async () => {
      const name = nameInput.value.trim();
      if (!name) return;
      const res = await fetch('/api/projects', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name })
      });
      if (res.ok) {
        const project = await res.json();
        const li = document.createElement('li');
        li.textContent = project.name;
        list.appendChild(li);
        empty.style.display = 'none';
        inlineForm.hidden = true;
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
      const body = await readJsonBody(req);
      const name = typeof body.name === "string" ? body.name.trim() : "";
      if (!name) {
        res.writeHead(422, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: "Project name is required." }));
        return;
      }
      res.writeHead(201, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ id: Date.now(), name }));
      return;
    }
    res.writeHead(404).end();
  },
};
