import { randomUUID } from 'node:crypto';
import childProcess from 'node:child_process';
import { existsSync } from 'node:fs';
import fs from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { XMLParser, XMLValidator } from 'fast-xml-parser';

export interface TestResult {
  test: string;
  passed: boolean;
  duration: number;
  trace: string;
  seed?: string;
}

export interface Batch {
  ok: boolean;
  duration: number;
  conditions: string;
  coverage: number | null;
  results: TestResult[];
  error?: string;
}

const selectorPattern = /^[a-zA-Z_$][\w$]*(?:\.[a-zA-Z_$][\w$]*)*#[a-zA-Z_$][\w$]*$/;
const image = 'flakeguard-maven:3-jdk21';

// The checkout must be immutable while scanned. Never mount it, or even its parent,
// in the build container. Only ordinary Java sources and the root POM cross stdin.
async function* sources(root: string, testsOnly: boolean): AsyncGenerator<[string, Buffer]> {
  let remaining = 16 * 1024 * 1024;
  let entries = 5000;
  const allowed = new Set(['src', 'src/test', 'src/test/java']);
  if (!testsOnly) for (const path of ['pom.xml', 'src/main', 'src/main/java']) allowed.add(path);
  function allowedChild(parent: string, name: string): string | undefined {
    if (!/^[\w$][\w$.-]*$/.test(name) || name === 'target') return;
    const file = parent ? `${parent}/${name}` : name;
    if (allowed.has(file) || /^src\/(main|test)\/java\//.test(file)) return file;
  }
  async function* walk(file: string): AsyncGenerator<[string, Buffer]> {
    if (--entries < 0 || file.length > 512) throw new Error('Project exceeds scan limits');
    const path = join(root, file);
    const stat = await fs.lstat(path);
    if (stat.isSymbolicLink()) return;
    if (stat.isDirectory()) {
      for (const name of await fs.readdir(path)) {
        const next = allowedChild(file, name);
        if (next) yield* walk(next);
      }
      return;
    }
    if (!stat.isFile() || stat.nlink !== 1) return;
    if (file !== 'pom.xml' && !file.endsWith('.java')) return;
    if (stat.size > remaining) throw new Error('Project exceeds source size limit');
    const data = await fs.readFile(path);
    remaining -= data.length;
    yield [file, data];
  }
  yield* walk('');
}

const ignoredJava = new RegExp([
  /\/\/[^\r\n]*|\/\*[\s\S]*?\*\//, /"""[\s\S]*?"""/,
  /"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'/,
].map(pattern => pattern.source).join('|'), 'g');

function javaCode(source: string): string {
  return source.replace(ignoredJava, ' ');
}

// Ignore annotation arguments, comments and literals before looking at declarations.
function declarations(source: string): string {
  let depth = 0;
  return javaCode(source).replace(/[(){};]/g, token => {
    if (token === '(') depth++;
    if (token === ')') depth--;
    return depth && /[{};]/.test(token) ? ' ' : token;
  });
}

function methods(source: string): string[] {
  const code = declarations(source);
  const pkg = /\bpackage\s+([\w$.]+)\s*;/.exec(code)?.[1];
  const prefix = pkg ? `${pkg}.` : '';
  const stack: (string | undefined)[] = [];
  const tests: string[] = [];
  let start = 0;
  for (const mark of code.matchAll(/[{};]/g)) {
    const header = code.slice(start, mark.index);
    start = mark.index + 1;
    if (mark[0] === '}') stack.pop();
    if (mark[0] !== '{') continue;
    const enabled = !/@(?:[\w$]+\.)*(?:Ignore|Disabled)\b/.test(header) && stack.every(Boolean);
    const name = /\bclass\s+([\w$]+)/.exec(header)?.[1];
    if (enabled && stack.length && /@(?:[\w$]+\.)*(?:Test|RepeatedTest|ParameterizedTest|TestTemplate)\b/.test(header)) {
      const method = /\bvoid\s+([\w$]+)\s*\(/.exec(header)?.[1];
      if (method) tests.push(`${prefix}${stack.join('$')}#${method}`);
    }
    stack.push(enabled ? name : undefined);
  }
  return tests;
}

export async function discover(root: string): Promise<{ test: string; file: string }[]> {
  const found = new Map<string, string>();
  for await (const [file, data] of sources(root, true)) {
    for (const test of methods(data.toString())) {
      if (selectorPattern.test(test)) found.set(test, file);
    }
  }
  return [...found].sort(([a], [b]) => a.localeCompare(b)).map(([test, file]) => ({ test, file }));
}

export function classify(batches: Batch[], test: string): 'flaky' | 'failing' | 'passing' | 'inconclusive' {
  const passed = new Set<string>();
  const failed = new Set<string>();
  for (const batch of batches) {
    const matches = batch.results.filter(result => result.test === test);
    if (!batch.ok || batch.error || !batch.conditions || matches.length !== 1) return 'inconclusive';
    (matches[0]!.passed ? passed : failed).add(batch.conditions);
  }
  if (passed.size && failed.size) {
    return [...passed].some(key => failed.has(key)) ? 'flaky' : 'inconclusive';
  }
  if (passed.size) return 'passing';
  return failed.size ? 'failing' : 'inconclusive';
}

// Static program, not a command assembled from file names, selectors or project text.
// The image contains a clean, prewarmed *artifact repository*, never a prior build.
const build = `
mkdir /tmp/project
cd /tmp/project
cp -R /opt/flakeguard-repo /tmp/repo
while IFS=' ' read -r path data; do
  mkdir -p "$(dirname "$path")"
  printf '%s' "$data" | base64 -d > "$path"
done
mvn -B -o -ntp -Dmaven.repo.local=/tmp/repo -DskipTests=false -Dmaven.test.skip=false \\
  -DfailIfNoTests=true -Dsurefire.failIfNoSpecifiedTests=true -Dmaven.test.failure.ignore=true "$@" >/tmp/build.log 2>&1
for file in target/surefire-reports/TEST-*.xml; do
  if [ -f "$file" ]; then printf 'test '; base64 -w0 "$file"; echo; fi
done
if [ "$#" -eq 1 ]; then
  printf 'coverage '; base64 -w0 target/site/jacoco/jacoco.xml; echo
fi`;

const systemDocker = 'C:\\Program Files\\Docker\\Docker\\resources\\bin\\docker.exe';
const dockerPath = {
  win32: process.platform === 'win32' && !existsSync(systemDocker)
    ? join(homedir(), 'AppData/Local/Programs/DockerDesktop/resources/bin/docker.exe') : systemDocker,
  darwin: '/usr/local/bin/docker',
  linux: '/usr/bin/docker',
};

function docker(args: string[], timeout: number, input = ''): Promise<string> {
  const platform = process.platform;
  if (platform !== 'linux' && platform !== 'darwin' && platform !== 'win32') throw new Error('Unsupported Docker host');
  return new Promise((resolve, reject) => {
    const child = childProcess.execFile(dockerPath[platform], args, {
      timeout, killSignal: 'SIGKILL', maxBuffer: 8 * 1024 * 1024, windowsHide: true,
    }, (error, stdout) => {
      if (!error) return resolve(stdout);
      if (error.killed) return reject(new Error('Docker timed out or exceeded the output limit'));
      reject(new Error(args[0] === 'image' ? `Docker unavailable or missing ${image}` :
        'Isolated Maven build failed; check compilation, offline cache, tests and JaCoCo configuration'));
    });
    child.stdin?.on('error', reject).end(input);
  });
}

function runArgs(name: string, id: string, selector?: string): string[] {
  // Docker can automatically populate these from the client's proxy configuration.
  const proxies = ['HTTP_PROXY', 'HTTPS_PROXY', 'FTP_PROXY', 'NO_PROXY', 'ALL_PROXY'];
  return ['run', '--rm', '--name', name, '-i', '--pull=never', '--network=none', '--read-only',
    '--user=65534:65534', '--cap-drop=ALL', '--security-opt=no-new-privileges',
    '--pids-limit=192', '--cpus=2', '--memory=1536m', '--memory-swap=1536m',
    '--tmpfs=/tmp:rw,nosuid,nodev,size=768m,mode=1777', '--env=HOME=/tmp', '--env=TZ=UTC',
    '--env=JAVA_TOOL_OPTIONS=-Duser.home=/tmp',
    ...proxies.flatMap(key => [`--env=${key}=`, `--env=${key.toLowerCase()}=`]),
    '--entrypoint=/bin/sh', id, '-eu', '-c', build, 'flakeguard',
    'test', ...(selector ? [`-Dtest=${selector}`] : [])];
}

type TestCase = {
  '@_classname'?: string; '@_name'?: string; '@_time'?: string;
  skipped?: unknown; error?: unknown; failure?: unknown;
};

function parseXml(data: string) {
  const xml = Buffer.from(data, 'base64').toString('utf8')
    .replace(/<!DOCTYPE report PUBLIC "-\/\/JACOCO\/\/DTD Report 1\.\d+\/\/EN" "report\.dtd">/, '');
  if (/<!DOCTYPE|<!ENTITY/i.test(xml) || XMLValidator.validate(xml) !== true) throw new Error('Invalid report XML');
  return new XMLParser({ ignoreAttributes: false, processEntities: false, parseTagValue: false,
    isArray: tag => tag === 'testcase' || tag === 'counter' }).parse(xml);
}

function traceText(value: unknown): string {
  if (value && typeof value === 'object') {
    const failure = value as Record<string, unknown>;
    return [failure['@_type'], failure['@_message'], failure['#text']]
      .filter(v => typeof v === 'string').join('\n').slice(0, 8192);
  }
  return typeof value === 'string' ? value.slice(0, 8192) : '';
}

// Surefire and property-based test libraries commonly print a replay value in one
// of these forms.  Do not derive a value from a test name or from random output:
// a seed is evidence only when the failure/error trace explicitly contains it.
export function extractSeed(trace: string): string | undefined {
  const match = /\bseed\s*[:=]\s*["']?([^\s,;)}\]"']+)["']?/i.exec(trace);
  return match?.[1];
}

function testResults(data: string): Batch['results'] {
  const cases: TestCase[] | undefined = parseXml(data).testsuite?.testcase;
  if (!Array.isArray(cases)) throw new Error('Missing Surefire test cases');
  return cases.flatMap(item => {
    if (item.skipped !== undefined) return [];
    const test = `${item['@_classname'] ?? ''}#${item['@_name'] ?? ''}`;
    const duration = Number(item['@_time'] ?? 0) * 1000;
    if (test.startsWith('#') || test.endsWith('#') || !Number.isFinite(duration) || duration < 0) {
      throw new Error('Invalid Surefire test case');
    }
    const failure = item.failure ?? item.error;
    const trace = traceText(failure);
    const result: TestResult = { test, passed: failure === undefined, duration: Math.round(duration), trace };
    const seed = failure === undefined ? undefined : extractSeed(trace);
    if (seed !== undefined) result.seed = seed;
    return [result];
  });
}

function lineCoverage(data: string): number {
  const counters: Record<string, string>[] | undefined = parseXml(data).report?.counter;
  const lines = counters?.find(c => c['@_type'] === 'LINE');
  const covered = Number(lines?.['@_covered']);
  const missed = Number(lines?.['@_missed']);
  if (![covered, missed].every(n => Number.isSafeInteger(n) && n >= 0) || !lines?.['@_covered'] ||
      !lines['@_missed'] || covered + missed === 0) throw new Error('Missing or invalid JaCoCo LINE counter');
  return covered * 100 / (covered + missed);
}

function readReports(output: string, batch: Batch, selector?: string) {
  for (const line of output.trim().split('\n')) {
    if (line.startsWith('test ')) batch.results.push(...testResults(line.slice(5)));
    else if (!selector && line.startsWith('coverage ') && batch.coverage === null) batch.coverage = lineCoverage(line.slice(9));
    else throw new Error('Missing or unexpected Maven report');
  }
  if (!batch.results.length || (selector && batch.results.filter(r => r.test === selector).length !== 1)) {
    throw new Error('Requested test missing, skipped or ambiguous');
  }
  if (!selector && batch.coverage === null) throw new Error('Missing JaCoCo XML');
}

export async function runMaven(root: string, selector: string | undefined, timeoutMs: number): Promise<Batch> {
  const start = Date.now();
  const batch: Batch = { ok: false, duration: 0, conditions: '', coverage: null, results: [] };
  const name = `flakeguard-${randomUUID()}`;
  const budget = () => {
    const left = timeoutMs - (Date.now() - start);
    if (left <= 0) throw new Error('Runner timed out');
    return left;
  };
  try {
    if (selector !== undefined && !selectorPattern.test(selector)) throw new Error('Invalid test selector');
    if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 2 ** 31 - 1) throw new Error('Invalid timeout');
    const files: string[] = [];
    let hasPom = false;
    for await (const [file, data] of sources(root, false)) {
      budget();
      if (file === 'pom.xml') hasPom = true;
      files.push(`${file} ${data.toString('base64')}\n`);
    }
    if (!hasPom) throw new Error('Missing regular pom.xml');
    const id = (await docker(['image', 'inspect', '--format={{.Id}}', image], budget())).trim();
    if (!/^sha256:[a-f0-9]{64}$/.test(id)) throw new Error('Invalid Docker image ID');
    batch.conditions = `${id};offline;UTC;${timeoutMs}ms;${selector ?? 'suite'}`;
    let output: string;
    try {
      output = await docker(runArgs(name, id, selector), budget(), files.join(''));
    } catch (error) {
      // Killing the docker client alone does not stop the container.
      await docker(['rm', '-f', name], 5000).catch(() => {});
      throw error;
    }
    readReports(output, batch, selector);
    batch.ok = true;
  } catch (error) {
    batch.error = error instanceof Error ? error.message : 'Isolated Maven run failed';
    batch.results = [];
    batch.coverage = null;
  }
  batch.duration = Date.now() - start;
  return batch;
}

interface Diagnosis {
  hypothesis: string;
  confidence: string;
  risk: 'low' | 'review';
  solution: string;
  evidence: string[];
  strategy: string;
}

type Rule = Pick<Diagnosis, 'strategy' | 'hypothesis' | 'solution'> & { code: RegExp; failure: RegExp };
const assertion = /Assertion(?:Failed)?Error|expected\s*[:<]|comparisonfailure/i;
const rules: Rule[] = [
  {
    strategy: 'async', hypothesis: 'A fixed sleep may expire before asynchronous work completes.',
    code: /\b(?:Thread|TimeUnit\.\w+)\s*\.\s*sleep\s*\(/,
    failure: /TimeoutException|timed out|not completed|not ready|not delivered yet/i,
    solution: 'Await the actual completion signal with a bounded timeout and keep the original assertion.',
  },
  {
    strategy: 'shared-state', hypothesis: 'Shared mutable state may make this test depend on execution order.',
    code: /\bstatic\s+\w[\w$<>, \t[\]]+[=;]|@(?:TestMethodOrder|Order|BeforeAll)\b|System\.(?:setProperty|clearProperty)\(/,
    failure: /already present|already exists|test order|previous test|NoSuchElementException/i,
    solution: 'Give each test its own fixture, restore changed globals in teardown, and rerun in both orders.',
  },
  {
    strategy: 'mock', hypothesis: 'An annotated mock may have been used before Mockito initialized it.',
    code: /@(?:Mock|Spy)\b/, failure: /NullPointerException|is null/i,
    solution: 'Check the null field in the trace and initialize mocks per test with MockitoExtension or openMocks and cleanup.',
  },
  {
    strategy: 'mock', hypothesis: 'Mock interactions or stubbing may be leaking between tests.',
    code: /@(?:Mock|Spy)\b|\b(?:Mockito\.|mock\(|verify\(|when\()/,
    failure: /Mockito|Wanted but not invoked|TooManyActualInvocations|UnnecessaryStubbing|arguments? (?:are|were) different|NeverWantedButInvoked/i,
    solution: 'Create fresh mocks and stubs per test and verify only after the operation completes.',
  },
  {
    strategy: 'clock', hypothesis: 'A wall-clock read or default time zone may change the expected boundary.',
    code: /\b(?:(?:LocalDate(?:Time)?|LocalTime|Instant|OffsetDateTime|ZonedDateTime)\.now|Clock\.system\w*|TimeZone\.getDefault|ZoneId\.systemDefault|System\.currentTimeMillis|new Date)\s*\(/,
    failure: /DateTimeException|time zone|\d\d\d\d-\d\d-\d\d/i,
    solution: 'Inject a fixed Clock and explicit ZoneId in the test and exercise boundary dates separately.',
  },
  {
    strategy: 'random', hypothesis: 'Uncontrolled random input may change the assertion outcome.',
    code: /\b(?:new\s+Random\s*\(\s*\)|Math\.random\(|ThreadLocalRandom\.current\(|Collections\.shuffle\()/,
    failure: /random seed|failing seed/i,
    solution: 'Record the failing input and replay with a deterministic generator; retain the failing case.',
  },
  {
    strategy: 'database', hypothesis: 'Rows left by a previous run may collide with the database fixture.',
    code: /\b(?:JdbcTemplate|DataSource|EntityManager|\w*Repository|Connection|executeUpdate|prepareStatement|saveAndFlush)\b|@(?:Sql|DataJpaTest)\b/i,
    failure: /duplicate key|unique (?:index|constraint)|SQLIntegrityConstraintViolation|DataIntegrityViolation|constraint violation/i,
    solution: 'Isolate the test schema or roll back fixture transactions; confirm cleanup between runs.',
  },
  {
    strategy: 'external', hypothesis: 'The test may depend on an unavailable external service.',
    code: /\b(?:HttpClient|RestTemplate|WebClient|URLConnection|URL|Socket|OkHttpClient|RestClient|FeignClient|openConnection)\b/,
    failure: /ConnectException|UnknownHostException|SocketTimeoutException|connection refused|HTTP (?:429|5\d\d)|network is unreachable/i,
    solution: 'Use a deterministic in-process stub. Check the offline sandbox policy before blaming the test.',
  },
  {
    strategy: 'resource', hypothesis: 'An unclosed resource may exhaust handles, ports or worker threads.',
    code: /\b(?:Executors|ExecutorService|ThreadPoolExecutor|FileInputStream|ServerSocket|Socket|Files\.lines|openStream|getConnection)\b/,
    failure: /BindException|address already in use|too many open files|unable to create native thread|pool exhausted|resource leak/i,
    solution: 'Close resources with try-with-resources and shut down workers in teardown; verify after repeated runs.',
  },
];

export function diagnose(source: string, trace: string): Diagnosis {
  const code = javaCode(source);
  const matches = rules.filter(rule => rule.code.test(code) && (rule.failure.test(trace) ||
    (['async', 'shared-state', 'clock', 'random'].includes(rule.strategy) && assertion.test(trace))));
  const specific = matches.filter(rule => rule.failure.test(trace));
  const candidates = specific.length ? specific : matches;
  const rule = candidates.length === 1 ? candidates[0] : undefined;
  if (!rule) return {
    strategy: 'review', risk: 'review', confidence: 'low', evidence: [],
    hypothesis: 'Insufficient or conflicting evidence to isolate a cause.',
    solution: 'Review the failing method and stack trace, then reproduce under identical conditions before changing code.',
  };
  const sample = (text: string, pattern: RegExp) => {
    const index = text.search(pattern);
    const start = Math.max(text.lastIndexOf('\n', index) + 1, index - 60);
    return text.slice(start, index + 140).trim().split('\n')[0];
  };
  const clearTest = (code.match(/@(?:[\w$]+\.)*(?:Test|RepeatedTest|ParameterizedTest)\b/g) ?? []).length === 1;
  const beforeSleep = code.slice(0, code.search(rule.code));
  const afterSleep = code.slice(code.search(rule.code));
  const low = clearTest && rule.strategy === 'async' && (matches.length === 1 || rule.failure.test(trace)) &&
    /\b(?:\w+Async|submit|start|execute|schedule|countDown)\s*\(/.test(beforeSleep) && /\bassert\w+\s*\(/.test(afterSleep);
  return {
    strategy: rule.strategy, hypothesis: rule.hypothesis, solution: rule.solution,
    confidence: low || specific.length === 1 ? 'high' : 'medium', risk: low ? 'low' : 'review',
    evidence: [`Source: ${sample(code, rule.code)}`, `Trace: ${sample(trace, rule.failure.test(trace) ? rule.failure : assertion)}`],
  };
}

