# FlakeGuard overnight regression investigation

Extract beside package.json in the FlakeGuard project with the verified test suite and corrected dashboard test installed. Requires Node 24, Git and the existing Omega dependencies. Keep .flakeguard/ and .env out of Git. Use a clean working tree. Avoid concurrent shift workers. Keep the same revision, dependencies and machine during each campaign.

## Quick check and recording

Open PowerShell in the project root.

```powershell
node -v
$env:GIT_EXECUTABLE = (Get-Command git.exe).Source
npm ci
node FlakeGuard-Overnight.mjs check
```

This runs one real cycle. For your recovery demo start another check, note the printed PID, and interrupt after the Scout result is saved, while verification is running. In another PowerShell window use the actual worker PID shown by the trial. The following example prompts you for it.

```powershell
$workerId = [int](Read-Host "Enter the FlakeGuard trial PID")
Get-Process -Id $workerId
# After confirming the exact trial PID, stop only this process tree.
taskkill.exe /PID $workerId /T /F
```

In the original folder run:

```powershell
node FlakeGuard-Overnight.mjs resume
```

Show the same run ID, saved checkpoint, pending step and completion. A terminated in-flight operation may be retried. Completed results are cached in SQLite. Keep .flakeguard/ intact. A trial does not count as an unattended run. If the trial already finished, start another trial.

## Unattended run

```powershell
node FlakeGuard-Overnight.mjs start
```

Keep power connected, sleep disabled while plugged in, and the terminal open. Budget more than six hours. The actual workload varies test file order and worker count. Each pass checks the whole suite, compares outcomes across runs, then retests the file of a failed, inconsistent or unusually slow test. Mixed outcomes are evidence for investigation, not definitive diagnoses. The runner counts measured test execution time, not gaps between processes. Leave it alone. If interrupted, resume preserves the evidence and progress. For an unambiguous six-hour unattended submission, plan a continuous run. A resumed total alone cannot demonstrate continuous unattended work.

The log is runs/night-.../agent-run.log. A companion morning.md summarizes failures and counts. The timestamps are UTC. A nonzero exit can mean that failures were observed even if the campaign completed. Review the last line and findings. Use the status command in a second terminal if necessary.

```powershell
node FlakeGuard-Overnight.mjs status
```

This uses the project's Omega workflow with test automation and rule-based analysis. It does not use a live model to author repairs, create GitHub PRs or call SonarCloud. Some tests mock external services. The project's CI should independently analyze main. This is a supporting tool created with ChatGPT/Codex. Disclose tools accurately in your README.

## Suggested task to build in Tirion

Inspect FlakeGuard-Overnight.mjs and the existing Omega, SQLite and report modules. Add a Tirion-built failure triage agent on Omega that groups actual failing tests by sanitized error signature, preserves the first failing seed, and compares results under the original seed with a single-worker replay. Keep durations separate from waiting and do not expose tokens or raw stack traces. Persist the evidence before handing off to the reporting agent. Surface the top actionable findings, identifiers and evidence links in the morning report. When no tests fail, report that truthfully and identify the largest timing changes with real measurements. Add tests covering interrupted work, clean runs, changing outcomes and resumption. Preserve the existing check/start/resume/status interface, do not change the Sonar quality gate, and show your code changes and verification commands.
