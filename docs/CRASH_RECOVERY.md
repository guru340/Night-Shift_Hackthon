# Crash recovery

Run a real worker with `npm run shift:start`. Checkpoints are stored by Omega and SQLite under `.flakeguard/`. Each stage is behind a durable receipt. The worker lock is a SQLite exclusive transaction, so the operating system releases it after termination.

For a pull-the-plug demonstration:

```powershell
npm run shift:start
Get-Process node | Stop-Process -Force
npm run shift:resume
npm run shift:status
```

On restart, the worker resumes from the last `workflow.checkpointed` event and preserves completed stages. Remote PR reconciliation checks for the existing `flakeguard/...` branch and open PR before creating anything else. Use `npm run report:generate` to produce HTML, Markdown and JSON from persisted evidence.
