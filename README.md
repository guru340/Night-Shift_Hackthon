# NightShift — daily project status

Two Omega agents turn a day's local Markdown notes into `runs/YYYY-MM-DD/status.md`. The **progress analyst** extracts facts; the **status writer** receives the analyst's output, removes duplicates and drafts Wins, Blockers and Next steps. Neither agent has tools. The default text provider is deterministic and runs offline. A live Chat Completions provider is optional.

## Quick start

Use Node.js 22.18+ (22 LTS or 24 LTS) and npm. From the project root in PowerShell:

```powershell
npm ci
Copy-Item .env.example .env
New-Item -ItemType Directory -Path notes -Force
Copy-Item examples/progress.md notes/2026-09-23.md
npm start -- --date 2026-09-23
Get-Content runs/2026-09-23/status.md
```

For macOS/Linux, use `cp` instead of `Copy-Item`, `mkdir -p notes` and `cat` instead of `Get-Content`. The `.env` file is optional. The lockfile pins `@future-agi/omega-core`, `@future-agi/omega-sdk` and `@future-agi/omega-memory` from npm. Do not use the monorepo's internal package names as npm coordinates.

## Daily use

Create `notes/YYYY-MM-DD.md` for each UTC day. Use one fact per line. For example:

```markdown
- Win: Lee deployed the search fix.
- Blocker: Waiting for staging credentials.
- Next: Kim will verify sign-in tomorrow.
```

Local mode also accepts bullets under `## Wins`, `## Blockers` and `## Next steps`. A line label overrides its heading. Untagged lines outside these headings go into Updates rather than being guessed at. Missing or blank files fail without publishing a report.

- `npm start` resumes unfinished checkpoints, then processes today immediately.
- `npm start -- --date YYYY-MM-DD` processes or resumes just that day, including a missed date.
- `npm run nightly` is a **single scheduler tick**, not a daemon. It resumes interrupted runs even before the configured hour. It processes today's notes at or after `STATUS_HOUR_UTC` (default `20`), until UTC midnight. It doesn't backfill dates that never started.

For unattended operation, schedule `npm run nightly` every 15 minutes in cron or Windows Task Scheduler, with the project root as the working directory and Node/npm on `PATH`. In Task Scheduler use `npm.cmd` with arguments `run nightly`. Set the hour to when the day's notes should be ready. The command exits nonzero on failure; the next tick can retry. A published day is skipped, even if its notes changed.

## Recovery and logs

Each `runs/YYYY-MM-DD/` directory contains:

- `checkpoint.json`: the latest Omega checkpoint, atomically replaced before the next step. It includes the original input, completed outputs and pending steps. Keep the same model configuration when resuming.
- `events.jsonl`: append-only UTC timestamps, step starts and outcomes, checkpoint boundaries, retries/resumes, skips and publication events. The logger doesn't copy model messages or note text.
- `status.md`: atomically published output and the daily success marker. Omega's exclusive file lock serializes competing publishers for the same date.

After a crash, rerun the same command. Saved steps aren't repeated; an interrupted call that didn't reach a checkpoint can run again and may incur another provider charge. Reclaiming an interrupted process's lock can take several seconds. If the last checkpoint includes a finished report but publication was interrupted, the saved report is republished without agent calls. To regenerate from **changed notes**, move the whole day's run directory outside `runs/` while no worker is active, then rerun that date. Removing only `status.md` restores the saved result.

## Optional live inference

Set `STATUS_BASE_URL` to a trusted HTTPS Chat Completions API base (without `/chat/completions`), `STATUS_MODEL` to its model name, and `STATUS_API_KEY` if required. Set both the base and model or leave both blank. Live inference sends the notes and extracted facts to that provider. Review AI-generated text before sharing it. Keep `.env`, `notes/` and `runs/` private: the checkpoint and report contain plaintext project data. All three are Git-ignored.

## Checks

- `npm test` runs the Node tests, including abrupt process exit during the writer, retry, concurrent scheduling and date validation.
- `npm run check` runs ESLint with the recommended SonarJS rules (no warnings allowed), then tests with Node's built-in coverage and produces `lcov.info`.
- `npm run sonar` runs those checks and then the **SonarScanner CLI** (`sonar-scanner` on `PATH`). Set `SONAR_HOST_URL` and `SONAR_TOKEN` in the shell or CI secret store, not the application `.env`. Use a SonarQube project with the key `nightshift-status` or update `sonar-project.properties` to match. The scanner imports [JavaScript LCOV coverage](https://docs.sonarsource.com/sonarqube-server/analyzing-source-code/test-coverage/javascript-typescript-test-coverage) and waits for the server's quality gate. Local lint is not a server gate result.

## Omega references

This project adapts [Omega cookbook 39](https://github.com/future-agi/omega/blob/v1.0.1/examples/cookbook/39-crash-safe-workflow/index.mjs) for awaited checkpoint writes and `AgentWorkflowRunner.resume`, and [cookbook 41](https://github.com/future-agi/omega/blob/v1.0.1/examples/cookbook/41-nightly-scheduled-agent/index.mjs) for repeated scheduler ticks. Here the UTC date identifies the scheduled run and the report rename marks success, so no separate CLI worker or database is required.
