# Long-context continuation — p5 / site adapters

## Current handback — 2026-12-08 18:23 +08

- Pushed docs/spec/research **`9898d01049d14c47363a9df579c0f481472a275c`**.
  Raw push `48037667140`: 121/120/1 per OS, R05 only.
- Pushed strengthened A08 tests
  **`d0b0f0a5492ff05489f26c74dcba690227be084a`**. Raw push `48038373005`:
  121/120/1 per OS, R05 only; all eleven continuation/cleanup cases pass,
  including fixed clock + next-step TOTP and same cookie jar/temp/deadline.
  Product adapters are unchanged from `bb7b216`.
- New PR head is **CONFLICTING / DIRTY** against updated base. No latest-head
  PR workflow exists. Earlier `bb7b216` merge-ref success below is historical,
  not a latest-head gate. p9 has been told exact SHA/run/count/conflict state.
- The authorized independent work is ready for coordinator handback. p5 will
  not merge/rebase or touch canonical without p9's explicit #5 integration
  window; all owned WIP is committed. Preexisting `pr-body.md` remains unchanged
  with blob hash `ba9f157e70de148a338604393946197e72f2425c`.
- Remote PR #5 description now comes from tracked `research/pr-summary.md`,
  correcting historical Agent Router evidence and internal mark projection.
  Keep future CI statements exact: raw push and PR merge-ref can differ.

## Prior product checkpoint — 2026-12-08 18:10 +08

This section supersedes the historical status below. Model environment confirms
`newapi/gpt-6.1-sol`, thinking `max`; network `/new` recovery is complete. Full
rules, task/manifests/specs/research, both adapter reports, both adapters/tests,
local/base/parity Engine+HTTP call chains, original node/browser mocks and E2E
were read; no claim is based only on the handoff summary.

- Current pushed product head: **`bb7b21631b4ac6b7fda71a83649114b86b2d1332`**.
  A08 minimal fix was already pushed by the prior session as `3216f11`. Preserve
  it; do not duplicate/amend it. This recovery added test-first `7f913ad` and
  success-only legacy cleanup `bb7b216`, not Engine/UI changes.
- `324fc4d` red PR `48033124251`: 118/115/3 per OS. `3216f11` PR
  `48033486787`: 118/116/2; A08 two cases green, but legacy success left a spent
  pending and broke existing Sub2API re-login. `7f913ad` PR `48035489472`:
  121/116/5, all three new legacy cleanup cases red. `bb7b216` push
  `48035876995`: **121/120/1**, only unchanged p2/R05.
- `bb7b216` **PR `48035889756` is success** on checked-out merge-ref
  **`37aed08f5659a3b8ea46d81fd34db87f0bbcecda`**, which includes reviewed main
  base **`11dc1a3d3ffd3150898353b61493a8e0a5f3d064`**. Both OS **156/156/0**,
  Chromium **20/20**, Docker, build/smoke and package success; tag-only publish
  skipped. All six site-adapter browser cases executed. Do not confuse its
  merge-ref coverage with the still-red raw push head.
- p9 merged #3 and is integrating #4; p5 has **not** merged/rebased or changed
  baseline. Wait for p9's explicit #5 integration instructions. Continue owned
  docs/spec/research independently. R05 test remains unchanged.
- Both adapters clear after successful adopt with explicit `clearPending` when
  present; otherwise legacy destructive `takePending` clears the spent inline
  record. Failure never invokes this success cleanup. This leaves the p3
  non-consuming+expiry contract intact and does not store manual codes.
- No credentials read, no repeated live login/check-in/challenge, no local test,
  analyzer, dependency install, build or artifact download. Preexisting
  **`pr-body.md` is unchanged**. Correct its stale remote PR claims through a new
  owned summary file, not by overwriting that WIP.
- p9/p3 were actually prompted via Herdr with the revised product/run evidence;
  pane reads showed receipt. Scope remains sites only; canonical is read-only.


## Resume without repeated approval

The user explicitly requires **超长上下文**: load complete task records, upstream/
downstream call chains and decisions. Preserve authorization, ownership, single
input/secret/pending contracts, completed SHAs, exact hosted CI and unfinished
work across compaction or `/new`. This is the existing task; do not create another
or re-ask authorization. Resume at this breakpoint, not from the old canonical
SessionStart directory.

## Fixed checkout, task and ownership

- Only edit `E:/MyNewProjects/Temp/azurekiln-gateway-checkin-sites-20261208`, branch
  `feat/site-adapters`, PR [#5](https://github.com/azurekiln2333/azurekiln-gateway-checkin/pull/5).
- Active task is `.trellis/tasks/12-08-site-adapters`, in progress. If necessary,
  set `TRELLIS_CONTEXT_ID=pi-<PI_SESSION_ID>` and run this worktree's task.py start
  for the existing task; no task creation. Current harness default cwd can still
  be canonical: use absolute sites paths and `Set-Location` in every command.
- Coordinator: **wA6:p9**. p8 is closed. p5 is the adapter worker. Canonical
  `E:/MyNewProjects/WebProjects/azurekiln-gateway-checkin` code belongs to p2;
  do not edit it. p3 owns account-parity Engine/routes/UI and the browser helper.
  Do not commit another worker's files or control their panes beyond authorized
  messages. Preexisting untracked `pr-body.md` in sites is not ours; preserve it.
- p5 owns sites adapters, corresponding mocks/tests/docs and task/spec records.
  Keep all existing features and prior changes; no unauthorized UI/workflow work.
- No self-merge/rebase or baseline update. Wait for p9's #3/#4 merge notice; agreed
  integration order remains #3, #4, #5, #7/account parity, #6 notifications.
  Preserve old Alice/Bob mark regression (R05/A04), fixed by p2's base dependency.

## Hard policies

Read project `AGENTS.md` and `C:/Users/lichengyu/.codex/AGENTS.md` in full. All
builds/tests/analyzers/install/package only GitHub-hosted Actions, no local
execution or artifact downloads. Local source/Git/text/metadata/hash and Herdr
coordination are permitted. Conventional Commits, English <=72 chars, no AI
trailers, stage status first and only owned files, commit/push each coherent
change. No deletion of temporary materials/worktrees; recycle only after directed
integration using AGENTS policy. Preserve TLS verification.

A dispatched subagent prompt must start `Active task: <task.py current path>` and
include complete context. User asked not to block on synchronous long subagent
waits; recent fixes were performed directly. Use read/edit/write tools for source.

## Shared contracts retained

- **Only `ctx.creds.turnstile`**. Each of New API login/legacy2fa/flowverify/
  checkin protected POSTs captures `turnstileOf(ctx)`, calls
  `ctx.rememberSecrets?.(answer)`, immediately clears the shared input, then uses
  local answer in encoded query. GETs/refresh do not consume. No options field,
  second answer, flag or Engine pre-clear before authed/status.
- Sub2API password login uses optional captured JSON `turnstile_token`, omitting
  it when empty. Both probes expose only bounded string `turnstileSiteKey` from
  public config; no hostname authorization claim. Login Turnstile failure has
  fixed non-echoing attention/needTurnstile/login metadata.
- Full unknown Sub2API reason passes `safeMessage` before cleanMessage/80 chars.
- **A07:** save new flow/legacy pending before inline second-factor POST even
  when code/TOTP exists. First login spends A; a missing-B failure retains the
  original flow/cookie/expiry. Later B/code resumes factor with one password
  login. Pending B-only calls recompute current stored TOTP; manual code is
  request-only, and absence returns needCode without requesting/spending B.
  Second-step Turnstile rejection sets needCode+needTurnstile when no seed.
  The p3 context reads pending non-destructively and expires it; both adapters
  clear only after successful adopt, never failure/finally. Prefer the
  explicit `ctx.clearPending()`; `bb7b216` supplies a success-only destructive
  `takePending()` fallback for the existing pre-parity Engine, which lacks it.
  p3 owns context expiry/ephemeral integration, not adapter code.
- p3's five-minute ephemeral caller-cookie binding retains original session
  without Store/activity writes or returning upstream secrets. Login A is never
  reused for check-in B. Standard newapi.checkin does send one empty-answer POST
  and maps upstream Turnstile rejection to attention (p3 PR7 asserts exactly one).

## Historical implementation SHAs and CI (through 88754b1)

Resume baseline: `5ac3ed7799f4ad5c8ab79823c9d68d3076b322f6`.
All commits below are independently pushed to this branch.

| SHA | Change | PR hosted run | Per-OS tests/pass/fail |
| --- | --- | --- | --- |
| `ee8d67b` | 44 direct-adapter red regressions | 48018637896 | 91/60/31 |
| `afde6b6` | four New API consume boundaries | 48021397582 | 91/87/4 |
| `57abec0` | full reason redaction | 48021635662 | 91/90/1 |
| `364e60a` | 17 Sub2API/sitekey red regressions | 48022094931 | 108/91/17 |
| `bc0df62` | Sub2API wiring, attention and both public keys | 48022406916 | 108/107/1 |
| `4c7a294` | first-grant mock/E2E and 2 node mock cases | 48023808145 | 110/109/1 |
| `02aa647` | A07 four meaningful red continuation cases | 48026075865 | 114/109/5 |
| `2a7217b` | A07 setPending before inline second POST | 48026305432 | 114/113/1 |
| `9de497f` | pending OTP/cleanup red follow-up | 48027811801 | 116/109/7 |
| `88754b131b944b2e3f6b994f48e3cd0637d078ac` | B-only TOTP, manual metadata and adapter success cleanup | 48028336401 | 116/115/1 |

All 69 newly added synthetic tests pass at `88754b1`. The remaining failure is
unchanged Alice/Bob identity-mark inheritance in `test/gateways.test.js:403/429`.
All workflows above are **failure overall**, not merge readiness. Browser,
Docker, build/smoke and packaging are skipped behind that dependency. The E2E
spec's corrected save-time first-login assertion has not run yet. Detailed full
SHAs, push runs and boundaries: `research/verification.md`.

## Live evidence and newly approved browser helper

Only p5 retains earlier live-account authorization; do not pass/read/print
`live-accounts.json` or run live scripts in this continuation. No repeat live
login/check-in/challenge. Historical docs/Engine script evidence date is
2026-12-08; script output is not current-head browser product acceptance. Gogo
already/no POST; Omni earlier +298 and later already/no POST; Agent Router old
script says success but no independently measured fresh delta; Xingchi and
Runanytime blocked. `docs/sites.md` now states precise limitations/time.

User approved lightweight extension in the installed browser, **no bundled browser
engine**. p3 owns all extension/UI/protocol code, activeTab+scripting only, no broad
host/cookie/storage permissions. Every operation binds exact panel document,
origin/sitekey/account/kind/action/nonce with 120s expiry; real user completes an
original-site widget. Use an independent extension-owned container/callback,
`response-field:false`, protected executeScript result IPC, never invoke original
callback/submit or read hidden inputs/accounts/storage/cookies. No fabricated
production tokens/challenges. IP/session acceptance requires user completion or
upstream confirmation; do not spoof XFF.

Evidence sent to p3/p9 and persisted:
- `research/popup-feasibility.md`: no original native Turnstile return handshake,
  Xingchi XFO DENY/frame-ancestors none, public key not panel hostname approval.
- `research/browser-helper-contract.md`: exact base/login paths, render options,
  script URLs and reference Siteverify IP behavior. Xingchi login callback stores
  locally until form submit; no demonstrated check-in widget. Runanytime login
  stores locally, but Security Check callback immediately POSTs check-in/PoW;
  NEVER invoke it. Both Runanytime callers use same public key and omit optional
  action/cData/execution. Keep IPC nonce out of widget cData absent upstream
  evidence. Previously missing public wrapper bundle was anonymously downloaded
  as text only; no script/challenge executed.

## Mandatory reads after compaction/new

1. Full user/project AGENTS; `.agents/skills/trellis-before-dev/SKILL.md`.
2. This task's prd/design/implement + implement/check manifests and backend spec.
3. Full `newapi.js`, `sub2api.js`, HTTP/Engine context/auth/status/check-in/login/
   verify call chains; adapter tests/mocks/docs and p3 pending context if changing
   related behavior. No cross-worktree edits.
4. Canonical read-only takeover `research/continuation.md`, base review
   `research/context-contract.md`, external `adapters-review.md` and
   `adapters-final-review.md` in review temp directory. Coordinator IDs there can
   be stale; this record says p9.

## Immediate next breakpoint

- A07, A08 and legacy success cleanup are pushed and verified. Preserve the
  complete matrix in `research/verification.md`; no further product repair is
  outstanding at `bb7b216` within adapter ownership.
- Independent docs/spec/task evidence is committed at `9898d01`, A08 retry
  strengthening at `d0b0f0a`. Preserve all files and unchanged preexisting
  `pr-body.md`. Latest raw push evidence and conflict state are above; hand back
  to p9 for the explicit baseline integration window. No task approval loop.
- Keep #5 pending integration until p9 supplies the explicit #3/#4 → #5 update
  window. Do not fix base R05 here. Require latest integrated node + browser +
  Docker + package jobs green before handback; the successful `bb7b216` merge-ref
  run establishes a prior checkpoint, not all future heads.
- Real user-completed extension verification, cross-IP/session acceptance and
  Runanytime PoW remain separate product gates owned by p3/coordinator/user.
  No full-product/live success claim follows from synthetic CI.
