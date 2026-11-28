/**
 * v1.7 acceptance tests — only GitHub-repo workspaces in the panel dropdown.
 *
 * Contract: REQUIREMENTS.md "v1.7 increment — only GitHub-repo workspaces in the
 * dropdown" (§31 Host discovery + local JSON cache, §32 Client dropdown filter,
 * §33 acceptance criteria). NEW suite; existing frozen test files, fixtures and
 * scripts/run-tests.mjs are only touched by the approved v1.7 revisions.
 *
 * RED classes this file deliberately produces against the pre-v1.7 source:
 *   - missing `githubActions.workspaces` handler / route (assertion failures);
 *   - missing detection cache reuse / signature invalidation / pruning;
 *   - missing `src/workspace-cache.js` module or its export, surfaced through a
 *     LOCALIZED dynamic import so the rest of this suite still executes;
 *   - unfiltered dropdown and snapshot reads for excluded workspaces.
 *
 * No network, no real DOM, and no real `$DSH_HOME`: every workspace cache used
 * by the Host tests is an injected in-memory fake, and the JSON cache module is
 * exercised only in fresh temporary directories.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { apply, createHandlers } from '../src/index.js';
import {
  NOW,
  baseConfig,
  checkoutFixture,
  credentialFixture,
  expectError,
  githubFixture,
  invoke,
  workspaceEntity,
  workspaceRegistry,
} from './fixtures/host-harness.mjs';
import { createHarness, plain, text, visit } from './fixtures/client-harness.mjs';

const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/;
const CHECKED_AT = '2026-01-02T03:04:05.000Z';
const ENTRY_KEYS = ['checkedAt', 'path', 'repo', 'repoStatus', 'title', 'workspaceId'];
const ERROR_ENTRY_KEYS = [
  'checkedAt',
  'error',
  'path',
  'repo',
  'repoStatus',
  'title',
  'workspaceId',
];

/* ------------------------------------------------------------------ */
/* Local host helpers (the shared host harness cannot inject a cache)   */
/* ------------------------------------------------------------------ */

function gitConfig(remoteUrl) {
  return [
    '[core]',
    '\trepositoryformatversion = 0',
    '[remote "origin"]',
    `\turl = ${remoteUrl}`,
    '\tfetch = +refs/heads/*:refs/remotes/origin/*',
    '',
  ].join('\n');
}

/** An in-memory stand-in for the JSON workspace cache seam. */
function memoryWorkspaceCache() {
  let current;
  const stats = { loads: 0, saves: 0, saved: [] };
  const clone = (value) =>
    value === undefined ? undefined : JSON.parse(JSON.stringify(value));

  return {
    async load() {
      stats.loads += 1;

      return clone(current);
    },
    async save(value) {
      stats.saves += 1;
      current = clone(value);
      stats.saved.push(clone(value));
    },
    stats,
    get current() {
      return current;
    },
  };
}

/** A workspace registry whose list can change between calls. */
function mutableRegistry(entries) {
  let current = [...entries];
  const find = (id) =>
    current.find((entry) => entry.id === id || entry.workspaceId === id);

  return {
    list: () => [...current],
    get: (id) => find(id),
    resolveByPath: async (path) => current.find((entry) => entry.path === path),
    set: (next) => {
      current = [...next];
    },
  };
}

/**
 * Route `(cwd, args)` to a per-directory fake git. `calls` records every
 * invocation; `detections()` counts the `git remote -v` probes, one per
 * repository detection.
 */
function routedGit(routes) {
  const calls = [];

  return {
    calls,
    async run(cwd, args) {
      calls.push({ cwd, args: [...args] });

      const route = routes.get(cwd);

      if (typeof route === 'function') return await route(cwd, args);

      return {
        stdout: '',
        stderr: `unexpected git invocation in ${cwd}: git ${args.join(' ')}`,
        exitCode: 128,
      };
    },
    detections() {
      return calls.filter(
        (call) => call.args.includes('remote') && call.args.includes('-v'),
      ).length;
    },
  };
}

function workspaceHandlers({ workspaces, gitRun, cache, credentials = credentialFixture() }) {
  const github = githubFixture(() => {
    throw new Error('the workspaces RPC must not issue a GitHub HTTP request');
  });
  const handlers = createHandlers({
    config: baseConfig(),
    credentials,
    workspaces,
    gitRun,
    githubFetch: github.fetch,
    now: () => NOW,
    workspaceCache: cache,
  });

  return { handlers, github };
}

/* ------------------------------------------------------------------ */
/* §31 — Host discovery route                                          */
/* ------------------------------------------------------------------ */

test('githubActions.workspaces validates its payload and lists every registry workspace with per-entry statuses (§31)', async (t) => {
  const ok = await checkoutFixture({
    remotes: [['origin', 'https://github.com/octo/one.git']],
  });
  const noCheckout = await checkoutFixture({ checkout: false });
  const broken = await checkoutFixture({ remotes: [] });

  t.after(ok.cleanup);
  t.after(noCheckout.cleanup);
  t.after(broken.cleanup);

  await writeFile(
    join(ok.dir, '.git', 'config'),
    gitConfig('https://github.com/octo/one.git'),
  );
  await writeFile(
    join(broken.dir, '.git', 'config'),
    gitConfig('https://github.com/octo/one.git'),
  );

  const git = routedGit(
    new Map([
      [ok.dir, ok.run],
      [
        broken.dir,
        async (cwd, args) =>
          args.includes('remote')
            ? { stdout: '', stderr: 'fatal: bad config line 1', exitCode: 128 }
            : broken.run(cwd, args),
      ],
    ]),
  );
  const workspaces = workspaceRegistry([
    workspaceEntity(ok.dir, { id: 'ws-ok', workspaceId: 'ws-ok', title: 'Alpha' }),
    workspaceEntity(noCheckout.dir, {
      id: 'ws-no',
      workspaceId: 'ws-no',
      title: 'Beta',
    }),
    workspaceEntity('', { id: 'ws-bad', workspaceId: 'ws-bad', title: 'Broken path' }),
    workspaceEntity(broken.dir, {
      id: 'ws-broken',
      workspaceId: 'ws-broken',
      title: 'Broken git',
    }),
  ]);
  const { handlers, github } = workspaceHandlers({
    workspaces,
    gitRun: git.run,
    cache: memoryWorkspaceCache(),
    credentials: credentialFixture(), // signed out: §31 requires no auth
  });

  const value = await invoke(handlers, 'workspaces', {});

  assert.ok(value !== null && typeof value === 'object', 'the value is an object');
  assert.deepEqual(Object.keys(value).sort(), ['checkedAt', 'items']);
  assert.ok(Array.isArray(value.items), 'items is an array');
  assert.match(value.checkedAt, ISO);

  assert.equal(value.items.length, 4, 'every registry workspace appears once');
  assert.deepEqual(
    value.items.map((item) => item.workspaceId),
    ['ws-ok', 'ws-no', 'ws-bad', 'ws-broken'],
    'registry order is preserved',
  );
  assert.deepEqual(
    value.items.map((item) => item.title),
    ['Alpha', 'Beta', 'Broken path', 'Broken git'],
  );
  assert.deepEqual(
    value.items.map((item) => item.path),
    [ok.dir, noCheckout.dir, '', broken.dir],
  );
  assert.deepEqual(
    value.items.map((item) => item.repoStatus),
    ['ok', 'no-checkout', 'error', 'error'],
  );
  assert.deepEqual(
    value.items.map((item) => Object.keys(item).sort()),
    [ENTRY_KEYS, ENTRY_KEYS, ERROR_ENTRY_KEYS, ERROR_ENTRY_KEYS],
    'the entry shape is the §31 interface (error only on error entries)',
  );

  for (const item of value.items) assert.match(item.checkedAt, ISO);

  const [repoEntry, noCheckoutEntry, badPathEntry, brokenEntry] = value.items;

  assert.deepEqual(repoEntry.repo, {
    host: 'github.com',
    owner: 'octo',
    name: 'one',
    slug: 'octo/one',
    webUrl: 'https://github.com/octo/one',
    defaultBranch: null,
    source: 'remote',
  });
  assert.equal(noCheckoutEntry.repo, null);
  assert.equal(badPathEntry.repo, null);
  assert.equal(typeof badPathEntry.error, 'string');
  assert.ok(badPathEntry.error.length > 0, 'an unusable path has a short error string');
  assert.equal(brokenEntry.repo, null);
  assert.equal(typeof brokenEntry.error, 'string');
  assert.ok(brokenEntry.error.length > 0, 'a no-git inspection becomes a per-entry error');

  assert.equal(github.calls.length, 0, 'no GitHub HTTP request is issued');
  assert.equal(
    git.calls.some((call) => call.cwd === ''),
    false,
    'an unusable path is never handed to git',
  );

  for (const payload of [
    null,
    [],
    'workspaces',
    42,
    { refresh: 'true' },
    { refresh: 1 },
    { refresh: null },
  ]) {
    await expectError(handlers, 'workspaces', payload, 'invalid-input');
  }
});

test('an unchanged workspace list reuses the detection cache with zero git calls, refresh re-detects, and no-checkout entries are cached (§31)', async (t) => {
  const ok = await checkoutFixture({
    remotes: [['origin', 'https://github.com/octo/one.git']],
  });
  const noCheckout = await checkoutFixture({ checkout: false });

  t.after(ok.cleanup);
  t.after(noCheckout.cleanup);

  await writeFile(
    join(ok.dir, '.git', 'config'),
    gitConfig('https://github.com/octo/one.git'),
  );

  const git = routedGit(new Map([[ok.dir, ok.run]]));
  const cache = memoryWorkspaceCache();
  const workspaces = workspaceRegistry([
    workspaceEntity(ok.dir, { id: 'ws-ok', workspaceId: 'ws-ok', title: 'Alpha' }),
    workspaceEntity(noCheckout.dir, { id: 'ws-no', workspaceId: 'ws-no', title: 'Beta' }),
  ]);
  const { handlers, github } = workspaceHandlers({ workspaces, gitRun: git.run, cache });

  const first = await invoke(handlers, 'workspaces', {});

  assert.deepEqual(
    first.items.map((item) => item.repoStatus),
    ['ok', 'no-checkout'],
  );
  assert.equal(git.detections(), 1, 'the first call detects the checkout once');

  const persisted = JSON.stringify(cache.current);

  assert.ok(persisted.includes('ws-no'), 'the no-checkout workspace is cached');
  assert.ok(persisted.includes('no-checkout'), 'its repoStatus is cached');

  const gitCallsAfterFirst = git.calls.length;
  const second = await invoke(handlers, 'workspaces', {});

  assert.deepEqual(second.items, first.items, 'the cached list is returned unchanged');
  assert.equal(git.detections(), 1, 'a second unchanged call re-runs no detection');
  assert.equal(
    git.calls.length,
    gitCallsAfterFirst,
    'a second unchanged call invokes git zero times in total (the signature needs no git)',
  );

  const forced = await invoke(handlers, 'workspaces', { refresh: true });

  assert.equal(git.detections(), 2, 'refresh: true re-detects every workspace');
  assert.deepEqual(
    forced.items.map((item) => item.workspaceId),
    ['ws-ok', 'ws-no'],
  );

  const notForced = await invoke(handlers, 'workspaces', { refresh: false });

  assert.equal(git.detections(), 2, 'only the literal true forces a re-check');
  assert.deepEqual(notForced.items, first.items);
  assert.equal(github.calls.length, 0);
});

test('a changed checkout signature re-detects the workspace while an unchanged signature stays cached (§31)', async (t) => {
  const remotes = [['origin', 'https://github.com/octo/one.git']];
  const ws = await checkoutFixture({ remotes });

  t.after(ws.cleanup);

  await writeFile(
    join(ws.dir, '.git', 'config'),
    gitConfig('https://github.com/octo/one.git'),
  );

  const git = routedGit(new Map([[ws.dir, ws.run]]));
  const cache = memoryWorkspaceCache();
  const workspaces = workspaceRegistry([
    workspaceEntity(ws.dir, { id: 'ws-1', workspaceId: 'ws-1', title: 'One' }),
  ]);
  const { handlers } = workspaceHandlers({ workspaces, gitRun: git.run, cache });

  const first = await invoke(handlers, 'workspaces', {});

  assert.equal(first.items[0].repo.slug, 'octo/one');
  assert.equal(git.detections(), 1);

  const callsBeforeUnchanged = git.calls.length;
  const unchanged = await invoke(handlers, 'workspaces', {});

  assert.equal(git.detections(), 1, 'an unchanged .git/config stays cached');
  assert.equal(git.calls.length, callsBeforeUnchanged, 'no git process is spawned');
  assert.deepEqual(unchanged.items, first.items);

  // Editing the effective git config changes the checkout signature.
  await writeFile(
    join(ws.dir, '.git', 'config'),
    gitConfig('https://github.com/octo/two.git'),
  );
  remotes.splice(0, remotes.length, ['origin', 'https://github.com/octo/two.git']);

  const changed = await invoke(handlers, 'workspaces', {});

  assert.equal(git.detections(), 2, 'a changed signature re-runs detection');
  assert.equal(changed.items[0].repo.slug, 'octo/two');

  const cachedAgain = await invoke(handlers, 'workspaces', {});

  assert.equal(git.detections(), 2, 'the re-detected entry is cached again');
  assert.deepEqual(cachedAgain.items, changed.items);
});

test('an unusable workspace cache degrades to detection and never fails the workspaces RPC (§31)', async (t) => {
  const ws = await checkoutFixture({
    remotes: [['origin', 'https://github.com/octo/one.git']],
  });

  t.after(ws.cleanup);

  await writeFile(
    join(ws.dir, '.git', 'config'),
    gitConfig('https://github.com/octo/one.git'),
  );

  const git = routedGit(new Map([[ws.dir, ws.run]]));
  const workspaces = workspaceRegistry([
    workspaceEntity(ws.dir, { id: 'ws-1', workspaceId: 'ws-1', title: 'One' }),
  ]);
  const cases = [
    [
      'load throws',
      {
        load: async () => {
          throw new Error('EACCES: permission denied, open workspace-repos.json');
        },
        save: async () => {},
      },
    ],
    [
      'load returns malformed data',
      { load: async () => 'not a cache object', save: async () => {} },
    ],
    [
      'save throws',
      {
        load: async () => undefined,
        save: async () => {
          throw new Error('EROFS: read-only file system');
        },
      },
    ],
  ];

  for (const [name, cache] of cases) {
    const { handlers } = workspaceHandlers({ workspaces, gitRun: git.run, cache });
    const value = await invoke(handlers, 'workspaces', {});

    assert.equal(value.items.length, 1, name);
    assert.equal(value.items[0].workspaceId, 'ws-1', name);
    assert.equal(value.items[0].repoStatus, 'ok', name);
    assert.equal(value.items[0].repo.slug, 'octo/one', name);
  }

  assert.equal(git.detections(), 3, 'each unusable cache degrades to a detection');
});

test('the detection cache persists across handler instances and prunes removed workspaces on the next save (§31)', async (t) => {
  const remotes = [['origin', 'https://github.com/octo/one.git']];
  const ws = await checkoutFixture({ remotes });
  const gone = await checkoutFixture({ checkout: false });

  t.after(ws.cleanup);
  t.after(gone.cleanup);

  await writeFile(
    join(ws.dir, '.git', 'config'),
    gitConfig('https://github.com/octo/one.git'),
  );

  const git = routedGit(new Map([[ws.dir, ws.run]]));
  const cache = memoryWorkspaceCache();
  const registry = mutableRegistry([
    workspaceEntity(ws.dir, { id: 'ws-1', workspaceId: 'ws-1', title: 'One' }),
    workspaceEntity(gone.dir, { id: 'ws-2', workspaceId: 'ws-2', title: 'Two' }),
  ]);
  const makeHandlers = () => workspaceHandlers({ workspaces: registry, gitRun: git.run, cache });

  const first = makeHandlers().handlers;
  const firstValue = await invoke(first, 'workspaces', {});

  assert.deepEqual(
    firstValue.items.map((item) => item.workspaceId),
    ['ws-1', 'ws-2'],
  );
  assert.equal(git.detections(), 1);

  const secondHandler = makeHandlers().handlers;
  const gitCallsBeforeReload = git.calls.length;
  const secondValue = await invoke(secondHandler, 'workspaces', {});

  assert.equal(git.detections(), 1, 'a new handler instance reuses the persisted JSON cache');
  assert.equal(
    git.calls.length,
    gitCallsBeforeReload,
    'reusing the persisted cache invokes git zero times',
  );
  assert.deepEqual(secondValue.items, firstValue.items);

  // Remove ws-2 and change ws-1's remote so the forced re-check must update and
  // save the entry, which is "the next save" that prunes removed workspaces.
  registry.set([workspaceEntity(ws.dir, { id: 'ws-1', workspaceId: 'ws-1', title: 'One' })]);
  await writeFile(
    join(ws.dir, '.git', 'config'),
    gitConfig('https://github.com/octo/two.git'),
  );
  remotes.splice(0, remotes.length, ['origin', 'https://github.com/octo/two.git']);

  const thirdValue = await invoke(secondHandler, 'workspaces', { refresh: true });

  assert.equal(thirdValue.items.length, 1);
  assert.equal(thirdValue.items[0].repo.slug, 'octo/two');
  assert.equal(git.detections(), 2);

  const saved = JSON.stringify(cache.current);

  assert.ok(saved.includes('ws-1'), 'the surviving workspace stays cached');
  assert.equal(saved.includes('ws-2'), false, 'the removed workspace is pruned on save');
});

test('apply registers the authenticated workspaces route with the frozen envelope (§31)', async (t) => {
  const home = await mkdtemp(join(tmpdir(), 'dsh-github-actions-home-'));
  const previousHome = process.env.DSH_HOME;

  process.env.DSH_HOME = home;
  t.after(async () => {
    if (previousHome === undefined) delete process.env.DSH_HOME;
    else process.env.DSH_HOME = previousHome;
    await rm(home, { recursive: true, force: true });
  });

  const originalFetch = globalThis.fetch;
  const fetchCalls = [];

  globalThis.fetch = async (...args) => {
    fetchCalls.push(args);
    throw new Error('this contract test must not reach the real network');
  };
  t.after(() => {
    globalThis.fetch = originalFetch;
  });

  const routes = new Map();
  const ctx = {
    connection: {
      fetch: {
        register: (route) => {
          routes.set(route.path, route);

          return () => routes.delete(route.path);
        },
      },
    },
    credentials: credentialFixture(),
    workspaceRegistry: workspaceRegistry([]),
    get: (name) => {
      if (name === 'configEditor') return undefined;
      if (name === 'workspaceRegistry') return ctx.workspaceRegistry;
      if (name === 'credentials') return ctx.credentials;
      if (name === 'connection') return ctx.connection;

      return undefined;
    },
    effect: (fn) => {
      const cleanup = fn();

      return cleanup ?? (() => {});
    },
    on: () => () => {},
    logger: { info() {}, warn() {}, error() {}, debug() {} },
  };

  await apply(ctx, baseConfig());

  const route = routes.get('/api/githubActions.workspaces');

  assert.ok(route, 'apply must register the eighth route /api/githubActions.workspaces');
  assert.equal(route.path, '/api/githubActions.workspaces');
  assert.deepEqual(route.methods, ['POST']);
  assert.equal(route.requestBody, 'buffered');
  assert.equal(typeof route.fetch, 'function');

  const response = await route.fetch(
    new Request('http://localhost/api/githubActions.workspaces', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: 'not json',
    }),
  );

  assert.equal(response.status, 400, 'a malformed envelope is HTTP 400');
  assert.ok((await response.text()).length > 0);
  assert.equal(fetchCalls.length, 0, 'no network call is made');
});

/* ------------------------------------------------------------------ */
/* §31 — src/workspace-cache.js (localized dynamic import)             */
/* ------------------------------------------------------------------ */

// The module does not exist before v1.7. A localized dynamic import turns the
// absent module into a behavioral/export-absence RED for these tests while the
// rest of the suite still runs (no top-level ERR_MODULE_NOT_FOUND).
let workspaceCacheModuleLoad;

function loadWorkspaceCacheModule() {
  workspaceCacheModuleLoad ??= import('../src/workspace-cache.js').then(
    (module) => ({ module }),
    (error) => ({ error }),
  );

  return workspaceCacheModuleLoad;
}

async function requireCreateJsonWorkspaceCache() {
  const loaded = await loadWorkspaceCacheModule();

  if (loaded.error !== undefined) {
    const detail = loaded.error?.code ?? loaded.error?.message ?? String(loaded.error);

    assert.fail(
      `src/workspace-cache.js must exist and load (${detail}); §31 requires createJsonWorkspaceCache({ filePath, fs? })`,
    );
  }

  assert.equal(
    typeof loaded.module.createJsonWorkspaceCache,
    'function',
    'src/workspace-cache.js must export createJsonWorkspaceCache({ filePath, fs? })',
  );

  return loaded.module.createJsonWorkspaceCache;
}

async function tempDir(t) {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-github-actions-cache-'));

  t.after(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  return dir;
}

test('the JSON workspace cache round-trips saved entries and leaves no temporary file (§31)', async (t) => {
  const create = await requireCreateJsonWorkspaceCache();
  const dir = await tempDir(t);
  const filePath = join(dir, 'workspace-repos.json');
  const cache = create({ filePath });
  const value = {
    entries: {
      'ws-1': {
        path: '/repo',
        repoStatus: 'ok',
        repo: {
          host: 'github.com',
          owner: 'octo',
          name: 'one',
          slug: 'octo/one',
          webUrl: 'https://github.com/octo/one',
          defaultBranch: null,
          source: 'remote',
        },
        checkedAt: CHECKED_AT,
        signature: 'abc123',
      },
    },
    savedAt: CHECKED_AT,
  };

  await cache.save(value);

  assert.deepEqual(await cache.load(), value);
  assert.deepEqual(JSON.parse(await readFile(filePath, 'utf8')), value);
  assert.deepEqual(
    await readdir(dir),
    ['workspace-repos.json'],
    'the atomic write leaves no temporary file behind',
  );
});

test('the JSON workspace cache ignores missing, malformed, and unreadable files (§31)', async (t) => {
  const create = await requireCreateJsonWorkspaceCache();
  const dir = await tempDir(t);
  const filePath = join(dir, 'workspace-repos.json');
  const cache = create({ filePath });

  assert.equal(await cache.load(), undefined, 'a missing cache is empty');

  await writeFile(filePath, '{ this is not json');
  assert.equal(await cache.load(), undefined, 'a malformed cache is empty');

  await rm(filePath);
  await mkdir(filePath);
  assert.equal(await cache.load(), undefined, 'an unreadable cache is empty');
});

test('the JSON workspace cache creates the nested state directory on save (§31)', async (t) => {
  const create = await requireCreateJsonWorkspaceCache();
  const dir = await tempDir(t);
  const filePath = join(dir, 'state', 'github-actions', 'workspace-repos.json');
  const cache = create({ filePath });

  await cache.save({ entries: {} });

  assert.deepEqual(await cache.load(), { entries: {} });
  assert.deepEqual(await readdir(join(dir, 'state', 'github-actions')), [
    'workspace-repos.json',
  ]);
});

test('the JSON workspace cache write is best-effort and never throws (§31)', async (t) => {
  const create = await requireCreateJsonWorkspaceCache();
  const dir = await tempDir(t);
  const blocker = join(dir, 'blocker');

  await writeFile(blocker, 'a file, not a directory');

  const filePath = join(blocker, 'workspace-repos.json');
  const cache = create({ filePath });

  await assert.doesNotReject(() => cache.save({ entries: {} }));
  assert.equal(await cache.load(), undefined);
});

/* ------------------------------------------------------------------ */
/* §32 — Client dropdown filter                                        */
/* ------------------------------------------------------------------ */

const AUTH = {
  signedIn: true,
  login: 'octocat',
  scopes: ['repo'],
  clientIdConfigured: true,
};

function shellWorkspace(id, title) {
  return { workspaceId: id, title, path: `/${id}`, sessionIds: [] };
}

function githubRepo(slug) {
  const [owner, name] = slug.split('/');

  return {
    host: 'github.com',
    owner,
    name,
    slug,
    webUrl: `https://github.com/${slug}`,
    defaultBranch: null,
    source: 'remote',
  };
}

function discoveryEntry(id, title, repoStatus, repo = null) {
  return {
    workspaceId: id,
    title,
    path: `/${id}`,
    repoStatus,
    repo,
    checkedAt: CHECKED_AT,
  };
}

function discoveryValue(items) {
  return { items, checkedAt: CHECKED_AT };
}

function readySnapshot(workspaceId, overrides = {}) {
  return {
    workspace: {
      id: workspaceId,
      title: `Project ${workspaceId}`,
      path: `/${workspaceId}`,
    },
    repo: githubRepo('octo/hello'),
    repoStatus: 'ok',
    auth: AUTH,
    runs: [],
    history: [],
    fetchedAt: CHECKED_AT,
    stale: false,
    ...overrides,
  };
}

/**
 * A controllable client RPC. `discovery` is either a value (an envelope) or a
 * function returning a promise/envelope; `snapshotFor(workspaceId)` builds the
 * snapshot value.
 */
function clientRpc({ discovery, snapshotFor } = {}) {
  const calls = [];

  async function rpc(channel, method, payload = {}) {
    assert.equal(channel, '/api', 'all client traffic uses the authenticated /api bridge');

    calls.push({ channel, method, payload: plain(payload ?? {}) });

    if (method === 'githubActions.status') return { ok: true, value: AUTH };

    if (method === 'githubActions.workspaces') {
      if (typeof discovery === 'function') return await discovery(payload);

      return discovery;
    }

    if (method === 'githubActions.snapshot') {
      const id = payload?.workspaceId;
      const value =
        typeof snapshotFor === 'function' ? snapshotFor(id) : readySnapshot(id);

      return { ok: true, value };
    }

    throw new Error(`unexpected RPC method ${method}`);
  }

  return { rpc, calls };
}

function deferred() {
  const entry = { settled: false };

  entry.promise = new Promise((resolve, reject) => {
    entry.resolve = (value) => {
      if (entry.settled) return;
      entry.settled = true;
      resolve(value);
    };
    entry.reject = (error) => {
      if (entry.settled) return;
      entry.settled = true;
      reject(error);
    };
  });

  return entry;
}

function discoveryCalls(rpc) {
  return rpc.calls.filter((call) => call.method === 'githubActions.workspaces');
}

function snapshotCalls(rpc) {
  return rpc.calls
    .filter((call) => call.method === 'githubActions.snapshot')
    .map((call) => call.payload);
}

function selectsIn(tree) {
  return visit(tree, (node) => node.type === 'select');
}

function optionsIn(select) {
  return visit(select, (node) => node.type === 'option');
}

/** Text rendered directly by a node (not by its element children). */
function directText(node) {
  const children = node !== null && typeof node === 'object' ? node.children : undefined;
  const list = Array.isArray(children) ? children : children === undefined ? [] : [children];

  return list
    .filter((child) => typeof child === 'string' || typeof child === 'number')
    .join('');
}

function directTextOccurrences(tree, needle) {
  return visit(tree, (node) => directText(node).includes(needle)).length;
}

test('after discovery the dropdown lists only GitHub-repo workspaces in registry order (§32)', async (t) => {
  const workspaces = [
    shellWorkspace('ws-a', 'Alpha'),
    shellWorkspace('ws-b', 'Beta'),
    shellWorkspace('ws-c', 'Gamma'),
    shellWorkspace('ws-d', 'Delta'),
  ];
  const items = [
    discoveryEntry('ws-a', 'Alpha', 'ok', githubRepo('octo/alpha')),
    discoveryEntry('ws-b', 'Beta', 'no-checkout'),
    discoveryEntry('ws-c', 'Gamma', 'ok', githubRepo('octo/gamma')),
    // `repoStatus: 'ok'` with no repo must NOT be admitted (§32).
    discoveryEntry('ws-d', 'Delta', 'ok', null),
  ];
  const rpc = clientRpc({
    discovery: () => ({ ok: true, value: discoveryValue(items) }),
  });
  const harness = await createHarness({ workspaces, rpc: rpc.rpc });

  t.after(() => harness.unmount());

  await harness.mountPage();
  await harness.settle();

  const [select] = selectsIn(harness.tree());

  assert.ok(select, 'the workspace select is rendered');
  assert.deepEqual(
    optionsIn(select).map((option) => option.props.value),
    ['ws-a', 'ws-c'],
    'only ok entries with a repo are options, in Host registry order',
  );
  assert.deepEqual(
    optionsIn(select).map((option) => text(option).trim()),
    ['Alpha', 'Gamma'],
    'option labels remain the workspace titles',
  );
  assert.equal(select.props.value, 'ws-a');

  const sent = snapshotCalls(rpc);

  assert.ok(sent.length >= 1, 'the admitted selection is read');
  assert.deepEqual(
    [...new Set(sent.map((payload) => payload.workspaceId))],
    ['ws-a'],
    'no snapshot read is issued for a non-admitted workspace',
  );
  assert.ok(discoveryCalls(rpc).length >= 1, 'discovery is asked on mount');
  assert.deepEqual(
    [...new Set(discoveryCalls(rpc).map((call) => JSON.stringify(call.payload)))],
    ['{}'],
    'discovery is asked with an empty payload',
  );
});

test('an excluded selected workspace is replaced by the first admitted workspace, whose snapshot is read (§32)', async (t) => {
  const workspaces = [
    shellWorkspace('ws-a', 'Alpha'),
    shellWorkspace('ws-b', 'Beta'),
    shellWorkspace('ws-c', 'Gamma'),
  ];
  const items = [
    discoveryEntry('ws-a', 'Alpha', 'no-remote'),
    discoveryEntry('ws-b', 'Beta', 'ok', githubRepo('octo/beta')),
    discoveryEntry('ws-c', 'Gamma', 'ok', githubRepo('octo/gamma')),
  ];
  const rpc = clientRpc({
    discovery: () => ({ ok: true, value: discoveryValue(items) }),
  });
  const harness = await createHarness({ workspaces, rpc: rpc.rpc });

  t.after(() => harness.unmount());

  await harness.mountPage();
  await harness.settle();

  const [select] = selectsIn(harness.tree());

  assert.ok(select, 'the workspace select is rendered');
  assert.deepEqual(
    optionsIn(select).map((option) => option.props.value),
    ['ws-b', 'ws-c'],
  );
  assert.equal(select.props.value, 'ws-b', 'the first admitted workspace is selected');

  const sent = snapshotCalls(rpc);

  assert.ok(sent.length >= 1, 'the replacement selection is read');
  assert.equal(sent[0].workspaceId, 'ws-b');
  assert.deepEqual(
    sent.filter((payload) => payload.workspaceId !== 'ws-b'),
    [],
    'no snapshot read is issued for the excluded workspace',
  );
});

test('no snapshot read is issued while the workspace discovery call is pending (§32)', async (t) => {
  const workspaces = [shellWorkspace('ws-a', 'Alpha'), shellWorkspace('ws-b', 'Beta')];
  const gate = deferred();
  const items = [
    discoveryEntry('ws-a', 'Alpha', 'ok', githubRepo('octo/alpha')),
    discoveryEntry('ws-b', 'Beta', 'ok', githubRepo('octo/beta')),
  ];
  const rpc = clientRpc({ discovery: () => gate.promise });
  const harness = await createHarness({ workspaces, rpc: rpc.rpc });

  t.after(() => harness.unmount());

  await harness.mountPage();
  await harness.settle();

  assert.ok(discoveryCalls(rpc).length >= 1, 'discovery starts on mount');
  assert.deepEqual(snapshotCalls(rpc), [], 'no snapshot read while discovery is pending');

  gate.resolve({ ok: true, value: discoveryValue(items) });
  await harness.settle();

  const [select] = selectsIn(harness.tree());

  assert.ok(select, 'the dropdown appears after discovery resolves');
  assert.deepEqual(
    optionsIn(select).map((option) => option.props.value),
    ['ws-a', 'ws-b'],
  );

  const sent = snapshotCalls(rpc);

  assert.ok(sent.length >= 1, 'the admitted selection is read after discovery');
  assert.equal(sent[0].workspaceId, 'ws-a');
  assert.deepEqual(
    [...new Set(sent.map((payload) => payload.workspaceId))],
    ['ws-a'],
    'only the admitted selection is read',
  );
});

test('zero admitted workspaces renders no select, one localized empty state, and no snapshot read (§32)', async (t) => {
  const workspaces = [shellWorkspace('ws-a', 'Alpha'), shellWorkspace('ws-b', 'Beta')];
  const items = [
    discoveryEntry('ws-a', 'Alpha', 'no-checkout'),
    discoveryEntry('ws-b', 'Beta', 'not-github'),
  ];
  const rpc = clientRpc({
    discovery: () => ({ ok: true, value: discoveryValue(items) }),
  });
  const harness = await createHarness({ workspaces, rpc: rpc.rpc });

  t.after(() => harness.unmount());

  const english = harness.module.dictionaries.en;
  const emptyText = english['state.noRepoWorkspaces'];

  assert.equal(typeof emptyText, 'string', 'state.noRepoWorkspaces has an English string');
  assert.ok(emptyText.length > 0);

  await harness.mountPage();
  await harness.settle();

  const tree = harness.tree();

  assert.equal(selectsIn(tree).length, 0, 'no workspace select is rendered');
  assert.equal(
    directTextOccurrences(tree, emptyText),
    1,
    'exactly one localized no-repo-workspaces empty state is rendered',
  );
  assert.equal(
    directTextOccurrences(tree, english.loading),
    0,
    'the empty state replaces the loading line',
  );
  assert.equal(
    directTextOccurrences(tree, 'state.noRepoWorkspaces'),
    0,
    'the empty state is localized, not the raw key',
  );
  assert.deepEqual(snapshotCalls(rpc), [], 'no snapshot read is issued');

  assert.ok(text(tree).includes(english.title), 'the page title remains');
  assert.ok(
    visit(tree, (node) => node.type === 'button' && text(node).includes(english.refresh))
      .length > 0,
    'the Refresh control remains',
  );
});

test('a failed discovery falls back to every shell workspace and still loads the first snapshot (§32)', async (t) => {
  const workspaces = [shellWorkspace('ws-a', 'Alpha'), shellWorkspace('ws-b', 'Beta')];
  const modes = ['rejected RPC', 'error envelope'];

  for (const mode of modes) {
    const calls = [];

    async function rpc(channel, method, payload = {}) {
      assert.equal(channel, '/api');

      calls.push({ method, payload: plain(payload ?? {}) });

      if (method === 'githubActions.status') return { ok: true, value: AUTH };
      if (method === 'githubActions.workspaces') {
        if (mode === 'rejected RPC') throw new Error('RPC method not available');

        return {
          ok: false,
          error: { code: 'internal', message: 'registry unavailable', details: {} },
        };
      }
      if (method === 'githubActions.snapshot') {
        return { ok: true, value: readySnapshot(payload?.workspaceId) };
      }

      throw new Error(`unexpected RPC method ${method}`);
    }

    const harness = await createHarness({ workspaces, rpc });

    await harness.mountPage();
    await harness.settle();

    const [select] = selectsIn(harness.tree());

    assert.ok(select, `${mode}: the select still renders`);
    assert.deepEqual(
      optionsIn(select).map((option) => option.props.value),
      ['ws-a', 'ws-b'],
      `${mode}: every shell workspace is listed`,
    );

    const sent = calls
      .filter((call) => call.method === 'githubActions.snapshot')
      .map((call) => call.payload);

    assert.ok(sent.length >= 1, `${mode}: a snapshot read is still issued`);
    assert.equal(sent[0].workspaceId, 'ws-a', `${mode}: the first shell workspace is read`);

    harness.unmount();
  }
});

test('state.noRepoWorkspaces exists in both inline dictionaries and both locale files with identical key sets (§32)', async () => {
  const harness = await createHarness();
  const flatten = (value, prefix = '') => {
    const result = {};

    for (const [key, entry] of Object.entries(value)) {
      const path = prefix === '' ? key : `${prefix}.${key}`;

      if (entry !== null && typeof entry === 'object' && !Array.isArray(entry)) {
        Object.assign(result, flatten(entry, path));
      } else {
        result[path] = entry;
      }
    }

    return result;
  };
  const enFile = flatten(
    JSON.parse((await readFile(new URL('../locale/en.json', import.meta.url))).toString()),
  );
  const zhFile = flatten(
    JSON.parse((await readFile(new URL('../locale/zh.json', import.meta.url))).toString()),
  );
  const runtimeEn = harness.module.dictionaries.en;
  const runtimeZh = harness.module.dictionaries.zh;

  assert.deepEqual(Object.keys(runtimeEn).sort(), Object.keys(runtimeZh).sort());
  assert.deepEqual(Object.keys(runtimeEn).sort(), Object.keys(enFile).sort());
  assert.deepEqual(Object.keys(runtimeZh).sort(), Object.keys(zhFile).sort());
  assert.deepEqual(Object.keys(enFile).sort(), Object.keys(zhFile).sort());

  assert.equal(typeof runtimeEn['state.noRepoWorkspaces'], 'string');
  assert.ok(runtimeEn['state.noRepoWorkspaces'].length > 0);
  assert.equal(typeof runtimeZh['state.noRepoWorkspaces'], 'string');
  assert.ok(runtimeZh['state.noRepoWorkspaces'].length > 0);
  assert.equal(enFile['state.noRepoWorkspaces'], runtimeEn['state.noRepoWorkspaces']);
  assert.equal(zhFile['state.noRepoWorkspaces'], runtimeZh['state.noRepoWorkspaces']);

  harness.unmount();
});
