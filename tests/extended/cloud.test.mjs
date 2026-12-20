import assert from 'node:assert/strict';
import { test } from './context.mjs';
import { Cloud } from '../../packages/integrations/cloud.ts';
const baseSha = '1'.repeat(40);
const sha = '2'.repeat(40);
const blob = '3'.repeat(40);
const options = {
    repository: 'sample/app',
    branch: 'main',
    writes: true,
    apiLimit: 40
};
const draft = {
    branch: 'flakeguard/abc',
    baseSha,
    title: 'Stabilize clock',
    body: 'Draft evidence',
    file: 'src/test/java/pkg/ClockTest.java',
    source: 'class ClockTest {}\n'
};
const pr = {
    number: 7,
    state: 'open',
    html_url: 'https://github.com/sample/app/pull/7',
    head: {
        ref: draft.branch,
        sha,
        repo: {
            full_name: options.repository
        }
    },
    base: {
        ref: 'main',
        sha: baseSha
    }
};
const row = {
    key: '7',
    base: 'main',
    url: pr.html_url,
    commit: {
        sha
    },
    status: {
        qualityGateStatus: 'OK'
    }
};
const sonarList = 'GET /api/project_pull_requests/list';
const sonarIssues = 'GET /api/issues/search';
const api = '/repos/sample/app';
const pulls = `GET ${api}/pulls`;
const base = `GET ${api}/git/ref/heads/main`;
const head = `GET ${api}/git/ref/heads/${draft.branch}`;
const baseRef = {
    ref: 'refs/heads/main',
    object: {
        type: 'commit',
        sha: baseSha
    }
};
const headRef = {
    ref: `refs/heads/${draft.branch}`,
    object: {
        type: 'commit',
        sha
    }
};
const commit = {
    sha,
    parents: [
        {
            sha: baseSha
        }
    ],
    files: [
        {
            filename: draft.file,
            status: 'modified',
            sha: blob
        }
    ]
};
const rules = `GET ${api}/rules/branches/main`;
const graphql = 'POST /graphql';
const successful = {
    __typename: 'CheckRun',
    isRequired: true,
    status: 'COMPLETED',
    conclusion: 'SUCCESS',
    name: 'ci'
};
const pullState = {
    id: 'PR-id',
    state: 'OPEN',
    isCrossRepository: false,
    isDraft: true,
    headRefOid: sha,
    headRefName: draft.branch,
    body: draft.body,
    baseRefName: 'main',
    baseRef: {
        branchProtectionRule: {
            requiredStatusCheckContexts: [
                'ci'
            ]
        }
    },
    statusCheckRollup: {
        state: 'SUCCESS',
        contexts: {
            nodes: [
                successful
            ],
            pageInfo: {
                hasNextPage: false
            }
        }
    }
};
function graph(state) {
    return {
        data: {
            repository: {
                pullRequest: state
            }
        }
    };
}
function gateReplies(analysis = row, issues = []) {
    return [
        [
            sonarList,
            {
                pullRequests: [
                    analysis
                ]
            }
        ],
        [
            sonarIssues,
            {
                issues,
                paging: {
                    total: issues.length
                }
            }
        ],
        [
            sonarList,
            {
                pullRequests: [
                    analysis
                ]
            }
        ]
    ];
}
function isolate(t, script) {
    const original = process.env;
    process.env = {
        ...original,
        GITHUB_TOKEN: 'github-stub',
        GITHUB_ALLOWLIST: 'other/app, sample/app',
        DRY_RUN: 'false',
        ALLOW_GITHUB_WRITES: 'true',
        SONAR_HOST_URL: 'https://sonarcloud.io',
        SONAR_TOKEN: 'sonar-stub',
        SONAR_PROJECT_KEY: 'demo_project',
        SONAR_ORGANIZATION: 'demo'
    };
    const requests = [];
    t.after(()=>{
        process.env = original;
        assert.deepEqual(requests.map((r)=>r.route), script.map(([route])=>route));
    });
    t.mock.method(globalThis, 'fetch', async (input, init)=>{
        const url = new URL(input);
        const route = `${init.method ?? 'GET'} ${decodeURIComponent(url.pathname)}`;
        const reply = script[requests.length];
        requests.push({
            route,
            params: url.searchParams,
            body: JSON.parse(String(init.body ?? '{}'))
        });
        assert.ok(reply && reply[0] === route, `Unexpected call ${route}`);
        assert.equal(url.origin, url.pathname.startsWith('/api/') ? 'https://sonarcloud.io' : 'https://api.github.com');
        assert.equal(init.redirect, 'error');
        assert.ok(init.signal);
        return Response.json(reply[1], {
            status: reply[2] ?? 200
        });
    });
    return requests;
}
test('inspect returns the base head and a bounded failure list', async (t)=>{
    const run = {
        id: 19,
        head_sha: sha,
        name: 'CI',
        html_url: 'https://github.com/sample/app/actions/runs/19'
    };
    const calls = isolate(t, [
        [
            `GET ${api}/branches/main`,
            {
                commit: {
                    sha: baseSha
                }
            }
        ],
        [
            `GET ${api}/actions/runs`,
            {
                workflow_runs: [
                    run
                ]
            }
        ]
    ]);
    const result = await new Cloud({
        ...options,
        writes: false
    }).inspect();
    assert.deepEqual(result, {
        sha: baseSha,
        failures: [
            {
                id: 19,
                sha,
                name: 'CI',
                url: run.html_url
            }
        ]
    });
    assert.equal(calls[1]?.params.get('status'), 'failure');
    assert.equal(calls[1]?.params.get('branch'), 'main');
});
test('connectivity checks the configured organization and project', async (t)=>{
    isolate(t, [
        [
            'GET /api/components/show',
            {
                component: {
                    key: 'demo_project',
                    organization: 'demo'
                }
            }
        ]
    ]);
    assert.match(await new Cloud(options).sonarDoctor(), /demo\/demo_project/);
});
test('a real matching gate includes unresolved PR findings, not main branch findings', async (t)=>{
    const failed = {
        ...row,
        status: {
            qualityGateStatus: 'ERROR'
        }
    };
    const calls = isolate(t, gateReplies(failed, [
        {
            key: 'AX1',
            rule: 'java:S2',
            message: 'Fix clock'
        }
    ]));
    const result = await new Cloud(options).gate(7, sha);
    assert.equal(result.status, 'FAILED');
    assert.deepEqual(result.issues, [
        'AX1 java:S2: Fix clock'
    ]);
    assert.deepEqual(Object.fromEntries(calls[1].params), {
        componentKeys: 'demo_project',
        organization: 'demo',
        pullRequest: '7',
        resolved: 'false',
        ps: '100'
    });
});
test('missing, stale or moving SonarCloud analyses never turn green', async (t)=>{
    const stale = {
        ...row,
        commit: {
            sha: baseSha
        }
    };
    isolate(t, [
        [
            sonarList,
            {
                pullRequests: []
            }
        ],
        [
            sonarList,
            {
                pullRequests: [
                    stale
                ]
            }
        ],
        ...gateReplies().slice(0, 2),
        [
            sonarList,
            {
                pullRequests: [
                    stale
                ]
            }
        ]
    ]);
    const cloud = new Cloud(options);
    for(let i = 0; i < 3; i++)assert.equal((await cloud.gate(7, sha)).status, 'PENDING');
});
test('unknown hosts, invalid responses, throttling and exhausted budgets fail closed', async (t)=>{
    isolate(t, [
        [
            sonarList,
            {}
        ],
        [
            sonarList,
            {
                message: 'private error text'
            },
            429
        ]
    ]);
    const cloud = new Cloud(options);
    process.env.SONAR_HOST_URL = 'https://sonarcloud.io.invalid';
    assert.equal((await cloud.gate(7, sha)).status, 'UNAVAILABLE');
    delete process.env.SONAR_HOST_URL;
    for(let i = 0; i < 3; i++){
        const result = await cloud.gate(7, sha);
        assert.equal(result.status, 'UNAVAILABLE');
        assert.doesNotMatch(JSON.stringify(result), /private error text|sonar-stub/);
    }
});
test('only transient reads retry, and retries count against the API budget', async (t)=>{
    isolate(t, [
        [
            sonarList,
            {},
            503
        ],
        [
            sonarList,
            {
                pullRequests: []
            }
        ]
    ]);
    const cloud = new Cloud({
        ...options,
        apiLimit: 2
    });
    assert.equal((await cloud.gate(7, sha)).status, 'PENDING');
    assert.equal((await cloud.gate(7, sha)).status, 'UNAVAILABLE');
});
test('every write requires explicit flags, token and exact allowlisted repository', async (t)=>{
    isolate(t, []);
    for (const [name, value] of Object.entries({
        DRY_RUN: 'False',
        ALLOW_GITHUB_WRITES: '1',
        GITHUB_ALLOWLIST: 'sample/app2,other/sample/app',
        GITHUB_TOKEN: ''
    })){
        const saved = process.env[name];
        process.env[name] = value;
        const cloud = new Cloud(options);
        await assert.rejects(cloud.draft(draft), /disabled/);
        assert.equal(await cloud.ready(7, sha, 'evidence'), false);
        process.env[name] = saved;
    }
    await assert.rejects(new Cloud({
        ...options,
        writes: false
    }).draft(draft), /disabled/);
    const cloud = new Cloud(options);
    await assert.rejects(cloud.draft({
        ...draft,
        branch: 'main'
    }), /branch/);
    for (const file of [
        'src/main/java/App.java',
        'src/test/java/../../App.java',
        '.github/workflows/ci.yml'
    ]){
        await assert.rejects(cloud.draft({
            ...draft,
            file
        }), /test/);
    }
});
test('new draft publishes one verified file through create-only Git objects and ref', async (t)=>{
    const calls = isolate(t, [
        [
            pulls,
            []
        ],
        [
            base,
            baseRef
        ],
        [
            head,
            {},
            404
        ],
        [
            `GET ${api}/git/commits/${baseSha}`,
            {
                tree: {
                    sha: 'base-tree'
                }
            }
        ],
        [
            `POST ${api}/git/blobs`,
            {
                sha: blob
            }
        ],
        [
            `POST ${api}/git/trees`,
            {
                sha: 'new-tree'
            }
        ],
        [
            `POST ${api}/git/commits`,
            {
                sha
            }
        ],
        [
            `GET ${api}/commits/${sha}`,
            commit
        ],
        [
            `POST ${api}/git/refs`,
            headRef
        ],
        [
            `POST ${api}/pulls`,
            pr
        ]
    ]);
    const result = await new Cloud(options).draft(draft);
    assert.deepEqual(result, {
        number: 7,
        url: pr.html_url,
        sha
    });
    assert.equal(calls[0].params.get('state'), 'all');
    assert.equal(calls[0].params.get('head'), `sample:${draft.branch}`);
    assert.deepEqual(calls[5].body, {
        base_tree: 'base-tree',
        tree: [
            {
                path: draft.file,
                mode: '100644',
                type: 'blob',
                sha: blob
            }
        ]
    });
    assert.deepEqual(calls[6].body.parents, [
        baseSha
    ]);
    assert.deepEqual(calls[8].body, {
        ref: headRef.ref,
        sha
    });
    assert.equal(calls[9].body.draft, true);
});
function existing(pull, content = draft.source) {
    return [
        [
            pulls,
            pull ? [
                pull
            ] : []
        ],
        [
            base,
            baseRef
        ],
        [
            head,
            headRef
        ],
        [
            `GET ${api}/commits/${sha}`,
            commit
        ],
        [
            `GET ${api}/git/blobs/${blob}`,
            {
                encoding: 'base64',
                content: Buffer.from(content).toString('base64')
            }
        ]
    ];
}
test('resume after a ref or PR write validates the exact content and never duplicates either', async (t)=>{
    isolate(t, [
        ...existing(null),
        [
            `POST ${api}/pulls`,
            pr
        ],
        ...existing(pr)
    ]);
    const first = await new Cloud(options).draft(draft);
    assert.deepEqual(await new Cloud(options).draft(draft), first);
});
test('uncertain PR creation is not retried and error details are not exposed', async (t)=>{
    isolate(t, [
        ...existing(null),
        [
            `POST ${api}/pulls`,
            {
                message: 'private response'
            },
            503
        ]
    ]);
    await assert.rejects(new Cloud(options).draft(draft), (error)=>{
        assert.match(String(error), /503/);
        assert.doesNotMatch(JSON.stringify(error), /private response|github-stub|Draft evidence/);
        return true;
    });
});
test('closed, mismatched and contaminated branches are not republished', async (t)=>{
    isolate(t, [
        [
            pulls,
            [
                {
                    ...pr,
                    state: 'closed'
                }
            ]
        ],
        ...existing(null, 'unvetted'),
        ...existing({
            ...pr,
            head: {
                ...pr.head,
                sha: baseSha
            }
        }),
        [
            pulls,
            []
        ],
        [
            base,
            baseRef
        ],
        [
            head,
            headRef
        ],
        [
            `GET ${api}/commits/${sha}`,
            {
                ...commit,
                files: [
                    ...commit.files,
                    {}
                ]
            }
        ],
        [
            pulls,
            []
        ],
        [
            base,
            {
                ...baseRef,
                object: {
                    type: 'commit',
                    sha
                }
            }
        ]
    ]);
    const cloud = new Cloud(options);
    for (const reason of [
        /closed/,
        /content/,
        /head or base/,
        /single modified/,
        /Base branch moved/
    ]){
        await assert.rejects(cloud.draft(draft), reason);
    }
});
test('ready rechecks both providers and confirms the mutation head, never merges', async (t)=>{
    const calls = isolate(t, [
        ...gateReplies(),
        [
            rules,
            []
        ],
        [
            graphql,
            graph(pullState)
        ],
        [
            `PATCH ${api}/pulls/7`,
            pr
        ],
        [
            rules,
            []
        ],
        [
            graphql,
            graph(pullState)
        ],
        [
            graphql,
            {
                data: {
                    markPullRequestReadyForReview: {
                        pullRequest: {
                            isDraft: false,
                            headRefOid: sha
                        }
                    }
                }
            }
        ]
    ]);
    assert.equal(await new Cloud(options).ready(7, sha, 'Final evidence'), true);
    assert.deepEqual(calls[5].body, {
        body: 'Final evidence'
    });
    assert.match(String(calls.at(-1).body.query), /markPullRequestReadyForReview/);
    assert.doesNotMatch(JSON.stringify(calls), /mergePullRequest/);
});
test('failed gate, findings, missing checks, pending checks and moved head all leave draft alone', async (t)=>{
    const pending = {
        ...successful,
        status: 'IN_PROGRESS',
        conclusion: null
    };
    const rollup = {
        state: 'SUCCESS',
        contexts: {
            nodes: [
                pending
            ],
            pageInfo: {
                hasNextPage: false
            }
        }
    };
    const missing = [
        {
            type: 'required_status_checks',
            parameters: {
                required_status_checks: [
                    {
                        context: 'security'
                    }
                ]
            }
        }
    ];
    isolate(t, [
        ...gateReplies({
            ...row,
            status: {
                qualityGateStatus: 'ERROR'
            }
        }),
        ...gateReplies(row, [
            {
                key: 'AX',
                message: 'new issue'
            }
        ]),
        ...gateReplies(),
        [
            rules,
            missing
        ],
        [
            graphql,
            graph(pullState)
        ],
        ...gateReplies(),
        [
            rules,
            []
        ],
        [
            graphql,
            graph({
                ...pullState,
                statusCheckRollup: rollup
            })
        ],
        ...gateReplies(),
        [
            rules,
            []
        ],
        [
            graphql,
            graph({
                ...pullState,
                headRefOid: baseSha
            })
        ]
    ]);
    const cloud = new Cloud(options);
    for(let i = 0; i < 5; i++)assert.equal(await cloud.ready(7, sha, draft.body), false);
});
