# Three-minute demo

1. Show the reproducible async fixture in `sample-java-app` and explain the fixed-sleep problem.
2. Start `npm run dev`, then `npm run shift:start`; show the six-agent dashboard and SSE updates.
3. Open `.flakeguard` and `runs/<run-id>/events.jsonl` to show persisted observations and checkpoints.
4. Show `packages/integrations/tirion.ts`: Tirion is the only repair author and the validator permits one constrained test change.
5. Kill the worker with `Stop-Process -Force`, run `npm run shift:resume`, and show recovery without repeating completed stages.
6. Show the 20-run verification budget, full suite and JaCoCo evidence, the exact-head Sonar gate and the HTML/Markdown/JSON morning report. No PR is merged automatically.
