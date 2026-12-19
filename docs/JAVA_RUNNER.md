# FlakeGuard Java runner

`packages/agents/java.ts` runs single-module Maven 3 / Java 21 builds only in a disposable Linux container. Node 22.18+ and `npm ci` are required in the **trusted FlakeGuard checkout**. Use a dedicated Docker worker (prefer rootless Docker in an ephemeral VM), a trusted CLI at `/usr/bin/docker` (Linux), `/usr/local/bin/docker` (macOS) or Docker Desktop's system or per-user installation (`C:\Program Files\Docker\Docker\resources\bin\docker.exe` or `%USERPROFILE%\AppData\Local\Programs\DockerDesktop\resources\bin\docker.exe` on Windows) and a trusted Docker context. Do not launch the worker from an untrusted repository or install its npm dependencies. Treat source, traces, and the reports themselves as untrusted data: the build can forge XML. Docker limits exposure but is not a proof of safe execution or of report integrity.

## Prepare the offline image (trusted administrator only)

The worker never pulls images or downloads dependencies. In a separate network-enabled preparation environment, use a clean, reviewed copy of **only the trusted `sample-java-app`**. Review its POM, sources, plugins and dependencies first. Do not use a pull request, uploaded repository, secrets, SSH forwarding, host `.m2`, or a developer settings file. A Maven build runs arbitrary code even during dependency resolution. From the trusted repository root in PowerShell:

If the trusted sample already has its **dedicated** Maven artifact cache in `sample-java-app/.m2/repository`, the following avoids executing any build steps. The Docker context is that directory alone; never substitute your home repository. Only the base image may need to be fetched. Confirm the cache contains only approved public dependencies, not settings, credentials or proprietary artifacts.

```powershell
@'
FROM maven:3.9.9-eclipse-temurin-21
COPY . /opt/flakeguard-repo/
'@ | docker build --network=none -t flakeguard-maven:3-jdk21 -f - ./sample-java-app/.m2/repository
```

Alternatively, start with a fresh reviewed sample directory containing only `pom.xml` and `src/` and resolve the artifacts in a trusted builder:

```powershell
@'
FROM maven:3.9.9-eclipse-temurin-21 AS warm
WORKDIR /build
COPY pom.xml .
COPY src/ src/
RUN mvn -B -ntp -Dmaven.repo.local=/opt/flakeguard-repo -Dmaven.test.failure.ignore=true test

FROM maven:3.9.9-eclipse-temurin-21
COPY --from=warm /opt/flakeguard-repo /opt/flakeguard-repo
'@ | docker build -t flakeguard-maven:3-jdk21 -f - ./sample-java-app
```

Pin the approved base by digest for repeatability in production. Only the isolated Maven artifact cache is copied into the final image, not `target`, reports or build sources. Run the trusted `test` lifecycle, not just `dependency:go-offline`, so Surefire providers and JaCoCo are present. For other approved dependency sets, prepare another reviewed, trusted build with the same toolchain and store the resulting image under this local tag on its own worker. Never prewarm by running the candidate. If Docker, the image, an artifact, or a required report is missing, the run is inconclusive; **there is no host Maven fallback**.

## Smoke test and trusted standalone run

From the trusted FlakeGuard root, with that image already present:

```powershell
node --input-type=module -e "import {discover,runMaven} from './packages/agents/java.ts'; const root='sample-java-app'; const tests=await discover(root); console.log(tests); const batch=await runMaven(root,undefined,180000); console.log(batch); if(!batch.ok || batch.results.some(r=>!r.passed)) process.exitCode=1;"
node --input-type=module -e "import {runMaven} from './packages/agents/java.ts'; console.log(await runMaven('sample-java-app','com.flakeguard.orders.NotificationServiceTest#deliversWhenTheQueuedTaskRuns',120000));"
```

For **only the clean trusted sample**, an independent Maven check with a local Java 21 / Maven 3 installation is `mvn -B -f sample-java-app/pom.xml clean verify`. This is not a runner mode. Never do that with unreviewed code, a candidate patch, or a PR checkout. `node --test tests/unit/java.test.ts` uses mocked Docker and filesystem inputs by default and requires no JVM or daemon. For an opt-in real suite and up to six isolated async attempts, run `$env:FLAKEGUARD_DOCKER_TEST='1'; node --test --test-name-pattern='Docker smoke' tests/unit/java.test.ts` in a trusted PowerShell session. This reports the observed classification without assuming that a finite sample must contain a flake. Remove the environment variable after the smoke test.

## Execution contract

- Give `discover(root)` and `runMaven(root, selector, timeoutMs)` an immutable, dedicated Maven project directory, not its parent. No concurrent writers, nested mounts or secrets. Only regular single-link `pom.xml` and Java files in `src/{main,test}/java` with safe ASCII path components are streamed over stdin. No mounts, `.git`, `.mvn`, wrappers, settings, hidden files, symlinks, resources or old reports. Projects needing resources, custom layouts or multiple modules are not supported. Limits: 5,000 scanned entries, 512-character relative paths, 16 MiB source and 8 MiB encoded output.
- Each invocation pins the local image ID, disables networking and automatic proxy variables, drops capabilities, uses a non-root UID, read-only root, no new privileges, two CPUs, 192 PIDs, 1,536 MiB RAM and a new 768 MiB tmpfs. It copies the image cache into that tmpfs, compiles and executes tests via Maven's offline `test` lifecycle (bind `jacoco:report` to `test` as in the sample), and removes the container. On timeout the worker also attempts forced removal. Recycle the dedicated worker if Docker becomes unreachable during a run.
- `discover()` returns `{test, file}[]` with `package.Class#method` selectors and project-relative paths. This is lexical discovery of common annotated `void` JUnit tests, not a Java compiler. Dynamic names, overloaded methods, parameterized invocations and custom engines may not map one-to-one; an absent, skipped or ambiguous exact selector is not a pass.
- `Batch.ok` means the run produced usable evidence, **not** that every test passed. Inspect each `results[].passed`; failures include a bounded trace. Times are milliseconds. Suites require `target/site/jacoco/jacoco.xml` with a report-level `LINE` counter, returned as a percentage. Selected runs return no coverage. Infrastructure errors discard results.
- Group by repository and immutable SHA **before** `classify(batches, test)`. The function needs a named observation in every batch and matching conditions for a pass/fail pair; different image IDs, timeouts, selectors and suite runs are not interchangeable. `diagnose(source, trace)` offers a hypothesis and evidence, not a verdict or authorization to change code. Missing or conflicting signals require review.
