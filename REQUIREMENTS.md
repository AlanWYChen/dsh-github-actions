# GitHub Actions for DSH — v1 contract

Status: frozen requirements for the v1 prototype. This file is the single source of
truth for behavior. Tests and implementation are derived from it.

## 1. Purpose

A persistent DSH Web bundle that connects to the user's GitHub account and shows, live,
the GitHub Actions runs that are **currently running (or queued)** for the workspace
(project) selected in the Harness UI, when that workspace is connected to a GitHub
repository. Clicking a run opens that run on GitHub.

Explicitly **out of scope for v1** (later increments): branch management, commits,
push/pull, logs and per-step progress, job re-run/cancel, PRs, notifications,
multi-account, GitHub Enterprise beyond a configurable base URL.

## 2. Package

- Name `@local/dsh-github-actions`, id `github-actions`, a Cordis **bundle** that inserts
  one Host row; the same package ships the Client half (`./client`).
- Host half: `src/index.js` — `export function apply(ctx, config)` plus
  `export const inject = [...]` and `export const Config`.
- Client half: `src/client.js` — `window.__ModuleLoader__.load({ id, factory(require) })`.
- Pure modules (no Cordis/`ctx`): `src/remotes.js`, `src/runs.js`, `src/device-flow.js`.
- Locale resources `locale/en.json`, `locale/zh.json`, original `icon.svg`,
  `cordis.patch.yml`, `package.json` with `dsh.bundle.patch` and `dsh.client`.

## 3. GitHub authentication — OAuth device flow

The plugin authenticates with a **GitHub OAuth App client ID** (public; no client
secret) supplied through plugin config. The access token is obtained by the device flow,
never typed by hand, and is stored on the Host only.

- Config field `clientId` (string, default `''`): the OAuth app client ID.
  When empty, sign-in cannot start and the Client shows setup instructions.
- Config field `scopes` (string, default `'repo'`): space-separated OAuth scopes.
  `read:user` may be added; `repo` is required for any private-repository visibility.
- Device flow (Host → GitHub):
  1. `POST https://github.com/login/device/code` with `client_id`, `scope`.
  2. Response: `device_code`, `user_code`, `verification_uri`, `expires_in`,
     `interval` (seconds).
  3. Poll `POST https://github.com/login/oauth/access_token` with
     `client_id`, `device_code`, `grant_type=urn:ietf:params:oauth:grant-type:device_code`
     and header `Accept: application/json`, after at least `interval` seconds, honoring
     GitHub's rules:
     - `authorization_pending` → keep waiting.
     - `slow_down` → add 5 seconds to the interval and keep waiting.
     - `expired_token` → the attempt is expired; report `expired`.
     - `access_denied` → the user declined; report `denied`.
     - `incorrect_client_credentials` / `unsupported_grant_type` /
       `invalid_grant` / HTTP failure → report the failure; do not retry silently.
  4. Success response: `access_token`, `token_type`, `scope` (comma- or
     space-separated). Store a credential record.
- Credential store: `ctx.credentials.modifyRecord(credentialKey('github-actions',
  'oauth'), …)` with a `{ kind: 'grant', payload: { token, tokenType, scopes, login,
  obtainedAt } }` record. `login` is filled from `GET /user` after the token is
  obtained. Deleting the record signs out.
- The access token is **never** returned to the Client and never written to logs.

## 4. Host ↔ Client transport

The Host registers exact Fetch routes through `ctx.connection.fetch.register` (the
authenticated `/api` bridge), one route per method, path
`/api/githubActions.<method>`, `methods: ['POST']`, `requestBody: 'buffered'`.

Request envelope: `{ "type": "client-request", "rpcId": string, "method":
"githubActions.<method>", "payload": object }`.
Response envelope: `{ "type": "server-response", "rpcId": string, "result": { "ok":
true, "value": T } | { "ok": false, "error": { "code": string, "message": string,
"details": object } } }`.

A malformed/mismatched envelope answers HTTP 400 with a short text body. A malformed
payload answers `ok:false` with code `invalid-input`.

Methods:

| method | payload | value |
| --- | --- | --- |
| `githubActions.status` | `{}` | `AuthStatus` |
| `githubActions.begin` | `{}` | `{ deviceCode: string; userCode: string; verificationUri: string; expiresIn: number; interval: number }` |
| `githubActions.poll` | `{}` | `{ state: 'authorized'; auth: AuthStatus } \| { state: 'pending'; interval: number } \| { state: 'expired' } \| { state: 'denied' }` |
| `githubActions.cancel` | `{}` | `AuthStatus` |
| `githubActions.signOut` | `{}` | `AuthStatus` |
| `githubActions.snapshot` | `{ workspaceId: string; refresh?: boolean }` | `Snapshot` |

```ts
interface AuthStatus {
  signedIn: boolean
  login: string | null           // GitHub login when known
  scopes: string[]               // granted scopes, [] when unknown
  clientIdConfigured: boolean
}

interface Snapshot {
  workspace: { id: string; title: string; path: string }
  repo: {
    host: string                 // 'github.com'
    owner: string
    name: string
    slug: string                 // 'owner/name'
    webUrl: string               // 'https://github.com/owner/name'
    defaultBranch: string | null
    source: 'remote' | 'manual'
  } | null
  repoStatus: 'ok' | 'no-checkout' | 'no-remote' | 'not-github'
  auth: AuthStatus
  runs: Run[]
  fetchedAt: string | null       // ISO time of the GitHub read, null when not read
  stale: boolean                 // true when runs came from cache older than the TTL
}

interface Run {
  id: number
  name: string                   // workflow run display name
  workflowName: string
  status: 'queued' | 'in_progress' | 'requested' | 'waiting' | 'pending'
  conclusion: null               // always null for active runs
  event: string
  branch: string | null
  actor: string | null
  number: number | null
  createdAt: string              // ISO
  startedAt: string | null       // ISO
  htmlUrl: string                // run page on GitHub
  workflowUrl: string | null     // workflow file page on GitHub
}
```

`runs` is every run in an active status (`queued`, `in_progress`, `requested`,
`waiting`, `pending`) for the repository, newest `createdAt` first, at most 20.
Completed runs never appear.

Error codes: `no-client-id`, `auth-required`, `rate-limited`, `github-unreachable`,
`no-git`, `workspace-missing`, `not-signed-in`, `invalid-input`, `internal`.

`snapshot` behavior:
- Resolves the workspace path from `ctx.workspaceRegistry`.
- `no-checkout`: no `.git` directory at/above the workspace path.
- Otherwise runs `git remote -v` (cwd = workspace path). Repo detection order:
  upstream-bearing remote first, then `origin`, then the rest in output order.
  Only `github.com` (configurable `host`, default `github.com`) URLs count.
  Accepts `https://`, `http://`, `ssh://`, `git://`, and scp form
  `git@host:owner/name.git`, with or without `.git`/trailing slash.
  No GitHub URL → `not-github` if some remote exists, else `no-remote`.
- `defaultBranch` is `null` in v1 (no extra API call).
- `auth`: current status.
- When not signed in, `runs` is `[]`, `fetchedAt` is `null`, `stale` is `false`, and
  the Client shows the sign-in surface — `snapshot` itself does **not** fail.
- When signed in, reads `GET https://api.github.com/repos/{owner}/{name}/actions/runs?per_page=50`
  with `Authorization: Bearer <token>`, `Accept: application/vnd.github+json`,
  `X-GitHub-Api-Version: 2022-11-28`, filtered to active runs and mapped as above.
- Per-repository cache TTL `refreshMs` (config, default 3000). A call within the TTL
  returns the cached runs with `stale: false`; `refresh: true` bypasses the cache.
  `stale: true` is only used when a live read fails and a cached value exists — the
  failure is then reported through `details.warning` on a successful response.
- A 401 from GitHub deletes the stored credential and returns `auth-required`.
- A 403/429 with `x-ratelimit-remaining: 0` returns `rate-limited` with
  `details.reset` (epoch seconds) when known.
- Network failure/timeouts return `github-unreachable`.

## 5. Client UI

One dedicated main panel, "GitHub Actions", registered as:

- `sidebar.panellist` — id `github-actions`, order 30, label from locale.
- `main` — key `github-actions`, body page component.
- The sidebar icon is an original inline SVG (no dependency on Harness primitives).

The page, top to bottom:
1. **Toolbar**: title, the connected repo as `owner/name` (link to its GitHub page),
   a workspace picker (`select`) when more than one workspace exists, Refresh, and a
   sign-out action when signed in.
2. **Body states** (one at a time):
   - `setup`: when `clientIdConfigured` is false — steps to create the OAuth app,
     the exact fields to fill, and a **text input + Save** that persists `clientId`
     through the Host (`githubActions.setClientId`; see §6) so the user never edits
     YAML. After saving, the panel re-reads `status`.
   - `signed-out`: "Sign in with GitHub" button; after `begin`, shows `userCode`, the
     verification URL as a link ("Open GitHub"), and a pending indicator; polls
     `githubActions.poll` no faster than the returned `interval`; offers Cancel.
   - `no-checkout` / `no-remote` / `not-github`: explains why no repo is connected and
     what to do (open a git checkout with a GitHub remote).
   - `ready`: the run list; each row shows the workflow run name, workflow name,
     branch, event, relative start time, an indeterminate "running" pill, and the full
     URL as its `title`; activating the row (click or Enter/Space) opens the run in a
     new tab. Queued runs show a "queued" pill instead. Empty state: "No runs are
     currently running."
3. **Live updates**: while the page is mounted and visible, re-fetch `snapshot` at most
   every `pollMs` (config, default 5000) and after Refresh, workspace change, or
   sign-in completion. Stop polling when unmounted or when the document is hidden.
   Keep the last successful list while a poll is in flight; show a small error banner
   with Retry when a poll fails without discarding the list.
4. **A11y**: one `h2` title region, `role="list"`/`role="listitem"` or equivalent
   semantics on the rows, focus-visible styles, no color-only status (text pill).
5. Styling only with `--dsw-alias-*` theme tokens; scoped class prefix `gha-`.

All visible text goes through `ctx.locale.register('github-actions', { en, zh })` +
`ctx.locale.bind`; both dictionaries cover every key used.

## 6. Additional Host methods (needed by §5)

| method | payload | value |
| --- | --- | --- |
| `githubActions.setClientId` | `{ clientId: string }` | `AuthStatus` |

`setClientId` validates a GitHub client-id shape (`^[A-Za-z0-9._-]{6,64}$`) and persists
it by writing the row's complete config back through `ctx.get('configEditor')`
(`editor.edit(entry, current => ({ ...current, clientId }))`). Missing editor →
`ok:false` with code `config-unavailable`; the value the plugin uses in the current
process is updated in memory as well, so saving does not require a restart to sign in.
It must never be usable to read secrets. The durable write is required: after a Host
restart the saved `clientId` is present in config.

## 7. Config

```yaml
- id: github-actions
  name: '@local/dsh-github-actions'
  config:
    clientId: ''            # GitHub OAuth App client ID
    scopes: 'repo'          # OAuth scopes
    host: 'github.com'      # GitHub host
    apiBaseUrl: 'https://api.github.com'
    refreshMs: 3000         # server-side runs cache
    pollMs: 5000            # client poll interval, clamped to >= refreshMs
    timeoutMs: 10000        # per GitHub HTTP request
```

## 8. Security

- Access token only on the Host; never in Client responses, errors, or logs.
- All transport goes through the authenticated `/api` bridge; no unauthenticated route.
- Client payloads are validated (zod-free: hand-rolled or schemastery) before use.
- `owner`/`name`/`host` are validated against GitHub-safe characters before being
  interpolated into a URL or a `git` invocation.

## 9. Acceptance criteria (what tests must prove)

1. Remote URL parsing: all listed forms map to `{host, owner, name}`; non-GitHub,
   malformed, and lookalike hosts (`github.com.evil.io`, `notgithub.com`) fail.
2. Remote selection order: upstream remote wins, then `origin`, then declaration order.
3. Run mapping: only active statuses survive; sort newest-first; 20 cap; every field
   mapped; `conclusion` null; `htmlUrl` and `workflowUrl` correct.
4. Device flow: pending → keep waiting; `slow_down` increases the interval by 5s;
   success stores the credential record exactly once; `expired`/`denied` reported;
   never returns the token; status describes signed-in state without the token.
5. RPC: envelope validation (400 on malformed), `invalid-input` on bad payloads, the
   documented result shape for every method, no `ok` value containing the token.
6. Snapshot: not-a-checkout, no-remote, not-github, GitHub repo with runs, cache hit
   within TTL, `refresh` bypass, 401 deletes the credential and returns
   `auth-required`, rate-limit mapping, cached-value-on-failure with `stale: true`.
7. Regression: once frozen, all passing tests stay passing.

## 10. Verification (manual, after install)

- Panel appears in the sidebar, opens, shows setup when no `clientId`.
- Device-flow sign-in completes against the real GitHub; account login appears.
- With the workspace connected to a repo that has a running workflow, the run appears
  within one poll interval after it starts, updates while running, and disappears
  after it finishes; clicking opens the run page.

---

# v1.1 increment — historical runs (user-approved 2026-11-11)

This section EXTENDS the frozen v1 contract above. Everything not restated here is
unchanged. Approved answers: **two sections on the same panel** (Running + Recent), and
**last 20 finished runs**.

## 11. Host: history read

- Config gains one field: `historyLimit` (number, integer, default `20`, clamped to
  1..100) — how many finished runs the panel shows.
- `snapshot` value gains `history: Run[]` (completed runs, newest `completedAt` first,
  at most `historyLimit`). `runs` keeps its v1 meaning: active runs only.
- `Run` gains `completedAt: string | null`. For active runs it is `null`. For history
  entries `status` is `'completed'` and `conclusion` is GitHub's conclusion string
  (`success`, `failure`, `cancelled`, `skipped`, `neutral`, `timed_out`,
  `action_required`, `stale`, `startup_failure`) or `null` when GitHub omits it.
- History source: `GET {apiBaseUrl}/repos/{owner}/{name}/actions/runs?status=completed&per_page={historyLimit}`
  with the same auth headers as the active read. Entries are mapped with the same
  `Run` field rules as active runs, using `updated_at` for `completedAt` when GitHub
  provides it (fall back to `created_at`), and newest-first by `completedAt`.
- History is cached per repository for `historyRefreshMs` (new config, default `15000`)
  independently of the active-runs cache (`refreshMs`). `refresh: true` bypasses both.
  A history read failure must not fail the snapshot when an active read succeeded: the
  value keeps the previous `history` (or `[]`) and adds a `historyWarning` string to the
  value. A 401 still deletes the credential and returns `auth-required`. A rate-limited
  history read alone is downgraded to `historyWarning` (active list still returned);
  a rate-limited active read remains the `rate-limited` error.
- Not signed in → `history: []`, no GitHub read.
- Snapshot budget: the whole `snapshot` call must still answer within `timeoutMs` per
  request; the two reads may run concurrently.

## 12. Client: Recent section

- The panel shows, top to bottom, a **Running** section and a **Recent** section.
  - Running: unchanged rows (running/queued pills).
  - Recent: one row per `history` entry, newest first, showing name, workflow name,
    branch, event, a conclusion pill (`Success` / `Failed` / `Cancelled` / `Skipped` /
    `Neutral` / `Timed out` / `Action required` / `Unknown` mapped from `conclusion`),
    and time since `completedAt`. Click/Enter/Space opens `htmlUrl` in a new tab.
- Section headings are localized; both sections are always present (each with its own
  empty line): Running empty = "No runs are currently running."; Recent empty =
  "No finished runs yet."
- When `historyWarning` is present, a subdued inline warning line appears above the
  Recent list; it never hides the rows.
- Styling: conclusion pills use theme tokens only (`success` → success tokens,
  `failure`/`timed_out`/`action_required` → error/warn tokens, `cancelled`/`skipped`/
  `neutral` → neutral tokens). Same `gha-` prefix and no literal colors.
- Locale: every new key exists in both `en` and `zh` dictionaries and in
  `locale/en.json` / `locale/zh.json` with identical key sets.

## 13. v1.1 acceptance criteria

1. `mapWorkflowRun` maps `conclusion` and `completedAt`; active mapping keeps
   `conclusion: null` and `completedAt: null`.
2. `historyRuns(rawRuns, host, limit)` keeps only `status === 'completed'`, sorts by
   `completedAt` desc, caps at `limit`, tolerates missing conclusion/dates.
3. `snapshot` issues exactly the two documented requests for a signed-in GitHub repo,
   returns `history` newest-first, caches history for `historyRefreshMs`, and bypasses
   both caches on `refresh: true`.
4. History failure with a successful active read → `ok:true`, previous `history`
   preserved (or `[]`), `historyWarning` set; active failure semantics unchanged.
5. 401 on either read → `auth-required` + credential deleted.
6. Client `describeState` unchanged; the page renders two sections; Recent rows show
   the conclusion pill and open `htmlUrl`; `historyWarning` renders; every new locale
   key exists in both dictionaries.
7. All v1 frozen tests keep passing unchanged (the v1.1 tests are a NEW suite; the v1
   test files must not be edited).

---

# v1.2 increment — list alignment and scrolling (user feedback 2026-11-11)

User-reported design defects in the v1.1 Recent list:
1. The conclusion pill at the right edge must occupy the **same width** for every
   conclusion label (Success/Failed/Cancelled/Skipped/Neutral/Timed out/Action required/
   Unknown), so pills form one vertical right-aligned column.
2. The workflow-name column ("CI") must start at the **same horizontal position on
   every row**, regardless of how long the branch name is.
3. The run list must be **scrollable** inside the panel: a long Recent list must not
   grow the page without bound; the section headings stay visible (sticky) while the
   rows scroll.

## 14. Layout contract

- Both lists (Running and Recent) use ONE shared column template, identical for both
  row kinds and across all rows. Formally: every `.gha-run` element in a rendered panel
  is assigned the same `grid-template-columns` computed from one shared constant, and
  the workflow cell is a fixed-width column (not `max-content`).
- Row cells, in order: run name, workflow name, branch, event, time, status pill.
  The status column is fixed-width and every pill is `justify-self:center` with
  `min-width` large enough for the longest localized pill label; pill text does not
  wrap. Success and Failed pills MUST render at the same width.
- The list container is bounded and scrolls vertically: one element with
  `overflow-y:auto`, `max-height: min(52vh, 640px)` and a themed thin scrollbar; it
  receives `tabindex="0"` and an accessible label so keyboard users can scroll it.
- Section headings are sticky within the scroll container (`position:sticky; top:0`,
  themed background) and the Recent warning line scrolls with the rows.
- Column headers: one header row per list with localized labels for
  Name / Workflow / Branch / Event / Status (and "Completed" for Recent), using the
  same column template, `role="presentation"` or an actual `role="row"` with
  `aria-hidden="true"`; they do not intercept clicks.
- All colors from `--dsw-alias-*` tokens only; no literal colors; no new hard-coded
  pixel font sizes beyond the existing scale.
- Locale: new header-label keys exist in both inline `en`/`zh` dictionaries and in
  `locale/en.json` / `locale/zh.json` with identical key sets.

## 15. v1.2 acceptance criteria

1. A single exported layout constant (e.g. `RUN_GRID_TEMPLATE` or a CSS class applied to
   every row) governs both row kinds; no row uses `max-content` for branch/event cells.
2. The pill element carries one fixed-width class (all conclusions) and is centered in
   its column.
3. The list container has the bounded-scroll styles, `tabindex="0"`, and a label; the
   section heading is sticky; the header row exists for each list.
4. Existing v1/v1.1 tests stay green unchanged; v1.2 tests are a NEW suite
   (`test/layout.test.js`).

---

# v1.3 increment — panel UX (user feedback 2026-11-13, screenshot)

Four user-reported issues:
1. The panel does not remember the last selected workspace.
2. The header should identify the current project by its **repo slug**, with a GitHub
   icon that opens that repo, instead of a separate "Workspace" select carrying only a
   workspace title (user chose: one repo-labelled dropdown + GitHub ↗ icon).
3. The Recent section should **fill the remaining panel height** instead of a fixed
   `52vh` box.
4. The empty state ("No runs are currently running.") has bad spacing/padding.

## 16. Workspace memory

- Storage: browser `localStorage`, key `github-actions.workspace`, value = workspace id.
  Every access is guarded (try/catch); a storage that throws behaves as empty and never
  breaks mounting.
- On mount, if the stored id is present in the workspace list, it is the initial
  selection; otherwise the first workspace is selected and the stored value is NOT
  overwritten merely by reading.
- Changing the selection writes the new id immediately (one write per change).
- The stored id is ignored when it is no longer in the list (a deleted workspace must
  not pin the panel to nothing).

## 17. Repo-labelled header control

- Header, left group: `h2` title, then ONE compact select control, then a GitHub icon.
- The select's **selected option label** is the current repo `owner/name` when the
  snapshot has a repo, else the current workspace title. Its option list is every
  workspace admitted by the v1.7 repository filter (§32; originally every workspace),
  with label = that workspace's title.
- The GitHub icon is an `<a>` with `href` = repo web URL, `target="_blank"`,
  `rel="noreferrer noopener"`, `aria-label` from locale ("Open repository on GitHub"),
  and an inline SVG mark (original artwork, currentColor). It renders only when the
  snapshot has a repo; otherwise it is absent (not a disabled control).
- The control renders whenever there is at least one workspace (no `length > 1` gate),
  so the repo identity is always visible.
- The old separate `Workspace` label + select is removed. Locale keys that become
  unused may stay, but no new dead keys: `a11y.openRepo` is added to all four
  dictionaries (inline en/zh and locale files) with identical key sets.

## 18. Vertical layout and empty state

- The panel fills its host height: `.gha-page` is a flex column with `height:100%` and
  `min-height:0`; `.gha-body` and `.gha-runs` carry `flex:1;min-height:0` in the same
  chain so the sections receive a definite remaining height.
- `.gha-running` is content-sized with its scroll area capped at `max-height:40vh` (a
  burst of runs cannot consume the panel); `.gha-recent` is `flex:1;min-height:0` and
  its scroll container is `flex:1;min-height:0;max-height:none`, so it fills whatever
  height remains below Running and scrolls internally. No `52vh` cap on Recent.
- Padding is consistent and row-aligned: `.gha-scroll` has no horizontal padding;
  `.gha-section-title` and `.gha-header` use `14px` horizontal padding; `.gha-list`
  uses `10px 14px 14px`; `.gha-empty-line` uses `14px` padding with `margin:0`, so the
  empty text aligns with the Name column start instead of hugging the border.
- Sticky headings and the bounded/keyboard-accessible scroll contract from §14 remain.

## 19. v1.3 acceptance criteria

1. `localStorage` read/write/ignore-unknown/storage-failure behavior as §16 (new suite
   `test/ux.test.js`, driven through the client harness with a stubbed storage).
2. Header renders one repo-labelled select + GitHub link per §17; the link disappears
   without a repo; exactly one select exists in the toolbar (no leftover Workspace
   control); `a11y.openRepo` present in inline en/zh and both locale files.
3. CSS text satisfies §18: full-height chain, Recent flex-fill with `max-height:none`,
   Running cap `40vh`, empty-line `14px` padding, scroll container without horizontal
   padding; no literal colors; theme tokens only.
4. All previous 80 tests stay green unchanged; v1.3 tests are a NEW suite.

---

# v1.4 increment — perceived latency and toolbar polish (user feedback 2026-11-14)

Issues: switching project/repo re-fetches from GitHub with no cache and no loading
state; the workspace dropdown is too narrow; Running and Recent sit too close; the
empty line is not horizontally centered; the dropdown label switches to the repo slug
instead of always showing the project; the GitHub go control is too small/unstyled and
sits slightly high relative to the toolbar buttons.

## 20. In-memory snapshot cache (client)

- The client keeps a session-lifetime in-memory cache `Map<workspaceId, Snapshot>`.
  It is NOT persisted to disk and is dropped when the page reloads.
- On a workspace switch (or when switching back), if a cached snapshot exists it is
  rendered immediately — the panel must not show the loading state and must not blank —
  while a fresh `githubActions.snapshot` read runs in the background (no `refresh: true`),
  replacing the entry on success.
- Cache writes happen only on a successful snapshot (never a null/error value).
- Cache is bounded (at most 20 workspace entries; oldest insertion evicted).
- A failed background refresh keeps the cached view and surfaces the existing error
  banner (no blanking).
- A workspace with no cache shows §21 loading.

## 21. Loading state

- New render state `loading`: selected workspace has no cached snapshot and a snapshot
  request is in flight. It renders a centered status line (role="status",
  aria-live="polite") with the localized text "Loading runs…" and no empty lines,
  lists, or headers.
- It is transient: on success → ready; on failure → the error surface; if a cache
  appears (switch back) → ready immediately.
- Existing `describeState` semantics stay unchanged (`describeState(null)` remains
  `error`); loading is a separate page-level condition layered above it.

## 22. Toolbar

- The dropdown label is ALWAYS the project/workspace title (never the repo slug); the
  option labels stay workspace titles.
- Dropdown sizing follows DSH picker conventions: `min-width:240px`, `max-width:360px`,
  `width:auto`, `text-overflow:ellipsis`, same height as the toolbar buttons.
- Repo identity is a separate control AFTER the dropdown and shows `repo.slug` text
  together with the GitHub icon, styled as an inline-flex "button-like" link:
  `display:inline-flex; align-items:center; gap:6px; height:32px; padding:0 10px;
  border:1px solid; border-radius:8px;` hover background, `white-space:nowrap`,
  the icon itself `display:block; flex:none; line-height:1`.
- The toolbar row and its left group use `align-items:center` so the dropdown, the repo
  link, and the action buttons share one vertical center line. The go icon is centered
  both axes inside its control.
- No repo → no repo control (unchanged).

## 23. Spacing and empty state

- `.gha-runs` gets an explicit vertical gap of 16px between Running and Recent.
- `.gha-empty-line` is horizontally centered (`text-align:center`) while keeping its
  14px padding and margin 0; its wrapper keeps the row-aligned inset.

## 24. v1.4 acceptance criteria

1. Cache: switching A→B→A renders A's cached rows immediately without a loading state
   and without clearing the list; the background read still runs; a failed background
   read keeps rows + banner; cache never stores a failed read; bound ≤20.
2. Loading: with no cached snapshot and a pending read, exactly one role="status"
   element with the localized "Loading runs…" text renders and no list/empty/header.
3. Toolbar: the selected option label equals the workspace title (never the repo slug);
   the repo control contains the slug text and the icon, is inline-flex + centered, the
   toolbar uses align-items:center, and the select CSS carries min-width:240px.
4. `.gha-runs` gap 16px and `.gha-empty-line` text-align center are present.
5. All existing 86 tests stay green unchanged; v1.4 tests are a NEW suite
   (`test/ux2.test.js`).

---

# v1.5 increment — cache lifetime and response ordering (verification follow-up)

Two source observations from the v1.4 independent pass, both affecting the user's
"switching should be instant" goal:

## 25. Cache survives panel unmount/remount

The snapshot cache from §20 currently lives in the page component, so leaving the
GitHub Actions panel (mounting another sidebar panel) and returning empties it and
refetches. The cache must live for the lifetime of the loaded client module (one
`Map` created once per module factory invocation), not per component mount:

- Mount → selection A with cache present ⇒ cached rows render immediately, no loading,
  background read still runs.
- Unmount the page and mount it again in the same page session ⇒ the same cache is
  used (no loading, rows from cache, background read runs).
- Cache is still dropped on page reload and still bounded to 20 entries (§20).
- No persistence to disk.

## 26. Same-workspace response ordering

Concurrent snapshot reads for the SAME workspace must not let an older response
overwrite a newer one:

- Each read carries a monotonically increasing request token per workspace; a completed
  read applies only if its token is the latest issued for that workspace.
- Out-of-order completion (request 1 resolves after request 2) leaves the value from
  request 2 in state and in the cache.
- A failed older request must not clear or error the newer successful value.

## 27. v1.5 acceptance criteria

1. NEW suite `test/ux3.test.js`: cache survives page unmount/remount (no loading, rows
   render, background read runs) and remains bounded/persisted-off.
2. Out-of-order same-workspace responses: the newer token wins in both rendered state
   and cache; an older failure does not surface an error over the newer success.
3. All 93 existing frozen tests stay green unchanged; v1.5 tests are a NEW suite.

---

# v1.6 increment — manual refresh reload (user feedback 2026-11-17)

Issue: the toolbar **Refresh** control currently re-reads the snapshot in the
background and leaves the previous runs on screen, so pressing it has no visible
effect while the request is in flight. User request: make the refresh control
animated and, on press, turn the panel into the same loading state it shows on a
first open with no cache, then display the data once it is obtained.

## 28. Manual refresh is a cold reload

A manual refresh is triggered by the **Refresh** control in the page toolbar and by
the **Refresh** control on the repo-issue surface; the error-surface **Retry**
control (which already routes through the same handler) keeps its cold reload
semantics. The banner Retry control remains a warm retry (unchanged).

- On activation, before awaiting the network, the active workspace's snapshot cache
  entry is removed and the body immediately renders the §21 loading state: exactly one
  centered `role="status"` / `aria-live="polite"` node with the localized `loading`
  text, and no run rows, section headers, empty lines, state cards, or previous runs.
  The toolbar (and any banner) stays.
- The client then issues `githubActions.snapshot` for the active workspace with
  `refresh: true` (§8), bypassing the Host caches.
- While that forced read is in flight, scheduled background polling for the panel must
  not issue or apply a snapshot read and must not replace the loading state; the manual
  reload owns the panel body. Polling resumes its normal `pollMs` cadence after the
  forced read settles.
- On success the forced snapshot is rendered as usual (Running/Recent rules, stale and
  historyWarning rules unchanged) and replaces the cache entry.
- On failure nothing stale returns: the §21 loading state ends and the existing error
  surface + error banner (Retry) renders; the failed read is never cached.
- While the forced read is in flight the refresh control is disabled, so repeated
  activation cannot start a second reload. It returns to idle when the read settles,
  including when it fails.
- A response for a workspace the user has left must not clear the loading state of the
  newly selected workspace or overwrite it (§26 rules unchanged); changing the
  workspace resets the refresh control to idle.
- With no active workspace the control is a no-op (no loading state, no read).

## 29. Animated refresh control

- Every refresh control (toolbar, repo-issue) renders an inline refresh glyph before
  its localized label: an `svg` with class `gha-refresh-icon`, `aria-hidden="true"`,
  `focusable="false"`, `currentColor` stroke, sized 16px, `display:block`.
- While a manual reload for the active workspace is in flight, the control carries
  `aria-busy="true"`, the `disabled` attribute, and the extra class `gha-refreshing`;
  its glyph rotates continuously. In the idle state none of `aria-busy`,
  `gha-refreshing`, or the rotation is present.
- CSS: `@keyframes gha-spin { to { transform: rotate(360deg) } }` and
  `.gha-refreshing .gha-refresh-icon { animation: gha-spin 1s linear infinite }`.
  A `prefers-reduced-motion: reduce` rule disables that animation (glyph stays
  visible). No literal colors; only host theme tokens and `currentColor`.
- The animation is decorative: the loading state's `role="status"` line is the
  accessible announcement; the button remains named "Refresh" (the existing `refresh`
  locale key; no new locale key).

## 30. v1.6 acceptance criteria

1. NEW suite `test/ux4.test.js`: pressing the toolbar Refresh control immediately
   replaces the existing rows with exactly one localized loading status (no rows,
   headers, empty lines, or state cards) and issues exactly one
   `githubActions.snapshot` call for the active workspace with `refresh: true`; when
   that deferred read resolves, its rows render and the loading state disappears.
2. The refreshed value replaces the module cache (leaving and returning to the
   workspace — or remounting the page — renders the refreshed value, not the
   superseded one), and the superseded rows never reappear during or after the
   reload.
3. A failed forced read ends the loading state with the error surface + banner and
   does not restore or cache the old rows.
4. While the forced read is pending, elapsed poll intervals issue no additional
   snapshot read and keep the loading state; after it settles, normal polling resumes.
5. The refresh control is disabled and `aria-busy="true"` with `gha-refreshing` and a
   `gha-refresh-icon` while the forced read is pending, and returns to idle after;
   the CSS defines the `gha-spin` animation plus a reduced-motion override (checked on
   the stylesheet text).
6. All 95 existing frozen tests stay green unchanged; v1.6 tests are a NEW suite
   (`test/ux4.test.js`).

---

# v1.7 increment — only GitHub-repo workspaces in the dropdown (user feedback 2026-11-25)

Issue: the panel's workspace dropdown lists every workspace on DSH, including
directories that are not GitHub checkouts. User request: show only workspaces that
have a GitHub repository, and remember the answer locally so the plugin does not keep
checking whether each workspace has a repository.

## 31. Workspace repository discovery and local cache (Host)

Add a new authenticated RPC method `githubActions.workspaces`.

- Request payload: `{}`, or `{ refresh?: boolean }`; only the literal value `true`
  enables a forced re-check. A malformed payload is `invalid-input`.
- Result value:

  ```ts
  interface WorkspaceRepoList {
    items: WorkspaceRepoEntry[]
    checkedAt: string               // ISO instant the list was assembled
  }

  interface WorkspaceRepoEntry {
    workspaceId: string
    title: string
    path: string
    repoStatus: 'ok' | 'no-checkout' | 'no-remote' | 'not-github' | 'error'
    repo: Repo | null               // same shape as Snapshot.repo
    checkedAt: string               // ISO instant of the detection that produced this status
    error?: string                  // present only when repoStatus === 'error'
  }
  ```

- The list contains every workspace currently in `ctx.workspaceRegistry.list()`, once,
  in registry order. A workspace whose id or path is unusable is an `error` entry; it
  does not fail the whole call.
- Repository detection uses the same §8/§9 rules as `snapshot` (GitHub remote
  selection, configured host). A `no-git` inspection failure becomes a per-entry
  `repoStatus: 'error'` with a short `error` string; it does not fail the list. An
  unavailable workspace registry or a missing `list()` function is `internal`.
- The method is read-only with respect to GitHub: it performs no GitHub HTTP request
  and never requires authentication state, so the dropdown is known before sign-in.

### Local cache

- Detection results are persisted as JSON under the DSH state directory:
  `$DSH_HOME/state/github-actions/workspace-repos.json`, where `$DSH_HOME` defaults
  to `~/.dsh`. The cache is not plugin configuration and is never written through the
  config editor.
- Each cached entry is keyed by workspace id and stores the workspace path, the
  detected `repoStatus`/`repo`, the check instant, and a **checkout signature**.
- The checkout signature is computed without spawning git: no `.git` entry means a
  null signature; otherwise the signature is a digest of the effective git config
  (resolving a worktree `.git` file and its `commondir`). A changed remote configuration
  therefore changes the signature.
- On a non-forced call, a cached entry whose workspace path and checkout signature both
  match is reused without invoking git. A missing entry, a path mismatch, a signature
  mismatch, or `refresh: true` re-runs detection and updates the entry.
- A second call with unchanged workspaces and signatures performs zero git process
  invocations.
- Cache writes are atomic (temporary file then rename) and best-effort: a missing,
  malformed, unreadable, or unwritable cache degrades to detection and never fails the
  RPC. Entries for workspaces no longer in the registry are pruned on the next save.
- The selected workspace, the four-operation `snapshot` route, and the GitHub run
  caches are unchanged.

## 32. Client dropdown filter

- On mount, and whenever the shell workspace-list identity changes, the Client asks the
  Host with `githubActions.workspaces` and an empty payload. While that first call is
  pending, no snapshot read is issued.
- After a successful answer, the toolbar select options are exactly the entries with
  `repoStatus: 'ok'` and a non-null `repo`, in the Host's registry order. Option labels
  remain the workspace titles. Non-repo workspaces are not selectable.
- If the stored/selected workspace is excluded by the filter, the panel selects the
  first admitted workspace and issues its snapshot read. No snapshot read is issued for
  an excluded workspace after the filter is known.
- With a successful answer and zero admitted workspaces, the toolbar renders no
  workspace select, the body renders one localized empty state
  (`state.noRepoWorkspaces`, with a short hint), and no snapshot read is issued. The
  page title and Refresh control remain.
- If the call fails, or the Host does not provide the method, the Client falls back to
  the pre-v1.7 behavior and lists every workspace from the shell, so an older Host or a
  transient registry failure never empties the panel.
- The toolbar Refresh control keeps its §28 semantics (cold snapshot reload for the
  active workspace). It does not force repository re-detection; a re-opened panel or a
  changed workspace list re-queries the Host, which re-detects only signatures that
  changed or were forced.
- The `github-actions.workspace` localStorage rule is unchanged: a stored id is used
  only when it is among the visible (admitted) workspaces.

## 33. v1.7 acceptance criteria

1. The Host exposes the eighth route `githubActions.workspaces` with the payload and
   result shape above, validates malformed payloads as `invalid-input`, and returns
   every registry workspace in order with per-entry statuses.
2. Detection reuses a matching cached entry (zero git calls), re-detects on
   `refresh: true` or a changed checkout signature, persists across handler instances
   through the JSON cache, and never fails the list because the cache is unusable.
3. The Client lists only `repoStatus: 'ok'` workspaces after discovery, selects the
   first admitted workspace when the current one is excluded, and issues no snapshot
   read for an excluded workspace or when zero workspaces are admitted.
4. A failed discovery falls back to every shell workspace, preserving the pre-v1.7
   behavior.
5. All existing frozen tests stay green after the approved test revisions (the route
   count/method list and the added workspace-discovery RPC fixture support); v1.7
   tests are a NEW suite (`test/workspace-filter.test.js`).
