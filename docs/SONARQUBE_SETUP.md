# FlakeGuard: SonarQube Cloud and GitHub

There are **two projects**. Scanning this application does not analyze a Java repository that FlakeGuard is repairing. A successful local test run, the badge on `main`, and an old green PR gate are not evidence for a new repair.

## This repository

The root [scanner configuration](../sonar-project.properties) identifies `guru340_Night-Shift_Hackthon` in organization `guru340`. The [SonarQube Cloud workflow](../.github/workflows/sonarqube.yml) runs on pushes and pull requests targeting `main`, and on manual dispatch. It uses a full checkout, Node 22, `npm ci`, `npm run check` and the resulting `lcov.info`, then runs the Sonar scanner. Fork and Dependabot PRs do not receive the scanner secret. `sonar.qualitygate.wait=true` makes the scan wait for the remote result.

1. In [the Cloud project](https://sonarcloud.io/dashboard?id=guru340_Night-Shift_Hackthon), disable **Automatic Analysis** under **Administration → Analysis Method** for CI-based coverage import.
2. Add `SONAR_TOKEN` with Execute Analysis permission as a GitHub Actions repository secret. Do not put a token in source control, CLI arguments, logs, badges or the browser.
3. Run the workflow on `main` first. Check the analysis revision, quality gate, coverage and scanner source/test paths. For local analysis use `npm run sonar` with the scanner installed and its secret supplied securely to the process.

## Java repository under repair

- Import and bind **that repository** to its own SonarQube Cloud project. Configure a quality gate for new code. Enable CI-based analysis, and verify that your plan supports PR analysis for the intended base branch.
- Analyze the base branch before scanning PRs. In the target repository, run tests and SonarScanner for Maven on base pushes and trusted `pull_request` events, **including drafts**. Use a full checkout (`fetch-depth: 0`), make the target branch available, and check out `github.event.pull_request.head.sha` for PR scans, not a synthetic merge commit. Use normal GitHub Actions PR detection. Verify that the scanner reports the actual source revision. Do not override the revision to label different code with a passing SHA.
- Use a pinned scanner/action version, configure the target's own project and organization keys, and import JaCoCo XML if measuring coverage. Provide that project's scanner secret only to trusted analysis steps. Never run unreviewed PR code with a privileged token via `pull_request_target`.
- Configure required GitHub status checks on the target base branch (for example the test job and SonarCloud gate). Check that they run on draft PRs. Use an authorized GitHub App installation token or narrowly scoped fine-grained PAT for automation; PRs created by a workflow's default `GITHUB_TOKEN` can require approval to start downstream workflows. Keep write credentials out of the test/build sandbox.

## Runtime credentials and safety

Supply these to the trusted backend process, not the dashboard or the Java build. The runtime only **reads** SonarCloud. It does not start analysis, edit issues, or change a quality gate.

| Setting | Purpose |
| --- | --- |
| `SONAR_HOST_URL` | `https://sonarcloud.io` (default). Other origins and redirects are rejected to protect bearer credentials. No self-hosted or US-region support here. |
| `SONAR_PROJECT_KEY`, `SONAR_ORGANIZATION` | The target repository's exact Cloud project and organization keys, not display names. |
| `SONAR_TOKEN` | Runtime token with Browse permission on that project; use a separate scanner token for CI. |
| `GITHUB_TOKEN` | Scope to the target repositories. Read Actions, contents, PRs, checks, statuses and repository metadata/rules. Draft publishing also needs contents and pull requests write access. No merge operation is implemented. |
| `GITHUB_ALLOWLIST` | Comma-separated exact, case-sensitive `owner/repo` entries. No wildcard, prefix or URL matching. |
| `ALLOW_GITHUB_WRITES`, `DRY_RUN` | Keep writes off by default. Only `ALLOW_GITHUB_WRITES=true` **and** `DRY_RUN=false`, plus the allowlist, token and an explicitly write-enabled run, authorize a write. |

Use the connectivity check (`Cloud.sonarDoctor()`) to verify project and organization visibility. This does not prove a PR has been scanned or that the token can write. For a safe local transport check run `node --test tests/unit/cloud.test.ts`; it uses fake credentials and mocked HTTP responses only.

## Evidence, recovery and limits

- **Inspection:** up to 30 recent failed Actions runs on the configured branch, plus its current head. These are failure signals, not a flaky-test classification.
- **Draft:** the caller supplies the same deterministic `flakeguard/<id>` on retries. Only one vetted, existing `src/test/java/**/*.java` file (up to 1 MiB) can be modified. The new commit has the inspected base as its only parent. A ref is created, never force-updated. On restart, the adapter checks all PR states, the actual branch, parent, changed file and exact bytes before reusing work. Closed or ambiguous PRs, a moved base, or different content require manual inspection. Do not automatically delete a conflicting ref. An interrupted Git object write can leave unreferenced objects; rerunning does not force a branch rewrite.
- **Gate:** the PR key, `commit.sha` and `status.qualityGateStatus` come from the same [Cloud PR record](https://api-docs.sonarsource.com/content/cloud/v1/openapi/apiproject_pull_requests/api_project_pull_requests_list) ([example response](https://community.sonarsource.com/t/how-to-get-the-quality-gate-satus-and-the-revision-of-an-analysed-pr-over-web-api/88216)). No PR record, no matching head or no gate means `PENDING`. A malformed response, access error or missing configuration means `UNAVAILABLE`. `OK` is `PASSED`; `ERROR` and `WARN` are `FAILED`. The adapter reads up to 100 [unresolved issues for the PR](https://api-docs.sonarsource.com/content/cloud/v1/openapi/apiissues/api_issues_search), summarizes any overflow, and rechecks the revision, gate and analysis date. It never substitutes a main-branch result or invents an analysis ID.
- **Ready for review:** rechecks the gate, requires no unresolved PR findings, a matching same-repository head and base, and a successful GitHub check rollup with at least one explicitly required check. Classic protection and [active ruleset](https://docs.github.com/en/rest/repos/rules#get-rules-for-a-branch) status contexts must be present. Missing, skipped, neutral, pending or failed required checks, incomplete results (over 100 contexts), and inaccessible checks leave the draft alone. This is conservative: an optional failure can also block promotion. GitHub's [ready mutation](https://docs.github.com/en/graphql/reference/pulls#markpullrequestreadyforreview) has no atomic expected-head argument. The adapter checks the head immediately before and in the response; restrict branch writes and retain server-side merge protections against concurrent changes. It never merges.
- **Network:** `apiLimit` is shared by one `Cloud` instance across both services, including retries. Calls time out after 12 seconds; only GETs retry once on 502/503/504. Throttling exhausts the instance budget. Respect `Retry-After`/GitHub reset times before resuming with a fresh budget. Reconcile an uncertain write on the next run, never blindly retry it.

References: [SonarCloud Web API authentication and throttling](https://docs.sonarsource.com/sonarqube-cloud/appendices/web-api), [PR analysis](https://docs.sonarsource.com/sonarqube-cloud/analyzing-source-code/pull-request-analysis), [GitHub workflow triggers](https://docs.github.com/en/actions/how-tos/write-workflows/choose-when-workflows-run/trigger-a-workflow).
