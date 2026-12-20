# FlakeGuard coverage tests

Extract at the repository root next to package.json. Keep existing tests and scripts.
Use Node 24 and run from the root in PowerShell.

```powershell
npm install -D vitest@4.1.12 @vitest/coverage-v8@4.1.12
npx vitest run --config vitest.flakeguard.mjs tests/flakeguard/server.test.mjs
npx vitest run --config vitest.flakeguard.mjs --coverage
Start-Process .\coverage\flakeguard\index.html
```

The separate config runs only tests/flakeguard and measures apps and packages.
Continue running existing project tests. If you already have Vitest, merge these tests
into your existing config and keep compatible matching Vitest and coverage versions.
Commit any package.json and lockfile changes with the tests.

## Verification

38 server tests passed on Node 24.24.0 with Express 5.3.0 and Vitest 4.1.12
against the original pasted apps/server/index.ts. These use real HTTP, Express,
temporary files and mock package exports. No external services are contacted.
The server file measured 44/44 lines and 14/16 branches. The cached download
tests assume markdown, md, json and html are accepted by the route. Adjust
those cases if your actual supported formats differ.

24 additional tests were syntax checked only. They import the actual modules.
Review the expected environment defaults, repository validation, settings
precedence and empty-store behavior against your implementation. The fixture
assumes Store(root) uses the supplied temporary directory. Use a disposable
checkout without credentials for the first run. These tests do not launch workers.
The tests do not cover every workflow, real external integrations or frontend.
Only a run in your full project can establish the overall coverage.

## GitHub Actions and SonarQube

After a passing local run, place the following steps before the Sonar scan in
the same job on Ubuntu. Reuse existing Node 24 setup and npm ci steps if present.

```yaml
- uses: actions/setup-node@v4
  with:
    node-version: 24
- run: npm ci
- name: Run FlakeGuard tests and verify LCOV
  run: |
    npx vitest run --config vitest.flakeguard.mjs --coverage
    test -s coverage/flakeguard/lcov.info
    grep -q '^SF:.*apps/server/index.ts' coverage/flakeguard/lcov.info
```

Set the following property in sonar-project.properties. If an existing suite
already produces LCOV, include both paths separated by a comma.

```properties
sonar.javascript.lcov.reportPaths=coverage/flakeguard/lcov.info
```

Keep tests separate from production sources. If your source roots are apps and
packages, set sonar.tests=tests after committing the tests directory.
Check that the scanner logs show the LCOV file being analyzed and review the
new-code coverage on SonarQube. Do not commit generated coverage reports.
