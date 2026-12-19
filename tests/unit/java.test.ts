import assert from 'node:assert/strict';
import childProcess from 'node:child_process';
import fs from 'node:fs/promises';
import { sep } from 'node:path';
import { Writable } from 'node:stream';
import { test, type TestContext } from 'node:test';
import { classify, diagnose, discover, runMaven, type Batch } from '../../packages/agents/java.ts';

const selector = 'demo.WidgetTest#works';
const path = 'src/test/java/demo/WidgetTest.java';
const source = `package demo;
class WidgetTest {
  // @Test void comment() {}
  String text = "@Test void quoted() {}";
  @org.junit.jupiter.api.Test
  @DisplayName("a test") public void works() throws Exception {}
  @Disabled @Test void disabled() {}
  @Nested class More { @ParameterizedTest @ValueSource(ints={1,2}) void next(int n) {} }
  void helper() {}
}`;

// The runner tests don't need a daemon, a writable checkout, or a host JDK.
function fixture(t: TestContext) {
  const files: Record<string, string> = {
    'pom.xml': '<project/>', [path]: source, 'src/main/java/App.java': 'class App {}',
    '.git/config': 'secret', '.env': 'secret', 'target/surefire-reports/TEST-old.xml': 'stale',
    'src/test/java/.env': 'secret', 'src/test/java/Link.java': 'secret',
    'src/test/java/Hard.java': 'secret', 'src/test/java/other/Evil.java': 'secret',
  };
  const relative = (file: string) => file.split(sep).slice(1).join('/');
  t.mock.method(fs, 'readdir', async (file: string) => {
    const prefix = relative(file) ? `${relative(file)}/` : '';
    return [...new Set(Object.keys(files).filter(f => f.startsWith(prefix)).map(f => f.slice(prefix.length).split('/')[0]))];
  });
  t.mock.method(fs, 'lstat', async (file: string) => {
    const key = relative(file);
    return {
      isSymbolicLink: () => key.endsWith('Link.java') || key.endsWith('/other'),
      isDirectory: () => !Object.hasOwn(files, key), isFile: () => Object.hasOwn(files, key),
      size: files[key]?.length, nlink: key.endsWith('Hard.java') ? 2 : 1,
    };
  });
  t.mock.method(fs, 'readFile', async (file: string) => Buffer.from(files[relative(file)]!));
}

const report = (xml: string, type = 'test') => `${type} ${Buffer.from(xml).toString('base64')}\n`;
const suite = (body = '', name = 'works') => report(`<testsuite><testcase classname="demo.WidgetTest" name="${name}" time="0.123">${body}</testcase></testsuite>`);
const imageId = `sha256:${'a'.repeat(64)}`;

function mockDocker(t: TestContext, output: string | Error) {
  fixture(t);
  const calls: { args: string[]; input: string }[] = [];
  t.mock.method(childProcess, 'execFile', (cmd: string, args: string[], _opts: unknown, done: (err: Error | null, stdout: string) => void) => {
    assert.match(cmd, /[\\/]docker(?:\.exe)?$/);
    const call = { args, input: '' };
    calls.push(call);
    const result = args[0] === 'run' ? output : imageId;
    queueMicrotask(() => result instanceof Error ? done(result, '') : done(null, result));
    return { stdin: new Writable({ write(bytes, _enc, cb) { call.input += bytes; cb(); } }) };
  });
  return calls;
}

test('discovery uses class and package declarations, not comments, helpers or disabled tests', async t => {
  fixture(t);
  const found = await discover('fixture');
  assert.deepEqual(found.map(r => r.test).sort(), [selector, 'demo.WidgetTest$More#next']);
  assert.ok(found.every(r => r.file === path));
});

test('Maven receives a fresh allowlisted copy, offline restrictions and an exact selector; test failure is data', async t => {
  const calls = mockDocker(t, suite('<failure type="AssertionFailedError" message="not ready">at demo.WidgetTest.works</failure>'));
  const batch = await runMaven('fixture', selector, 30000);
  assert.equal(batch.ok, true, batch.error);
  assert.deepEqual(batch.results, [{ test: selector, duration: 123, passed: false, trace: 'AssertionFailedError\nnot ready\nat demo.WidgetTest.works' }]);
  assert.equal(batch.coverage, null);
  assert.ok(batch.conditions.includes(imageId));
  const { args, input } = calls[1]!;
  for (const flag of ['--network=none', '--read-only', '--cap-drop=ALL', '--pull=never', '--user=65534:65534', '--security-opt=no-new-privileges', `-Dtest=${selector}`]) {
    assert.ok(args.includes(flag), flag);
  }
  assert.ok(args.some(arg => arg.includes('mvn -B -o')));
  assert.ok(!args.some(arg => arg.startsWith('--mount') || arg.startsWith('-v')));
  assert.deepEqual(input.trim().split('\n').map(line => line.split(' ')[0]).sort(), ['pom.xml', 'src/main/java/App.java', path]);
});

test('suite runs the test lifecycle and checks report-level JaCoCo line counters, not a class counter', async t => {
  const coverage = report(`<?xml version="1.0"?><!DOCTYPE report PUBLIC "-//JACOCO//DTD Report 1.1//EN" "report.dtd">
    <report><package><counter type="LINE" covered="0" missed="5"/></package>
    <counter type="LINE" covered="3" missed="1"/></report>`, 'coverage');
  const calls = mockDocker(t, suite() + coverage);
  const batch = await runMaven('fixture', undefined, 30000);
  assert.equal(batch.ok, true, batch.error);
  assert.equal(batch.coverage, 75);
  assert.equal(batch.results[0]?.passed, true);
  assert.equal(calls[1]?.args.at(-1), 'test');
});

for (const [label, output, selected] of [
  ['empty output', '', selector], ['wrong method', suite('', 'another'), selector],
  ['skipped', suite('<skipped/>'), selector], ['ambiguous', suite() + suite(), selector],
  ['invalid XML', report('<testsuite>'), selector], ['entities', report('<!DOCTYPE a [<!ENTITY b "x">]><a/>'), selector],
  ['missing coverage', suite(), undefined], ['empty coverage', suite() + report('<report/>', 'coverage'), undefined],
] as const) {
  test(`rejects ${label} without returning partial results`, async t => {
    mockDocker(t, output);
    const batch = await runMaven('fixture', selected, 30000);
    assert.equal(batch.ok, false);
    assert.ok(batch.error);
    assert.deepEqual(batch.results, []);
  });
}

test('unsafe selectors never start Docker; timeout removes the same container and never falls back', async t => {
  const calls = mockDocker(t, Object.assign(new Error('timeout'), { killed: true }));
  assert.equal((await runMaven('fixture', 'test; whoami', 30000)).ok, false);
  assert.equal(calls.length, 0);
  const failure = await runMaven('fixture', selector, 30000);
  assert.match(failure.error!, /timed out/);
  assert.deepEqual(calls[2]?.args, ['rm', '-f', calls[1]?.args[3]]);
});

test('classification requires comparable pass and failure evidence, never treats infrastructure as failure', () => {
  function batch(passed: boolean, conditions = 'same'): Batch {
    return { ok: true, conditions, duration: 1, coverage: null, results: [{ test: selector, passed, duration: 1, trace: '' }] };
  }
  const pass = batch(true);
  const fail = batch(false);
  assert.equal(classify([pass, fail], selector), 'flaky');
  assert.equal(classify([pass, pass], selector), 'passing');
  assert.equal(classify([fail, fail], selector), 'failing');
  assert.equal(classify([pass, batch(false, 'other')], selector), 'inconclusive');
  assert.equal(classify([pass, fail, { ...fail, ok: false, error: 'timeout' }], selector), 'inconclusive');
  assert.equal(classify([pass, fail, { ...pass, results: [] }], selector), 'inconclusive');
  assert.equal(classify([], selector), 'inconclusive');
});

test('diagnoses use code plus a relevant failure and preserve both as evidence', () => {
  for (const [expected, code, trace] of [
    ['shared-state', 'static final Map<String, String> items = new HashMap<>();', 'AssertionFailedError: expected: 0 but was: 1'],
    ['mock', 'verify(repository).save(order);', 'Wanted but not invoked'],
    ['clock', 'LocalDate.now()', 'expected: 2025-05-30'],
    ['random', 'new Random().nextInt(10)', 'AssertionError'],
    ['database', 'ordersRepository.save(order);', 'duplicate key violation'],
    ['external', 'HttpClient.newHttpClient();', 'ConnectException: refused'],
    ['resource', 'new ServerSocket(port);', 'BindException: address already in use'],
  ] as const) {
    const result = diagnose(code, trace);
    assert.equal(result.strategy, expected);
    assert.equal(result.risk, 'review');
    assert.deepEqual(result.evidence, [`Source: ${code}`, `Trace: ${trace}`]);
  }
});

test('only an unambiguous test race qualifies as low risk; comments and unrelated traces do not', () => {
  const race = '@Test void completes() { task.start(); Thread.sleep(10); assertTrue(task.done()); }';
  const result = diagnose(race, 'AssertionFailedError: expected: true');
  const scheduled = race.replace('task.start()', 'transport.schedule(task, ThreadLocalRandom.current().nextLong(100), unit)');
  assert.equal(diagnose(scheduled, 'AssertionFailedError: Confirmation not delivered yet').risk, 'low');
  assert.equal(diagnose('@Mock OrderRepository repository;', 'NullPointerException').strategy, 'mock');
  assert.equal(result.strategy, 'async');
  assert.equal(result.risk, 'low');
  assert.equal(diagnose(race.slice(6), 'AssertionError').risk, 'review');
  assert.equal(diagnose(race, 'NullPointerException').strategy, 'review');
  assert.equal(diagnose('// Thread.sleep(10);\nString x = "Math.random()";', 'AssertionError').strategy, 'review');
  assert.equal(diagnose(`${race} @Test void other() { LocalDate.now(); }`, 'AssertionError').risk, 'review');
});

test('Docker smoke: trusted sample suite and async fixture', {
  skip: process.env.FLAKEGUARD_DOCKER_TEST !== '1',
}, async t => {
  const root = 'sample-java-app';
  const target = 'com.flakeguard.orders.AsyncTimingFixture#confirmationArrivesAfterShortWait';
  const fixture = (await discover(root)).find(row => row.test === target);
  assert.ok(fixture, 'Expected the async fixture in the trusted checkout');
  const source = await fs.readFile(`${root}/${fixture.file}`, 'utf8');
  const suiteBatch = await runMaven(root, undefined, 180000);
  assert.ok(suiteBatch.ok, suiteBatch.error);
  assert.ok(suiteBatch.results.every(r => r.passed) && suiteBatch.coverage !== null);
  t.diagnostic(`${suiteBatch.results.length} suite tests passed; ${suiteBatch.coverage.toFixed(2)}% line coverage; ${suiteBatch.duration}ms`);
  const attempts: Batch[] = [];
  for (let n = 0; n < 6 && classify(attempts, target) !== 'flaky'; n++) {
    const batch = await runMaven(root, target, 120000);
    assert.ok(batch.ok, batch.error);
    const result = batch.results.find(r => r.test === target);
    assert.ok(result);
    attempts.push(batch);
    t.diagnostic(`Attempt ${n + 1}: ${result.passed ? 'passed' : 'failed'} in ${batch.duration}ms`);
    if (!result.passed) {
      const diagnosis = diagnose(source, result.trace);
      t.diagnostic(`${diagnosis.strategy}, risk ${diagnosis.risk}: ${diagnosis.evidence.join('; ')}`);
      assert.equal(diagnosis.strategy, 'async');
      assert.equal(diagnosis.risk, 'low');
    }
  }
  // Random scheduling is not guaranteed to produce both outcomes in a finite run.
  t.diagnostic(`Observed classification: ${classify(attempts, target)}`);
});
