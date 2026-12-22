# FlakeGuard AI

[![SonarQube Cloud quality gate](https://sonarcloud.io/api/project_badges/measure?project=guru340_Night-Shift_Hackthon&metric=alert_status)](https://sonarcloud.io/dashboard?id=guru340_Night-Shift_Hackthon)

> **You sleep. We test, investigate, repair and verify.**

FlakeGuard AI is an evidence-first autonomous night shift for flaky Java tests. Omega coordinates Scout, Investigation, Repair, Verification, Pull Request and Morning Report roles. Tirion is the only automated source-code repair author; GitHub writes are guarded and dry-run is the default. The existing status-report workflow remains available as the local two-agent fallback. The project never turns an unavailable SonarQube gate into a pass.

## What works now

- Omega durable stages with SQLite receipts, file-backed memory and checkpoint recovery.
- GitHub Actions inspection, isolated Git worktrees, Surefire XML parsing and Docker-isolated Maven/JaCoCo execution.
- Evidence-based flaky classification: the same test must have both pass and fail observations under matching conditions.
- Rule-based diagnosis plus guarded Tirion CLI repair proposals; only one low-risk test barrier replacement is admissible.
- Exact-head SonarQube Cloud gate checks, draft-PR reconciliation and no automatic merge.
- Express REST and SSE APIs, responsive React/Vite dashboard, sanitized HTML/Markdown/JSON morning reports.
- A Spring Boot order sample with reproducible async, shared-state, order, clock, random and mock fixtures.

## Run

```powershell
npm ci
Copy-Item .env.example .env
npm run doctor
npm run dev
npm run shift:start
```

Use `npm run shift:resume` after termination, `npm run shift:status` for the current state and `npm run report:generate` for exports. See [docs/CRASH_RECOVERY.md](docs/CRASH_RECOVERY.md), [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) and [docs/DEMO_SCRIPT.md](docs/DEMO_SCRIPT.md).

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
- `npm run sonar` runs those checks and then SonarScanner CLI (6+ on `PATH`). Supply `SONAR_TOKEN` through the shell's secret manager, not the application `.env`.

### SonarQube Cloud

[Open the NightShift dashboard](https://sonarcloud.io/dashboard?id=guru340_Night-Shift_Hackthon) in the `Mayank Sangwani` organization. The scanner reads `sonar-project.properties`, imports `lcov.info` from the root and waits for the server's gate. A local lint or test result is not a Cloud gate verdict.

1. In the Cloud project, turn off **Automatic Analysis** under **Administration → Analysis Method**. [LCOV import requires CI-based analysis](https://docs.sonarsource.com/sonarqube-cloud/analyzing-source-code/test-coverage/javascript-typescript-test-coverage).
2. In GitHub **Settings → Secrets and variables → Actions**, add `SONAR_TOKEN` as a repository secret with permission to analyze this project. Never put the token in the workflow or badge URL.
3. Push to `main` or select **Actions → SonarQube Cloud → Run workflow** on `main`. The [workflow](.github/workflows/sonarqube.yml) runs `npm ci` and `npm run check` before the scan. Fork and Dependabot pull requests run local checks without sharing the scan secret. Verify the latest analysis and coverage on the dashboard.

## Omega references

This project adapts [Omega cookbook 39](https://github.com/future-agi/omega/blob/v1.0.1/examples/cookbook/39-crash-safe-workflow/index.mjs) for awaited checkpoint writes and `AgentWorkflowRunner.resume`, and [cookbook 41](https://github.com/future-agi/omega/blob/v1.0.1/examples/cookbook/41-nightly-scheduled-agent/index.mjs) for repeated scheduler ticks. Here the UTC date identifies the scheduled run and the report rename marks success, so no separate CLI worker or database is required.
