# FlakeGuard coverage update

## Install

Use a clean branch or back up local changes. Copy this ZIP's contents into the repository root. It includes updated package.json, package-lock.json, vitest.flakeguard.mjs, tests/flakeguard and tests/extended. Merge existing local edits if your copy has changed since the source ZIP. No production files are included. Keep the original tests/unit, tests/integration and tests/recovery folders.

Use Node 24 and Git. The project uses /usr/bin/git on Linux and the standard Git for Windows location. If your Git is elsewhere set GIT_EXECUTABLE to the full path. PowerShell example:

```powershell
$env:GIT_EXECUTABLE = (Get-Command git.exe).Source
npm ci
npm run test:coverage
Start-Process .\coverage\flakeguard\index.html
```

npm test runs the Vitest suite without coverage. The duplicate test script in the source was consolidated. npm run test:native runs the original tests/unit with Node. The older npm run coverage script runs a different suite. Keep any existing CI jobs for native tests. The new suite includes Vitest adaptations of unit cases for Java, Cloud, reports and policy, so counts from both runners overlap. Keep the adapted tests in sync with upstream changes.

## SonarQube Cloud

In the same Ubuntu job as your existing scanner, use Node 24 and run these steps before scanning. Reuse existing checkout, Node setup and dependency installation steps. Keep your existing project key, organization, token and scan action.

```yaml
- uses: actions/setup-node@v4
  with:
    node-version: 24
- run: npm ci
- name: Test FlakeGuard and check coverage
  run: |
    npm run test:coverage
    test -s coverage/flakeguard/lcov.info
    grep -q '^SF:apps/server/index.ts' coverage/flakeguard/lcov.info
    grep -q '^SF:packages/integrations/cloud.ts' coverage/flakeguard/lcov.info
```

Merge these settings into sonar-project.properties. Preserve any additional source roots or exclusions you need. Keep generated bundles out of analysis. If you import multiple LCOV files, use a comma-separated list.

```properties
sonar.sources=apps,packages
sonar.tests=tests
sonar.exclusions=**/dist/**,**/build/**,**/node_modules/**,**/coverage/**
sonar.javascript.lcov.reportPaths=coverage/flakeguard/lcov.info
```

Commit the new test files, both package files, Vitest config and CI settings. Do not commit generated coverage. Check the scanner log for the LCOV import and any unresolved source paths. SonarQube's new-code percentage depends on the comparison baseline and its own executable-line and condition mapping.

## Scope

Real SQLite, local Git worktrees, Express HTTP, Omega workflows and React components are exercised. Happy DOM provides browser APIs. GitHub, Sonar, Maven/Docker and the Tirion runner are simulated. The original optional Docker smoke test, native sample integration and crash recovery test are separate. The source archive omitted sample-java-app. The extended suite makes its own temporary Java fixture. For production builds and deployment continue using the original project.
