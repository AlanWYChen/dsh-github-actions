# v1.7 test handoff — only GitHub-repo workspaces in the dropdown

**Status: FINAL.** New suite `test/workspace-filter.test.js` authored,
RED-validated against the current (v1.6) implementation, satisfiability-checked
against a throwaway reference outside the workspace, and frozen. Three approved
frozen-test revisions (one host method list, two host assertion names, one route
count, one fixture method list) and **no client-fixture revision** were needed.
This handoff authored no `src/`, locale, README, or `docs/ARCHITECTURE.md`
change (the worktree's README/REQUIREMENTS/ARCHITECTURE edits are the users'
v1.7 contract/documentation updates, not test-author edits).

- Contract: [`REQUIREMENTS.md`](../REQUIREMENTS.md) "v1.7 increment — only
  GitHub-repo workspaces in the dropdown" (§31 Host discovery + local JSON
  cache, §32 Client dropdown filter, §33 acceptance criteria).
- Test author: `test-author` (does not implement)
- Pre-change observation: `createHandlers` exposes seven handlers, `apply`
  registers seven routes, there is no `src/workspace-cache.js`, the client
  dropdown lists every shell workspace, and no Host-side detection cache exists.

## 1. Artifacts

| Path | Kind | Tests |
| --- | --- | --- |
| `test/workspace-filter.test.js` | NEW v1.7 acceptance suite (host discovery/cache, JSON cache module via localized dynamic import, client filter/fallback/empty state, locale parity) | 16 |
| `test/host.test.js` | **REVISED** (approved): `METHODS` gains `workspaces`; "seven-method handler table" → "eight-method"; route count 7 → 8; route test name "seven" → "eight" | 23 (unchanged count) |
| `test/fixtures/host-harness.mjs` | **REVISED** (approved): exported `METHODS` gains `workspaces` | — |
| all other `test/*.test.js`, `test/fixtures/client-harness.mjs`, `scripts/run-tests.mjs`, `locale/*` | untouched | 101 existing |

Suite size: **117 tests** (101 frozen v1–v1.6 + 16 v1.7). The runner globs
`test/*.test.js`; the gate is `all`.

New test names:

1. `githubActions.workspaces validates its payload and lists every registry workspace with per-entry statuses (§31)`
2. `an unchanged workspace list reuses the detection cache with zero git calls, refresh re-detects, and no-checkout entries are cached (§31)`
3. `a changed checkout signature re-detects the workspace while an unchanged signature stays cached (§31)`
4. `an unusable workspace cache degrades to detection and never fails the workspaces RPC (§31)`
5. `the detection cache persists across handler instances and prunes removed workspaces on the next save (§31)`
6. `apply registers the authenticated workspaces route with the frozen envelope (§31)`
7. `the JSON workspace cache round-trips saved entries and leaves no temporary file (§31)`
8. `the JSON workspace cache ignores missing, malformed, and unreadable files (§31)`
9. `the JSON workspace cache creates the nested state directory on save (§31)`
10. `the JSON workspace cache write is best-effort and never throws (§31)`
11. `after discovery the dropdown lists only GitHub-repo workspaces in registry order (§32)`
12. `an excluded selected workspace is replaced by the first admitted workspace, whose snapshot is read (§32)`
13. `no snapshot read is issued while the workspace discovery call is pending (§32)`
14. `zero admitted workspaces renders no select, one localized empty state, and no snapshot read (§32)`
15. `a failed discovery falls back to every shell workspace and still loads the first snapshot (§32)`
16. `state.noRepoWorkspaces exists in both inline dictionaries and both locale files with identical key sets (§32)`

## 2. Approved frozen-test revisions (exact)

`test/host.test.js`:

- line 22: `METHODS` becomes
  `['status','begin','poll','cancel','signOut','snapshot','workspaces','setClientId']`
  (only `'workspaces'` added).
- line 498: test name `the host entry exports inject and a seven-method handler
  table` → `... an eight-method handler table`.
- line 1286: test name `apply registers exactly the seven documented host
  routes` → `... the eight documented host routes`.
- line 1295: `assert.equal(routes.size, 7)` → `assert.equal(routes.size, 8)`.

The existing per-method envelope loop (line ~1297) now covers the new route; it
is the third expected RED failure until the route is registered.

`test/fixtures/host-harness.mjs`:

- line 16: exported `METHODS` gains `'workspaces'` (same list as above).

No other line in either file changed. **No client fixture/fake revision was
required**: every pre-existing client suite exercises the §32 fallback through
its own fake RPC (the method is absent → the fallback lists all shell
workspaces), and all 101 frozen tests stay green against the reference
implementation (see §4).

## 3. Commands

```sh
node scripts/run-tests.mjs all          # gate (RED evidence below)
node --test test/workspace-filter.test.js  # v1.7 suite only
```

Pre-revision baseline (before the approved edits, with all 101 existing tests):
`node scripts/run-tests.mjs all` → `tests 101 / pass 101 / fail 0`.

## 4. RED evidence (against the current v1.6 implementation, 2026-11-25)

```text
$ node --test test/workspace-filter.test.js
ℹ tests 16
ℹ pass 1
ℹ fail 15
```

```text
$ node scripts/run-tests.mjs all
ℹ tests 117
ℹ pass 99
ℹ fail 18
ℹ cancelled 0
ℹ skipped 0
ℹ todo 0
exit code: 1
```

18 failures = 15 new-suite behavior-missing + 3 expected approved-revision
failures. The one new test that passes pre-implementation pins the **required
preserved behavior** (§33.4): the current client already lists every shell
workspace, which is exactly the required fallback when discovery fails.

| New test | Observed RED failure |
| --- | --- |
| §31 payload/list/statuses | `AssertionError: createHandlers must expose githubActions.workspaces (short or fully qualified key)` |
| §31 unchanged cache / refresh / no-checkout | same missing-handler assertion |
| §31 changed signature | same missing-handler assertion |
| §31 unusable cache | same missing-handler assertion |
| §31 persist + prune | same missing-handler assertion |
| §31 route registration | `AssertionError: apply must register the eighth route /api/githubActions.workspaces` |
| §31 JSON cache round-trip | `AssertionError: src/workspace-cache.js must exist and load (ERR_MODULE_NOT_FOUND); §31 requires createJsonWorkspaceCache({ filePath, fs? })` |
| §31 JSON cache malformed/unreadable | same module-absence assertion |
| §31 JSON cache nested directory | same module-absence assertion |
| §31 JSON cache best-effort write | same module-absence assertion |
| §32 dropdown filter | options are `['ws-a','ws-b','ws-c','ws-d']`; expected `['ws-a','ws-c']` |
| §32 excluded selection replaced | options are `['ws-a','ws-b','ws-c']` / selected `ws-a`; expected `['ws-b','ws-c']` / `ws-b` |
| §32 no read while pending | `AssertionError: discovery starts on mount` (0 !== 1) |
| §32 zero admitted | `AssertionError: state.noRepoWorkspaces has an English string` (`undefined`) |
| §32 failed discovery fallback | **passes** — required pre-v1.7 fallback is already the current behavior |
| §32 locale key parity | `AssertionError: undefined !== 'string'` for `state.noRepoWorkspaces` |

RED classes: missing RPC method/route (assertion failures), missing module
export surfaced as a **localized dynamic-import** assertion
(`ERR_MODULE_NOT_FOUND` is caught for that one module and never takes down the
suite), and missing client-filter/locale behavior. There are no syntax,
harness, or unrelated import errors.

### Expected pre-existing failures (approved revisions only)

These three are the only existing tests that fail before implementation, and
all are caused by the newly required eighth route:

| Test | Failure |
| --- | --- |
| `the host entry exports inject and an eight-method handler table` | `createHandlers must expose githubActions.workspaces (short or fully qualified key)` |
| `apply registers exactly the eight documented host routes` | `Expected values to be strictly equal: 7 !== 8` |
| `RPC routes reject malformed envelopes with HTTP 400 text` | `TypeError: Cannot read properties of undefined (reading 'fetch')` — the revised `METHODS` loop now visits the unregistered workspaces route |

No other pre-existing test changed behavior.

## 5. Satisfiability (validated, reference deleted)

A throwaway v1.7 reference implementation was built **outside the workspace** in
`/tmp/gha-v17-ref` (a copy of the workspace sources plus the frozen tests),
implementing §31–§32:

- `createHandlers` gains `workspaceCache`; `githubActions.workspaces` validates
  `{}`/`refresh: boolean`, lists `workspaces.list()` in order, detects through
  the injected `gitRun`, persists `{ version, entries, savedAt }` through the
  cache, reuses an entry only when path + signature match, turns `no-git` into a
  per-entry `error`, prunes removed ids on save, and never fails on cache errors.
- `checkoutSignature(workspacePath)` in `src/git.js` walks up to `.git`,
  resolves a worktree `.git` file and its `commondir`, reads the effective
  config, and returns a SHA-256 digest (no git process).
- `src/workspace-cache.js` exports
  `createJsonWorkspaceCache({ filePath, fs? })` with `load()` returning the
  parsed object or `undefined`, and a best-effort atomic temp+rename `save()`.
- The client asks `githubActions.workspaces` with an empty payload on mount,
  admits only `repoStatus: 'ok'` entries with a non-null `repo`, selects the
  first admitted workspace when the current one is excluded, issues no snapshot
  read until discovery settles, renders one `state.noRepoWorkspaces` empty state
  for zero admitted workspaces, and falls back to all shell workspaces on a
  rejected call.
- `state.noRepoWorkspaces` was added to the inline en/zh dictionaries and both
  locale JSON files.

Results:

```text
$ node --test test/workspace-filter.test.js
ℹ tests 16 / pass 16 / fail 0
$ node scripts/run-tests.mjs all
ℹ tests 117 / pass 117 / fail 0
```

So every new test is satisfiable, and the full gate passes once §31–§32 are
implemented. The reference directory was deleted; no production file in this
workspace was touched.

## 6. Coverage map (§31–§33)

| Requirement | Test |
| --- | --- |
| §31 `githubActions.workspaces` payload `{}` or `{ refresh?: boolean }`; any other shape (including non-boolean `refresh`) is `invalid-input` | 1 |
| §31 value is exactly `{ items, checkedAt }`; every entry has `workspaceId/title/path/repoStatus/repo/checkedAt` and `error` only for `repoStatus: 'error'`; ISO `checkedAt` | 1 |
| §31 every `ctx.workspaceRegistry.list()` workspace once, in registry order, with titles/paths | 1 |
| §31 `repoStatus` per entry: `ok` + repo shape, `no-checkout`, `error` for an unusable path, `error` for a `no-git` inspection failure | 1 |
| §31 the call performs no GitHub HTTP request and requires no auth (signed-out credentials) | 1 |
| §31 first call detects; second unchanged call performs **zero** git invocations (total, not just `remote -v`) | 2 |
| §31 `refresh: true` re-detects; `refresh: false` does not (only the literal `true` forces) | 2 |
| §31 a no-checkout workspace is cached as `no-checkout` and reused | 2 |
| §31 a changed `.git/config` (checkout signature) re-detects and returns the new repo; unchanged config stays cached; the re-detected entry is cached again | 3 |
| §31 cache `load` throws / returns malformed data / `save` throws → the RPC still returns every workspace | 4 |
| §31 cache persists across `createHandlers` instances; entries for removed workspaces are pruned on the next save | 5 |
| §31 `apply` registers `/api/githubActions.workspaces` with `POST` + `requestBody: 'buffered'` and the frozen envelope (malformed body → 400) | 6 |
| §31 `src/workspace-cache.js` `createJsonWorkspaceCache({ filePath })`: save/load round-trip, on-disk JSON, no leftover temp file | 7 |
| §31 missing/malformed/unreadable cache file → `load()` is empty (`undefined`), never throws | 8 |
| §31 nested state directory is created on save | 9 |
| §31 an unwritable path never makes `save()` reject | 10 |
| §32 after a successful answer the select options are exactly `repoStatus: 'ok'` + non-null `repo` entries in Host order, labels are workspace titles | 11 |
| §32 an excluded selected workspace is replaced by the first admitted workspace and only that workspace is read | 12 |
| §32 no snapshot read while the discovery call is pending | 13 |
| §32 zero admitted workspaces → no select, exactly one localized `state.noRepoWorkspaces` empty state (no loading line), no snapshot read; title + Refresh remain | 14 |
| §32 a rejected discovery RPC (thrown error **and** `ok:false` envelope) falls back to every shell workspace and still reads the first snapshot | 15 |
| §32 `state.noRepoWorkspaces` exists in both inline dictionaries and both locale files, and all four key sets stay identical | 16 |
| §33.5 all 101 existing frozen tests stay green with the approved revisions | reference gate: 117/117 |

## 7. Seams and observability

- **Host deps.** Tests call `createHandlers({ config, credentials, workspaces,
  gitRun, githubFetch, now, workspaceCache })` directly. The shared
  `test/fixtures/host-harness.mjs` cannot inject a cache, so the new suite keeps
  a local `memoryWorkspaceCache()` (`load`/`save` + saved value) and a
  `mutableRegistry` (change the listed workspace set between calls) **local to
  the new suite**; no shared fixture was changed for this.
- **Git.** `routedGit(Map<dir, run>)` wraps the frozen `checkoutFixture` runner
  per temp workspace, records every `(cwd, args)`, and counts detection probes
  (`remote -v`). The broken workspace returns exit 128 for `remote -v`.
- **Real temp `.git`.** Checkout-signature tests create real temporary
  directories with a real `.git/config` and rewrite it to change the signature;
  no real git process is spawned.
- **JSON cache.** Only fresh `mkdtemp` directories are used (never the real
  `$DSH_HOME`). The module is loaded through a cached dynamic
  `import('../src/workspace-cache.js')` wrapped in a rejection handler, so an
  absent module is a per-test assertion failure rather than a suite-level
  `ERR_MODULE_NOT_FOUND`.
- **Route.** The route test points `process.env.DSH_HOME` at a temp directory
  (restored afterwards), swaps `globalThis.fetch` for a thrower, registers the
  ctx routes, asserts the eighth route metadata, and sends only a malformed
  envelope (which never dispatches to the handler, so no cache or git I/O).
- **Client.** The frozen `test/fixtures/client-harness.mjs` is imported
  read-only. Each test passes a local `rpc(channel, method, payload)` fake that
  records calls, answers `status`, and supplies either an immediate or deferred
  `githubActions.workspaces` envelope. The deferred discovery gate proves "no
  snapshot read while pending" without resolving the network.
- **Select/empty state.** Options are read from the rendered `select`/`option`
  nodes; the empty state is matched by the runtime dictionary value through
  `module.dictionaries.en['state.noRepoWorkspaces']` (not a hard-coded English
  string), so the assertion follows the locale source of truth.

## 8. Interpretations and not-covered / limitations

- **"selected" vs "stored" excluded workspace.** The frozen client harness's
  `window.localStorage` stub always returns `null`, so the excluded-selection
  test makes the **first shell workspace** the excluded one (the page selects it
  first, then must replace it with the first admitted workspace). The
  `github-actions.workspace` storage rule is otherwise unchanged and frozen in
  `test/ux.test.js` (§16); v1.7 layers the admission filter on top: the stored
  id is used only when it is admitted.
- **One discovery call per stable shell list.** The tests require at least one
  empty-payload `githubActions.workspaces` call on mount and no snapshot read
  until it settles; they do not forbid a re-query. The "shell workspace-list
  identity changes" trigger is not observable with the frozen harness (its
  `useWorkspaces` snapshot is constant), so it is not exercised.
- **Cache file path default** is not exercised end-to-end (that would require a
  real git/`$DSH_HOME` run); the handoff fixes the required path
  `$DSH_HOME/state/github-actions/workspace-repos.json` (default `~/.dsh`) and
  the route test only proves the route is registered and envelope-validated.
- **Worktree `.git` file + `commondir` signature resolution** from §31 is not
  exercised by a test; only a directory `.git/config` is (the requirement's
  observable outcome, changed config → re-detect, is covered).
- **Registry unavailable / `list()` missing → `internal`** is not in the
  required coverage list and is not tested.
- **Unusable id** (as opposed to an unusable path) is not separately tested; the
  empty-path workspace covers the `error`-entry rule.
- **Locale strictness.** The locale test enforces presence in all four
  dictionaries/files and identical key sets; it cannot detect an extra key that
  is added to all four, because "no extra keys" has no baseline in the suite.
  Implementer: add **only** `state.noRepoWorkspaces`.
- Exact-key-shape assertions on list entries and items are intentional: §31
  specifies the interface, including `error` **only** when
  `repoStatus === 'error'`.
- No test inspects private cache shapes beyond what §31 requires: the pruning
  assertion stringifies the value passed to `save()` and only checks that a
  removed workspace's id no longer appears.

## 9. Frozen hashes (FINAL)

### 9.1 New v1.7 suite

```text
9cb92064dfbb4f99e6da64b82392e5898f5cb4fb25f9f3fe5ef4ecba461a39cc  test/workspace-filter.test.js   (NEW v1.7 suite)
```

### 9.2 Revised frozen artifacts (approved)

```text
18f6bad4aa96b709b206c3f765c5ea624046b9bc93c23925b4930d5d244c1bf1  test/host.test.js
cda2aa732f227c57b3d8d3148e86e2066c5dd26f8e77690f185177e9d3ad7007  test/fixtures/host-harness.mjs
```

Integrity proof: reverting exactly the four `test/host.test.js` edits restores
`d95492db2d36525bfe7b9b386a293617fe26f4aa30d2a6d77796fef4fca2f285`; reverting the
one `host-harness.mjs` edit restores
`c8423365add720284a884920b38e831ac7c5886f9812da84e05e6c6e732396be`. No other
line changed.

### 9.3 Frozen test artifacts (all unchanged)

```text
9d9cac19cde432d5e3fa067845fc2c8a46e3fb010f2ee2ae77bd2334c6757d3b  scripts/run-tests.mjs
c4085cfb8d47d0b4c36fd7db7d3d2c347044f8460f690ab97e382e77875270ce  test/client.test.js
30c4942dda24f64833b89c1664f2c491a4872a89e507d6e1a33bb883a4d62ae8  test/device-flow.test.js
899337632c9951eba138b6077918a35e400b82034d3651f8d3383fe59499e294  test/history.test.js
315ce4fb03eaac278e9acdecc6e494ffd8d504bad37dccdea71564a95f607517  test/layout.test.js
160274f697fc385a5e07b1bcaf3ee8c5235c839d8d253e8ff13b1cb402f39fc0  test/remotes.test.js
44cd8a8586ee024a61d824545c320e6584ea7ab0aa7386b9bc82018ba3c97f2b  test/runs.test.js
a72867f4a82e74c2e8a78418319feda319df635a980599d6ec7a9f58f469d685  test/ux.test.js
5b940df91dc74da0c04a32534b1d93563b6f89c8d4b4c4a8f3660b2e1ee7a7f3  test/ux2.test.js
e58eac813315559567fe9ede7363d81a70c340128c518e0c91736d38ed549f12  test/ux3.test.js
a212ba61cb0ba9ea6cdbb62a0650059851db65a8a23473108d5cb0124920ca1d  test/ux4.test.js
9551b7cee180a9718da1eb994d459a506af7c6c28b20cce561188db7fe0965d0  test/fixtures/client-harness.mjs
```

### 9.4 Locale files the suite reads (not edited here; implementer must add the key)

```text
80143da772f51ffe39ac80e2c2e9009762bb59184d1fb6f159b437ef270d9abf  locale/en.json
b241a25dc3d1e8611424d70fd8c6673a2aa0193f20170b84f513ecf336b04752  locale/zh.json
```

### 9.5 Pre-implementation source baseline (reference only; implementer will change `src/`)

```text
9b7f3aebd36dd859dd5d2098e7f808da98d80e27d809a14393d49fa347bdba75  src/index.js
e400bef213cb463427c90798a9f3e39e82b405f0a6d89cbec4933a09499fcf9b  src/client.js
```

Machine-readable: [`frozen-tests.json`](frozen-tests.json) (`v17Red`,
`v17Freeze`, `testsOnceImplemented: 117`, `freezeStatus: final`).

## 10. Implementer instructions

1. **Host discovery** (§31). Add `githubActions.workspaces` to
   `createHandlers` and to the registered routes (eight total). Accept `{}` or
   `{ refresh?: boolean }`; any other payload shape is `invalid-input`. Return
   `{ items, checkedAt }` with one entry per `ctx.workspaceRegistry.list()`
   workspace, in registry order, shaped exactly as §31 (optional `error` only on
   `repoStatus: 'error'`). A missing registry/`list` is `internal`; an unusable
   id/path or a `no-git` inspection failure is a per-entry `error` and never
   fails the list. The method performs **no GitHub HTTP request** and does not
   require auth.
2. **Detection cache** (§31). Persist
   `$DSH_HOME/state/github-actions/workspace-repos.json` (default `~/.dsh`), not
   plugin config. Key entries by workspace id with path, repoStatus/repo,
   checkedAt, and a checkout signature. Reuse an entry only when path **and**
   signature match and `refresh !== true`; otherwise re-detect and update.
   A second unchanged call must spawn **zero** git processes. Prune ids no
   longer in the registry on the next save. Writes are atomic (temp + rename)
   and best-effort; unusable load/save degrades to detection.
3. **Checkout signature** (§31). Implement `checkoutSignature(workspacePath)`
   without spawning git: no `.git` → `null`; otherwise digest the effective git
   config, resolving a worktree `.git` file and its `commondir`. A changed
   remote config must change the signature.
4. **Cache module** (§31). Create `src/workspace-cache.js` exporting
   `createJsonWorkspaceCache({ filePath, fs? })` → `{ load(), save(value) }`.
   `load()` returns the parsed JSON object or `undefined` for
   missing/malformed/unreadable files. `save()` creates parent directories,
   writes a temporary file and renames it, and never rejects (no leftover temp
   file on success).
5. **Client discovery** (§32). On mount (and when the shell workspace list
   identity changes) call `githubActions.workspaces` with `{}`. While it is
   pending, issue **no** snapshot read. On success, the toolbar select options
   are exactly entries with `repoStatus: 'ok'` **and** a non-null `repo`, in Host
   order, labelled with workspace titles. If the stored/selected workspace is
   excluded, select the first admitted workspace and read its snapshot; never
   read an excluded workspace after the filter is known.
6. **Zero admitted workspaces** (§32). Render no workspace select, one localized
   `state.noRepoWorkspaces` empty state (no loading line), and issue no snapshot
   read. Keep the page title and the Refresh control.
7. **Fallback** (§32). If the call rejects, returns `ok:false`, or the Host does
   not provide the method, fall back to every shell workspace, preserving the
   pre-v1.7 behavior (first workspace read on mount).
8. **Locale** (§32). Add exactly one new key, `state.noRepoWorkspaces`, to both
   inline dictionaries in `src/client.js` and to `locale/en.json` /
   `locale/zh.json`; all four key sets must stay identical. Keep the value a
   short hint-style sentence; do not add extra keys.
9. **Do not edit** anything under `test/` (including
   `test/workspace-filter.test.js`, `test/host.test.js`, and
   `test/fixtures/`), `scripts/run-tests.mjs`, `REQUIREMENTS.md`, or
   `docs/ARCHITECTURE.md`. The frozen v1.7 suite is the acceptance contract; do
   not change assertions, fixtures, expected values, or the runner to
   manufacture a pass.
10. Run `node scripts/run-tests.mjs all`. The **GREEN gate is 117/117** (101
    frozen v1–v1.6 with the approved revisions + 16 v1.7). A v1.7-only green run
    is not sufficient.
11. If a v1.7 test looks wrong or a requirement seems contradictory, STOP and
    escalate with the test path/line, the reproducible command, expected
    behavior, requirement source, and current behavior. Do not edit frozen tests.
