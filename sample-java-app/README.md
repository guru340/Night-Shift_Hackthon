# FlakeGuard AI: order service sample

This standalone Spring Boot application needs **JDK 21** and network access to Maven Central on the first build. Run the commands from `sample-java-app/`. PowerShell examples use `.\mvnw.cmd`; on macOS/Linux replace it with `sh ./mvnw`. No installed Maven, external database, payment credentials or extra test profile is needed.

```powershell
.\mvnw.cmd -v
.\mvnw.cmd clean test
.\mvnw.cmd '-Dtest=OrderServiceTest#restoresStockWhenPaymentFails' test
```

The default suite exercises real stock, payment, repository and notification behavior, checks ordering and rollback with Mockito, and tests HTTP requests through Spring's MockMvc. Surefire selects `*Test.java` by default, not the six `*Fixture.java` demonstrations. All are in `src/test/java/com/flakeguard/orders/`.

## Reports

- JaCoCo XML: `target/site/jacoco/jacoco.xml` (relative to the repository root: `sample-java-app/target/site/jacoco/jacoco.xml`). HTML: `target/site/jacoco/index.html`. Execution data: `target/jacoco.exec`.
- JUnit XML: `target/surefire-reports/TEST-com.flakeguard.orders.<Class>.xml`. An assertion failure or error normally exits Maven with a nonzero status.
- `test` generates the coverage report **after** Surefire succeeds. For coverage of one failing run, use `clean test` with its selector, then separately run `.\mvnw.cmd jacoco:report` if `target/jacoco.exec` exists. Use `clean` when switching samples to avoid stale reports or accumulated coverage.

## Reproduce the fixtures

Quote each `-Dtest=Class#method` as one argument. A failed fixture is useful evidence, not a reason to disable normal build failures. Only some examples are intermittent; the others isolate specific preconditions.

### Async timing — repeat the same command

```powershell
1..10 | ForEach-Object {
    .\mvnw.cmd -q '-Dtest=AsyncTimingFixture#confirmationArrivesAfterShortWait' test
    "Run $_ exit: $LASTEXITCODE"
}
```

A scheduled executor simulates 10–110 ms of transport latency. A real confirmation is sent, but the test observes delivery after a fixed 60 ms instead of waiting for completion. Identical invocations can pass or fail; no particular sequence is guaranteed. The executor closes after each attempt. Compare `NotificationServiceTest#deliversWhenTheQueuedTaskRuns`, which controls the executor without sleeping.

### Shared mutable state

```powershell
.\mvnw.cmd '-Dtest=SharedStateFixture#reservesFromFreshInventory' test
```

JUnit runs this method twice in one JVM. A static inventory leaks the first reservation: the second invocation sees eight mugs left rather than nine. Use fresh state per test.

### Test order dependency

```powershell
.\mvnw.cmd '-Dtest=OrderDependencyFixture' test
.\mvnw.cmd '-Dtest=OrderDependencyFixture#readsExistingOrder' test
```

The class passes because `createsOrder` runs first. The selected read alone fails because nothing seeded the repository. Set up the order in the test that needs it.

### Clock and time zone

```powershell
.\mvnw.cmd '-Dtest=TimeZoneFixture#groupsOrderByBusinessDate' '-Duser.timezone=UTC' test
.\mvnw.cmd '-Dtest=TimeZoneFixture#groupsOrderByBusinessDate' '-Duser.timezone=America/Los_Angeles' test
```

The same instant near UTC midnight falls on January 1 in UTC (pass) and December 31 in Los Angeles (fail). Use an explicit business zone rather than the host default. The application injects a UTC clock.

### Random input

```powershell
.\mvnw.cmd '-Dtest=RandomnessFixture#reservesRandomBasket' '-Dbasket.seed=0' test
.\mvnw.cmd '-Dtest=RandomnessFixture#reservesRandomBasket' '-Dbasket.seed=3' test
```

Omit the seed for varying baskets. The generator chooses 1–20 mugs despite only ten being available. Seed 0 requests one (pass); seed 3 requests fifteen (fail). Generate valid quantities or assert rejection of oversized baskets separately.

### Missing mock initialization

```powershell
.\mvnw.cmd '-Dtest=MockInitializationFixture#unknownOrderIsAbsent' test
```

This is a deterministic setup error. The `@Mock` repository remains null without initialization; compare the `MockitoExtension` in `OrderServiceTest`.

## Run the API

```powershell
.\mvnw.cmd spring-boot:run
```

From a second PowerShell terminal:

```powershell
$order = Invoke-RestMethod http://localhost:8080/orders -Method Post -ContentType application/json -Body '{"sku":"MUG","quantity":2}'
Invoke-RestMethod "http://localhost:8080/orders/$($order.id)"
```

Stock starts at 10 `MUG` (1,200 cents each) and 20 `TEA` (450 cents each). The service reserves inventory, records a simulated charge, saves the order and dispatches a confirmation asynchronously. All state is in memory and resets on restart. Invalid input returns 400, insufficient stock returns 409, and a missing order returns 404.

## Wrapper provenance

`mvnw`, `mvnw.cmd` and their `mvnwDebug` counterparts come unmodified from the [Apache Maven Wrapper 3.3.4 only-script archive](https://repo.maven.apache.org/maven2/org/apache/maven/wrapper/maven-wrapper-distribution/3.3.4/maven-wrapper-distribution-3.3.4-only-script.zip) (archive SHA-256: `6cb584c2bc907b849a0b931d8266d3ff3214cdd3127115ed4f49fb7176413d36`). `.mvn/wrapper/maven-wrapper.properties` pins Maven 3.9.11 and its ZIP SHA-256. No wrapper JAR is required.
