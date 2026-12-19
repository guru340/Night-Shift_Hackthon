# Agent contracts

| Agent | Input | Durable output | Write authority |
|---|---|---|---|
| Scout | pinned repository and commit | discovered tests and repeated Surefire observations | local evidence only |
| Investigation | source and failure traces | hypothesis, evidence, confidence and risk | local evidence only |
| Repair | low-risk diagnosis | Tirion proposal and constrained diff | isolated worktree only |
| Verification | candidate worktree | 20 observed reruns, suite and JaCoCo comparison | local evidence only |
| Pull Request | verified candidate | draft PR and exact-head Sonar gate | guarded GitHub write |
| Morning Report | persisted records | HTML, Markdown and JSON report | report directory |

No agent may claim a fix from a timeout, a single passing run or an unavailable gate. A flaky classification requires both pass and fail observations with the same execution conditions. A diagnosis with conflicting rules is escalated to human review.
