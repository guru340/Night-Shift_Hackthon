# FlakeGuard AI architecture

FlakeGuard AI is evidence-first: the worker never calls a repair model until it has persisted test observations and a diagnosis with a low-risk policy decision.

```mermaid
flowchart LR
  G[GitHub Actions] --> S[Scout]
  S --> I[Investigation]
  I --> R[Repair policy]
  R --> T[Tirion CLI sandbox]
  T --> V[Verification]
  V --> Q[SonarQube Cloud]
  V --> P[Draft PR]
  P --> M[Morning report]
  O[Omega durable workflow] --> S
  O --> I
  O --> R
  O --> V
  O --> M
  D[Express + SSE dashboard] --> DB[(SQLite + Omega memory)]
  S --> DB
  I --> DB
  V --> DB
```

`packages/workflows/omega.ts` is the durable boundary. Each stage is an Omega workflow tool backed by a durable receipt and a checkpoint event. `packages/persistence/store.ts` supplies SQLite metadata, JSONL and human-readable audit records, and an exclusive worker lock. `packages/workflows/shift.ts` supplies the stage operations for `local/sample` and keeps remote credentials out of the agent context.

The dashboard is a Vite React client. Its server is `apps/server/index.ts`; `/api/state` is a sanitized snapshot and `/api/events` is an SSE stream. The web client never receives credentials.

## Safety boundaries

- `DRY_RUN=true` and `ALLOW_GITHUB_WRITES=false` are the defaults.
- GitHub writes require both flags, a token, and an allowlisted repository.
- Tirion edits are only accepted for a single Java test `Thread.sleep` replacement validated against the source and assertions.
- Java execution uses Docker with no network, a read-only root, no capabilities and an explicit CPU/memory/time budget.
- Repository content, traces and model output are treated as untrusted strings and redacted before persistence or PR text.
- A gate is `PASSED` only when SonarQube returns a gate for the exact PR head SHA.
