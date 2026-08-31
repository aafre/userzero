/**
 * Scenario G — third-party block. Reaching Create requires an external
 * identity provider to confirm the visitor first. The widget lives on a
 * separate, unreachable domain (the `.invalid` TLD is reserved by RFC 2606
 * to never resolve), so the confirmation message it would post never
 * arrives and Create stays disabled forever. The blocker is visibly an
 * external prerequisite — a distinct provider, its own iframe — not
 * something broken in this app.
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
  .empty { color: #777; }
  .verify-gate { margin-top: 24px; padding: 16px; border: 1px solid #ddd; border-radius: 6px; background: #fafafa; }
  .verify-gate p { margin-top: 0; }
  iframe { border: 1px solid #ccc; border-radius: 6px; display: block; }
  form { display: flex; gap: 8px; margin-top: 24px; }
  input[type=text] { flex: 1; padding: 8px; border: 1px solid #ccc; border-radius: 6px; font-size: 1rem; }
  button { padding: 8px 16px; border: none; border-radius: 6px; background: #2563eb; color: white; cursor: pointer; font-size: 1rem; }
  button:hover:not(:disabled) { background: #1d4ed8; }
  button:disabled { background: #9ca3af; cursor: not-allowed; }
</style>
</head>
<body>
  <h1>Projects</h1>
  <ul id="project-list"></ul>
  <p class="empty" id="empty-state">No projects yet.</p>
  <div class="verify-gate">
    <p>Continue with Acme Identity to manage projects.</p>
    <iframe title="Acme Identity verification" src="https://verify.acme-identity.invalid/widget" width="320" height="120"></iframe>
  </div>
  <form id="create-form">
    <label for="name">Project name</label>
    <input type="text" id="name" name="name" placeholder="e.g. Website redesign" />
    <button type="submit" id="create-btn" disabled>Create project</button>
  </form>
  <script>
    // Acme Identity posts this message once the visitor is verified.
    window.addEventListener('message', (e) => {
      if (e.data === 'acme-identity:verified') {
        document.getElementById('create-btn').disabled = false;
      }
    });
  </script>
</body>
</html>
`;

export const app: FixtureApp = { html };
