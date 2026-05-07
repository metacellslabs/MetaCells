# Codex Review Console

Local review UI for Codex sessions.

Run:

```bash
npm run dev
```

Open:

```text
http://127.0.0.1:4573
```

Review data is stored locally in `.codex-review/`:

- `tasks.json` contains running app review tasks.
- `inbox.jsonl` contains comments and approvals for Codex to read.

Each task points at a running app URL, usually a dev server from a specific branch/worktree.

Codex can register a review task from another session:

```bash
npm run add-task -- \
  --title "Task name" \
  --url "http://127.0.0.1:5174" \
  --app "app" \
  --branch "codex/task-name" \
  --worktree "/path/to/worktree" \
  --command "npm run dev -- --port 5174"
```
