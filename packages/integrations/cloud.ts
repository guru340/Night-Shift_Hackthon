import { setTimeout as delay } from 'node:timers/promises';
import { Octokit } from '@octokit/rest';
import { z } from 'zod';

type Options = { repository: string; branch: string; writes: boolean; apiLimit: number };
type Draft = { branch: string; baseSha: string; title: string; body: string; file: string; source: string };
type Gate = {
  status: 'PASSED' | 'PENDING' | 'FAILED' | 'UNAVAILABLE';
  issues: string[];
  url?: string;
  analysisId?: string;
  reason?: string;
};

const revision = /^[0-9a-f]{40}$/;
const botBranch = /^flakeguard\/[a-zA-Z0-9][a-zA-Z0-9_-]{0,150}$/;
const testPath = /^src\/test\/java\/(?:[\w$][\w$.-]*\/)*[\w$][\w$.-]*\.java$/;
const sonarOrigin = 'https://sonarcloud.io';

class CloudError extends Error {}

function validate(condition: unknown, message: string): asserts condition {
  if (!condition) throw new CloudError(message);
}

function sonarSettings() {
  const { SONAR_TOKEN: token, SONAR_PROJECT_KEY: project, SONAR_ORGANIZATION: organization } = process.env;
  const host = process.env.SONAR_HOST_URL || sonarOrigin;
  validate(host === sonarOrigin || host === `${sonarOrigin}/`, 'Unsupported SONAR_HOST_URL');
  validate(token?.trim() && project && organization, 'SonarCloud credentials or project configuration missing');
  return { token, project, organization };
}

const analyses = z.object({
  pullRequests: z.array(z.object({
    key: z.string(),
    base: z.string().optional(),
    url: z.string().optional(),
    analysisDate: z.string().optional(),
    commit: z.object({ sha: z.string() }).nullish(),
    status: z.object({ qualityGateStatus: z.string().optional() }).nullish(),
  })),
});

const findings = z.object({
  paging: z.object({ total: z.int().nonnegative() }),
  issues: z.array(z.object({ key: z.string(), rule: z.string().optional(), message: z.string() })),
});

const check = z.discriminatedUnion('__typename', [
  z.object({ __typename: z.literal('CheckRun'), name: z.string(), isRequired: z.boolean(), status: z.string(), conclusion: z.string().nullable() }),
  z.object({ __typename: z.literal('StatusContext'), context: z.string(), isRequired: z.boolean(), state: z.string() }),
]);

const prState = z.object({
  id: z.string(), state: z.string(), isDraft: z.boolean(), isCrossRepository: z.boolean(), body: z.string(),
  headRefName: z.string(), headRefOid: z.string(), baseRefName: z.string(),
  baseRef: z.object({ branchProtectionRule: z.object({ requiredStatusCheckContexts: z.array(z.string()).nullable() }).nullable() }),
  statusCheckRollup: z.object({
    state: z.string(), contexts: z.object({ nodes: z.array(check), pageInfo: z.object({ hasNextPage: z.boolean() }) }),
  }).nullable(),
});

const inspectPr = `query($owner: String!, $repo: String!, $number: Int!) {
  repository(owner: $owner, name: $repo) {
    pullRequest(number: $number) {
      id state isDraft isCrossRepository body headRefName headRefOid baseRefName
      baseRef { branchProtectionRule { requiredStatusCheckContexts } }
      statusCheckRollup {
        state
        contexts(first: 100) {
          pageInfo { hasNextPage }
          nodes {
            __typename
            ... on CheckRun { name status conclusion isRequired(pullRequestNumber: $number) }
            ... on StatusContext { context state isRequired(pullRequestNumber: $number) }
          }
        }
      }
    }
  }
}`;

function checksPassed(pr: z.infer<typeof prState>, rules: string[]) {
  const rollup = pr.statusCheckRollup;
  if (!rollup || rollup.state !== 'SUCCESS' || rollup.contexts.pageInfo.hasNextPage) return false;
  const required = new Set<string>();
  for (const node of rollup.contexts.nodes) {
    if (!node.isRequired) continue;
    if (node.__typename === 'CheckRun') {
      if (node.status !== 'COMPLETED' || node.conclusion !== 'SUCCESS') return false;
      required.add(node.name);
    } else {
      if (node.state !== 'SUCCESS') return false;
      required.add(node.context);
    }
  }
  // A check that hasn't started won't necessarily appear in the rollup yet.
  const classic = pr.baseRef.branchProtectionRule?.requiredStatusCheckContexts ?? [];
  return required.size > 0 && [...classic, ...rules].every(name => required.has(name));
}

export class Cloud {
  private readonly github: Octokit;
  private readonly repo: { owner: string; repo: string };
  private readonly options: Options;
  readonly #token = process.env.GITHUB_TOKEN;
  private remaining: number;

  constructor(options: Options) {
    const [owner, repo, extra] = options.repository.split('/');
    validate(owner && repo && extra === undefined && /^[\w-]+$/.test(owner) && /^[\w-][\w.-]*$/.test(repo), 'Expected owner/repo');
    validate(Number.isSafeInteger(options.apiLimit) && options.apiLimit >= 0, 'Invalid API limit');
    this.repo = { owner, repo };
    this.options = { ...options };
    this.remaining = options.apiLimit;
    this.github = new Octokit({
      auth: this.#token || undefined,
      request: { fetch: (url: string, init: RequestInit) => this.request(url, init) },
      log: { debug() {}, info() {}, warn() {}, error() {} },
    });
    // Don't propagate Octokit's request object, body, headers or upstream error text into checkpoints.
    this.github.hook.error('request', error => {
      const status = 'status' in error && typeof error.status === 'number' ? error.status : 0;
      throw Object.assign(new CloudError(`GitHub request failed (${status || 'transport'})`), { status });
    });
  }

  private permitWrite() {
    const allowlist = process.env.GITHUB_ALLOWLIST?.split(',').map(slug => slug.trim());
    validate(this.options.writes === true && this.#token?.trim() && this.#token === process.env.GITHUB_TOKEN &&
      process.env.ALLOW_GITHUB_WRITES === 'true' && process.env.DRY_RUN === 'false' &&
      allowlist?.includes(this.options.repository), 'GitHub writes disabled or repository not allowlisted');
  }

  private async request(url: string, init: RequestInit, retry = true): Promise<Response> {
    const read = (init.method ?? 'GET') === 'GET';
    if (!read) this.permitWrite();
    validate(this.remaining > 0, 'Cloud API budget exhausted or rate limited');
    this.remaining--;
    const response = await fetch(url, { ...init, signal: AbortSignal.timeout(12_000), redirect: 'error' });
    if ([403, 429].includes(response.status) || response.headers.has('retry-after') || response.headers.get('x-ratelimit-remaining') === '0') {
      this.remaining = 0;
    }
    if (read && retry && this.remaining > 0 && [502, 503, 504].includes(response.status)) {
      await response.body?.cancel();
      await delay(250);
      return this.request(url, init, false);
    }
    return response;
  }

  private async sonar(path: string, params: Record<string, string>): Promise<unknown> {
    const { token } = sonarSettings();
    const response = await this.request(`${sonarOrigin}/api/${path}?${new URLSearchParams(params)}`, {
      headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
    });
    validate(response.ok, `SonarCloud request failed (${response.status})`);
    return response.json();
  }

  async sonarDoctor(): Promise<string> {
    const { project, organization } = sonarSettings();
    const { component } = z.object({ component: z.object({ key: z.string(), organization: z.string() }) })
      .parse(await this.sonar('components/show', { component: project }));
    validate(component.key === project && component.organization === organization, 'SonarCloud project or organization mismatch');
    return `SonarCloud reachable: ${organization}/${project}`;
  }

  private async analysis(project: string, pullRequest: string) {
    const data = analyses.parse(await this.sonar('project_pull_requests/list', { project }));
    const matches = data.pullRequests.filter(row => row.key === pullRequest);
    validate(matches.length <= 1, 'Ambiguous SonarCloud PR');
    const row = matches[0];
    validate(!row?.base || row.base === this.options.branch, 'SonarCloud PR base mismatch');
    const expected = `https://github.com/${this.options.repository}/pull/${pullRequest}`;
    validate(!row?.url || row.url.toLowerCase() === expected.toLowerCase(), 'SonarCloud PR repository mismatch');
    return row;
  }

  private async issues(componentKeys: string, organization: string, pullRequest: string) {
    const data = findings.parse(await this.sonar('issues/search', {
      componentKeys, organization, pullRequest, resolved: 'false', ps: '100',
    }));
    const result = data.issues.map(item => `${item.key} ${item.rule ?? ''}: ${item.message.slice(0, 300)}`);
    if (data.paging.total > result.length) result.push(`${data.paging.total - result.length} more issues on SonarCloud`);
    return result;
  }

  async gate(pr: number, sha: string): Promise<Gate> {
    try {
      validate(Number.isSafeInteger(pr) && pr > 0 && revision.test(sha), 'Invalid pull request or revision');
      const { project, organization } = sonarSettings();
      const pullRequest = String(pr);
      const url = `${sonarOrigin}/dashboard?${new URLSearchParams({ id: project, pullRequest })}`;
      const pending = { status: 'PENDING' as const, issues: [], url };
      // Cloud includes the gate and analyzed commit in the SAME PR record. Never use
      // the default project's gate, or a separate unversioned status as proof.
      const row = await this.analysis(project, pullRequest);
      if (row?.commit?.sha !== sha) return { ...pending, reason: 'Waiting for SonarCloud analysis of this exact head' };
      const status = row.status?.qualityGateStatus;
      if (!status || status === 'NONE') return { ...pending, reason: 'Quality gate not computed' };
      validate(['OK', 'ERROR', 'WARN'].includes(status), 'Unknown SonarCloud gate status');
      const issues = await this.issues(project, organization, pullRequest);
      const current = await this.analysis(project, pullRequest);
      if (current?.commit?.sha !== sha || current.analysisDate !== row.analysisDate || current.status?.qualityGateStatus !== status) {
        return { ...pending, reason: 'SonarCloud analysis changed during issue lookup' };
      }
      return { status: status === 'OK' ? 'PASSED' : 'FAILED', issues, url };
    } catch (error) {
      const reason = error instanceof CloudError ? error.message : 'Invalid or unavailable SonarCloud response';
      return { status: 'UNAVAILABLE', issues: [], reason };
    }
  }

  async inspect() {
    const args = { ...this.repo, branch: this.options.branch };
    const { data: base } = await this.github.rest.repos.getBranch(args);
    const { data } = await this.github.rest.actions.listWorkflowRunsForRepo({ ...args, status: 'failure', per_page: 30 });
    const failures = data.workflow_runs.map(run => ({
      id: run.id, sha: run.head_sha, name: run.name ?? run.path, url: run.html_url,
    }));
    return { sha: base.commit.sha, failures };
  }

  private async branchHead(branch: string) {
    try {
      const { data } = await this.github.rest.git.getRef({ ...this.repo, ref: `heads/${branch}` });
      validate(data.ref === `refs/heads/${branch}` && data.object.type === 'commit', 'Unexpected Git ref');
      return data.object.sha;
    } catch (error) {
      if (error instanceof CloudError && 'status' in error && error.status === 404) return undefined;
      throw error;
    }
  }

  private async validateCommit(input: Draft, sha: string, expectedBlob?: string) {
    const { data } = await this.github.rest.repos.getCommit({ ...this.repo, ref: sha });
    validate(data.sha === sha && data.parents.length === 1 && data.parents[0]?.sha === input.baseSha,
      'Unexpected parent on FlakeGuard branch');
    const file = data.files?.[0];
    validate(data.files?.length === 1 && file?.filename === input.file && file.status === 'modified' && file.sha,
      'Expected a single modified test file');
    if (expectedBlob) {
      validate(file.sha === expectedBlob, 'Unexpected committed test blob');
    } else {
      const { data: blob } = await this.github.rest.git.getBlob({ ...this.repo, file_sha: file.sha });
      validate(blob.encoding === 'base64' && Buffer.from(blob.content, 'base64').equals(Buffer.from(input.source)),
        'Existing branch content differs from vetted source');
    }
  }

  private async publishCommit(input: Draft) {
    const git = this.github.rest.git;
    const { data: base } = await git.getCommit({ ...this.repo, commit_sha: input.baseSha });
    const { data: blob } = await git.createBlob({ ...this.repo, content: input.source, encoding: 'utf-8' });
    const { data: tree } = await git.createTree({
      ...this.repo, base_tree: base.tree.sha,
      tree: [{ path: input.file, mode: '100644', type: 'blob', sha: blob.sha }],
    });
    const { data: commit } = await git.createCommit({
      ...this.repo, message: input.title, tree: tree.sha, parents: [input.baseSha],
    });
    await this.validateCommit(input, commit.sha, blob.sha);
    // Only create: a racing writer wins, never overwrite it. Rerun to reconcile.
    await git.createRef({ ...this.repo, ref: `refs/heads/${input.branch}`, sha: commit.sha });
    return commit.sha;
  }

  async draft(input: Draft) {
    this.permitWrite();
    validate(revision.test(input.baseSha) && botBranch.test(input.branch) && input.branch !== this.options.branch,
      'Invalid base SHA or FlakeGuard branch');
    validate(testPath.test(input.file) && input.file.length <= 512 && input.source.trim() &&
      !input.source.includes('\0') && Buffer.byteLength(input.source) <= 1_048_576, 'Expected one vetted Java test');
    const { data: pulls } = await this.github.rest.pulls.list({
      ...this.repo, head: `${this.repo.owner}:${input.branch}`, state: 'all', per_page: 2,
    });
    const previous = pulls[0];
    validate(pulls.length <= 1 && (!previous || previous.state === 'open'), 'FlakeGuard PR closed or ambiguous; refusing duplicate');
    validate(await this.branchHead(this.options.branch) === input.baseSha, 'Base branch moved');
    let sha = await this.branchHead(input.branch);
    if (sha) {
      await this.validateCommit(input, sha);
    } else {
      validate(!previous, 'Existing PR is missing its branch');
      sha = await this.publishCommit(input);
    }
    const pull = previous ?? (await this.github.rest.pulls.create({
      ...this.repo, base: this.options.branch, head: input.branch, draft: true,
      title: input.title, body: input.body,
    })).data;
    validate(pull.state === 'open' && pull.head.sha === sha && pull.head.ref === input.branch &&
      pull.head.repo?.full_name === this.options.repository && pull.base.ref === this.options.branch &&
      pull.base.sha === input.baseSha, 'Unexpected pull request head or base');
    return { number: pull.number, url: pull.html_url, sha };
  }

  private async checkedPull(number: number, sha: string) {
    const { data: rules, headers } = await this.github.rest.repos.getBranchRules({
      ...this.repo, branch: this.options.branch, per_page: 100,
    });
    validate(!headers.link?.includes('rel="next"'), 'Incomplete branch rules');
    const expected: string[] = [];
    for (const rule of rules) {
      if (rule.type === 'required_status_checks') {
        validate(rule.parameters?.required_status_checks, 'Missing rule parameters');
        expected.push(...rule.parameters.required_status_checks.map(item => item.context));
      }
    }
    const data = await this.github.graphql<{ repository: { pullRequest: unknown } }>(inspectPr, { ...this.repo, number });
    const pull = prState.parse(data.repository.pullRequest);
    validate(pull.state === 'OPEN' && !pull.isCrossRepository && botBranch.test(pull.headRefName) &&
      pull.baseRefName === this.options.branch && pull.headRefOid === sha, 'Pull request head or base changed');
    validate(checksPassed(pull, expected), 'Required GitHub checks missing or unsuccessful');
    return pull;
  }

  async ready(pr: number, sha: string, body: string): Promise<boolean> {
    try {
      this.permitWrite();
      const gate = await this.gate(pr, sha);
      if (gate.status !== 'PASSED' || gate.issues.length) return false;
      let pull = await this.checkedPull(pr, sha);
      if (!pull.isDraft) return true;
      if (body && body !== pull.body) {
        await this.github.rest.pulls.update({ ...this.repo, pull_number: pr, body });
        pull = await this.checkedPull(pr, sha);
        if (!pull.isDraft) return true;
      }
      const result = await this.github.graphql<{
        markPullRequestReadyForReview: { pullRequest: { headRefOid: string; isDraft: boolean } };
      }>(`mutation($id: ID!) {
        markPullRequestReadyForReview(input: {pullRequestId: $id}) { pullRequest { headRefOid isDraft } }
      }`, { id: pull.id });
      const updated = result.markPullRequestReadyForReview.pullRequest;
      return updated.headRefOid === sha && updated.isDraft === false;
    } catch {
      // Missing permissions, inconclusive state or an ambiguous mutation result: never report success.
      return false;
    }
  }
}
