# Five-branch integration preparation — pinned source and execution checklist

## 0. Result, authority and evidence boundary

**Use the reviewed base Store as the persistence owner; add parity structure operations and notification single-record candidates without replacing that owner.** Keep one recovering FIFO, execution-time snapshots, rename-before-publication, surviving same-ID live objects, and the existing notification object. The detailed recipe below is source preparation, not a constructed/validated merged tree.

User explicitly accepted notification repair handback at `10fef7f` and authorized this useful continuation: read canonical `1419a19` Store, parity structure locking and notification candidates; write only the existing notification task's **research** records. No new task/consent, no product/spec/test/workflow edit, no canonical writes, no merge/rebase/cherry-pick, no branch/worktree cleanup. Other workers retain all WIP. Coordinator **wA6:p9** owns **#3 -> #4 -> #5 -> #7 -> #6**; p2 base, p3 parity, p5 adapters, p4 this read-only preparation. Model confirmed `newapi/gpt-6.1-sol`, reasoning `max`; active context `pi-notify-01a254e4-5b88-75a6-8d30-07c3c7ad084c`.

**Coordinator acknowledgment during this turn:** timezone/structure and ephemeral-site boundaries are assigned to **p3** for verification and independently authorized repairs; **p2** only reviews the minimum timezone lock contract. **p4** owns preserving capture-before-finish / enqueue-after-successful-finish in the later authorized notification synchronization. This record itself applies none of those product changes. These are newly identified **cross-branch integration boundaries**; **N04-C1/N05-C1's original fixed-head source approval and green hosted evidence remain valid**, not reopened or revoked. B2's confirmed green evidence is appended without erasing B/B1 history.

All execution validation, syntax checks, tests, builds, analyzers, installs, packaging and browser work remain GitHub-hosted Actions only. Local operations here are full source reads, Git object/diff inspection, gh logs/metadata and Herdr coordination. No local product execution, artifact download, credential access or merge simulation. Store pseudocode below is a proposed integration edit for the coordinator, not code applied by this worker.

### Fixed reference names used in every file:line citation

| Ref | PR / branch / source SHA | Use |
| --- | --- | --- |
| **B** | #3 `feat/node-vue-rewrite`, `1419a19be6c181b0819ca060b2d424fbaf4fb0e0` | Requested canonical Store and Engine/HTTP/routes baseline |
| **B1** | #3 `7a227e8a2ea9583a4ea834e2de159c860b0cc69b` | Repairs two test syntax errors; product Store blob identical to B |
| **E** | #4 `feat/e2e-playwright`, `8bc2b773fb0892dc76bca0f7983b33e9ebdcaf49` | Fixed infrastructure/browser reference |
| **A** | #5 `feat/site-adapters`, `88754b131b944b2e3f6b994f48e3cd0637d078ac` | Reviewed adapter/mark/site capability implementation |
| **P** | #7 `feat/account-parity`, `73554b3c983b956eabd8a900f81cb5e6f96c4574` | Fixed structure-lock/import/candidate callers, before later p3 WIP |
| **N** | #6 `feat/notifications`, `10fef7fb04222d7959d523ebd2f6e787f2e4eaab` | Accepted notification branch; product tree equals reviewed `333117f` |

`B:server/store.js:124` means that path **at B**, not whichever moving worktree currently has that line. Frozen read-only inspection copies are under `E:/MyNewProjects/Temp/azurekiln-gateway-checkin-notify-integration-20261208/{base-1419a19,base-7a227e8,e2e-8bc2b77,adapters-88754b1,parity-73554b3}/`. They are source snapshots, not runnable worktrees or artifacts. Git commit IDs remain authoritative; retrieve any missing context with `git show <SHA>:<path>`.

During inspection canonical advanced to test-only `f68c4f7bdf6d7c98b52818693fce561b49877e16` (PUT busy regressions); p5 advanced to `3216f1124b026d5b230a71d477020c66b375a189` (Sub2API inline challenge retention). These are separately described below and **do not silently move the line anchors**. Re-pin all five tips immediately before actual integration. p3/p5 working-tree edits were observed and left untouched; no WIP is included in the fixed-source claims.

### Full context retained rather than replacing earlier decisions

Read the complete notification PRD/design/implement/manifests/progress, `review-followups.md` and retained `notifications-final-review.md`; B Store/Engine/HTTP/routes/scheduler and B1 candidate/secret tests; P routes including complete import/export, Engine, Store, ephemeral module, atomic/context tests; A complete two adapters, Engine/routes and browser mock; E workflow/fixtures/state; N complete Store/service/Engine/scheduler, notification regressions/settings caller. Also read the full shared operation contract, base final review, parity P01-P14 review, adapter final review, legacy preservation matrix and original E2E integration report. Existing `progress.md` retains tests-first reds and all earlier notification repair SHAs; do not remove it or reinterpret historical pending sections as current findings.

- Accepted notification N04-C1: `0721a626c366d4d680382a1f882d23113ffc3695`, PR/push **48028251146 / 48028238548**, success, 33/33 node per OS, 18/18 browser.
- Accepted N05-C1: `333117f7a14fce62428d11d5021b26858ea57de6`, PR/push **48029660116 / 48029653430**, success, 35/35 per OS, 18/18 browser. Independent `review_notify` cleared both; complete report remains `notifications-final-review.md:42-64`.
- Accepted records head N: PR/push **48031199510 / 48031187381**, success, same 35/35 and 18/18 plus build/smoke/Docker/package. Do not rewrite these as integrated evidence.
- B `1419a19`: PR/push **48028721030 / 48028710848** failed, each 41 entries / 39 pass / 2 failed files: `test/secret-boundaries.test.js:112` unexpected `}` after a lost test declaration; `test/store-candidates.test.js:40` duplicate `const live`. Full failing hosted logs were read. This is historical **test syntax**, not evidence to discard the candidate API.
- B1 `7a227e8`: PR/push **48032248716 / 48032237345** success, **46/46** per OS, syntax/build/smoke/Docker/package. B/B1 Store blob is **`097af4b425dcad5b895c459641ff5a86dc6602f3`** in both. B1 tests restore the session-migration wrapper/reference assertion rather than removing the regressions.
- P: PR/push **48029672636 / 48029660981** failure, **75 / 40 pass / 35 fail** per OS; many successful-create/import callers receive 500 because P calls `commitAccounts` while its own old Store has no such API (P Store `:35-45`, P route `:776,928,943`). The logs additionally show inherited adapter/ephemeral dependencies; **do not classify all 35 as one defect or claim they pass once copied**. Preserve all assertions and re-run integrated.
- A: PR/push **48028336401 / 48028324463** failure, **116 / 115 pass / 1 fail** per OS. The remaining Alice/Bob old-mark assertion is `A:test/gateways.test.js:403,429`; browser/build/Docker/package are skipped behind verification failure. Its six pending-continuation regressions pass; original A07 and later A08/I01 boundaries are in the independent report.
- E: PR/push **47980244511 / 47980237832** success, 13/13 node per OS and 14/14 browser at E's own older baseline.

Hosted failure log copies, without product execution/artifacts, are under the Temp inspection root as `run-48028721030-failed.log`, `run-48029672636-failed.log`, `run-48028336401-failed.log`. Public run IDs above remain durable evidence even if temporary copies are recycled later.

## 1. Exact overlap inventory, not a fabricated conflict prediction

Computed from each pair's **actual common ancestor** using changed-path intersection and blob IDs; no merge/merge-tree/rebase was run. A shared changed path requires semantic reconciliation but is not proof of a textual conflict. A clean textual merge does not prove behavior.

| Integration stage / pair | Shared changed paths requiring inspection |
| --- | --- |
| B1 + E | `.gitignore` only, ancestor `58de6ce2abd8681a46320e824f0bebcfed9a512c` |
| B1 + A | `server/engine.js`, `server/index.js`, ancestor `dd7a5bde3aedfa744224cd866db981cadf83cad9` |
| B1 + P | `.gitignore`, `.trellis/spec/backend/index.md`, `docs/api.md`, `server/{engine,index,store}.js`, ancestor `58de6ce` |
| A + P | `docs/api.md`, `server/{engine,index}.js`, both `server/gateways/{newapi,sub2api}.js`, `web/src/styles.css`, ancestor `465e7de3c8da32fd9cdf1cce7e44242c97a175c9` |
| B1 + N | `.gitignore`, backend spec index, `docs/api.md`, `server/{engine,index,scheduler,store}.js`, ancestor `58de6ce` |
| A + N | `docs/api.md`, `e2e/mock-upstream.js`, `server/{engine,index}.js`, ancestor `465e7de` |
| P + N | backend spec index, `docs/api.md`, `server/{engine,index,store}.js`, ancestor `465e7de` |
| E + A / E + P / E + N | No independently changed-path intersection after their ancestor `465e7de`; later feature tips already include E infrastructure descendants. Do not copy old E modules over later features. |

At E/A/P/N all four `.github/workflows/ci.yml` blobs are **`079ada328a8065fe9757823f8f9b954b38a29b1a`**; `package.json` **`620d19b81f74eccb08122343b401348332f98c38`**, lockfile **`8c7db39d17b69384cd5a98c12189740547013227`**. There is no four-way dependency/workflow disagreement to solve by regeneration. All fixture blobs are `4e8eb4003182dedd4b5a26309def162a70cd8750`; later A/P/N helpers agree at `d203449bcbff3a8fe805fc5f3521ccb55e69bb7d` (checkbox uncheck, versus E's older click).

## 2. Store contract to preserve exactly

### 2.1 Three clocks: candidate capture, execution snapshot, publication

1. **Submission/capture:** B Store `:82-96` represents an exact existing live object as `{id,live:true}`, not a cloned value. A detached replacement/new item is `structuredClone`d immediately. `N:server/store.js:36-40` clones notification config fields, receipt and the one daily candidate at submission. Caller changes after submission cannot alter a detached candidate.
2. **FIFO execution:** B `:99-108,124-145` materializes untouched IDs against **current** state, builds from current settings/activity/other fields, and calls the sanitizer then writer. A live placeholder whose ID vanished throws `STORE_CANDIDATE_CONFLICT`; do not silently resurrect it. Ordinary saves do not capture JSON before joining the queue.
3. **Atomic disk boundary:** B `:69-79` serializes sanitized state, writes mode 0600, renames, and throws `STORE_WRITE_FAILED` on write/rename failure. No live candidate publication occurs first. Keep this synchronous boundary; no HTTP, lock acquisition or nested `await store.save()` inside the FIFO callback.
4. **Publication:** B `:111-120` deletes obsolete same-ID fields and assigns the supplied replacement **into the surviving live object**. New IDs become new objects; removed IDs disappear. Collections may become new arrays: **same-ID object identity is promised, successful array identity is not**. B `commitAccounts` only publishes sites/accounts. N `:63-71` only publishes supplied channels/events, one receipt key, one daily date/account record. Do not assign `this.state = snapshot` or replace `this.state.notifications`.
5. **Rejection vs queue recovery:** `const write = this.writing.then(...)`; `this.writing = write.catch(() => {})`; `return write`. The caller receives failure while later writes remain usable. Returning the recovered tail would regress R03 and phantom-candidate protections.

### 2.2 Ownership / identity table

| Field / object | Owner and required integrated behavior |
| --- | --- |
| `state`, `settings`, `activity` | Read latest at execution. Candidate account publication must not replace unrelated live objects or rewind activity/timezone. |
| `state.accounts` / `sites` | B `commitAccounts` owns candidate membership; unchanged members are original live refs. Same-ID replacement updates that object after rename; remove obsolete keys as B does. |
| `account.session`, `secrets`, nested schedule | No independent nested-reference promise; replacement deliberately changes these under route account locks. Preserve encrypted sessionId and live outer account identity for `ctx.checkpoint`, `WeakMap` secret scopes and scheduler references. |
| `state.notifications` | Initialized once by `NotificationService` (`N:server/notifications.js:68-74`), then stable for `service.state`. `commitAccounts` must never publish its cloned copy. |
| `notifications.channels/events` | Detached config only; both fields publish after rename into existing notification object. Build patch on config queue from latest committed config (`N:88-96`). Never publish config before save or restore a stale whole notification object after failure. |
| `notifications.dedup/sent` | Receipt commits update only `[kind][key]` after rename. Never reserve before preflight/persistence. No HTTP on failed reservation. |
| `notifications.daily` | Merge **one** `{date,accountId,record}` with the latest committed map at execution; never replace the map from a capture-time full snapshot. Failed retry capture retains previous committed entry or absence. |
| daily/sent submap identities | Store writes preserve them. Do not overstate this as a perpetual guarantee: N `prune` at `:323-327` intentionally replaces daily/sent maps during bounded retention. Never hold a stale submap reference across asynchronous service work; stable `service.state` is the enduring contract. |

### 2.3 Minimal executable Store reconciliation recipe (coordinator-only)

Start with **B's entire Store security/candidate skeleton** (`SecretScope`, sessionId migration, `#snapshotState`, writer, candidate helpers and `commitAccounts`); keep P's only Store addition `MAX_CHECKINS`/`markCheckin` (`P:server/store.js:7,115-121`). Discard neither security nor rejection to take an older feature Store. Extend only the existing base `save` body with N options:

```js
save({ notificationConfig, notificationReceipt, notificationDaily } = {}) {
  // Copy only the submitted config fields / receipt / single daily record now.
  const config = notificationConfig === undefined ? null : structuredClone({
    channels: notificationConfig.channels, events: notificationConfig.events,
  });
  const receipt = notificationReceipt === undefined ? null : { ...notificationReceipt };
  const daily = notificationDaily ? structuredClone(notificationDaily) : null;
  const write = this.writing.then(() => {
    const notifications = this.state.notifications;
    const nextState = config || receipt || daily ? {
      ...this.state,
      notifications: {
        ...notifications, ...config,
        ...(receipt ? { [receipt.kind]: {
          ...notifications[receipt.kind], [receipt.key]: receipt.at,
        } } : {}),
        ...(daily ? { daily: { ...notifications.daily, [daily.date]: {
          ...notifications.daily?.[daily.date], [daily.accountId]: daily.record,
        } } } : {}),
      },
    } : this.state;
    // Retain B's actual sanitizer/source-scope and writer. No raw JSON bypass.
    this.#writeSnapshot(this.#snapshotState(nextState, this.state));
    if (config) Object.assign(this.state.notifications, config);
    if (receipt) this.state.notifications[receipt.kind][receipt.key] = receipt.at;
    if (daily) {
      this.state.notifications.daily[daily.date] ||= {};
      this.state.notifications.daily[daily.date][daily.accountId] = daily.record;
    }
  });
  this.writing = write.catch(() => {});
  return write;
}
```

This is the agreed existing API, not a new public endpoint or invitation to generalize transactions. `commitAccounts` retains its own body at B `:131-145`, same `this.writing`, and explicit `#snapshotState(nextState,this.state)` source so current account scopes mask diagnostics even when replacement inputs are detached. Do not have `commitAccounts` call queued `save` from inside its queue, or create a separate notification disk queue: the fixed temp filename and whole-document replacement require one FIFO.

N's lazy service defaults already support a version-1 Store with no notifications key; either retain N's empty-state field or retain B's absence and initialize through the service, but ensure notification candidate paths run only after that initialization. Do not replace ordinary state/settings projections with private notification state; `/api/state.settings` remains non-secret.

### 2.4 Required interleavings, not just happy-path counts

| FIFO order / failure | Assertions required at the integrated head |
| --- | --- |
| ordinary save -> config commit -> ordinary save | Both ordinary saves read at execution; rejected config never reaches GET/transport/restart; successful config survives later saves. |
| daily A -> commitAccounts(replace B, retain actual live A) -> receipt -> daily C -> ordinary save | All committed daily/config/receipt fields survive; latest unrelated live account/settings survive; same-ID B remains the actual object; detached caller edits have no effect. |
| commitAccounts -> config/daily -> ordinary save | Account publication changes only collections; notification publication changes only its fields; service.state stays the same object throughout. |
| failed account candidate -> later notification candidate / ordinary save | Failed replacement remains absent in both live and disk; later notification save may persist **existing live executed account results**, not rejected detached input. |
| failed notification daily -> unrelated account candidate / ordinary save -> reload/tick | No rejected daily outcome or receipt; previous committed daily entry retained. Later live lastRun/history/activity/rotated credentials may persist: **no account-result rollback**. |
| failed receipt -> restart -> retry, incomplete config -> repair | Zero HTTP and zero phantom suppression before a durable reservation; once a real uncertain attempt starts, suppression persists. |

Keep B1 `test/store-candidates.test.js:27-94` and N `test/notifications.test.js:644-969` unchanged in meaning, then add the mixed account/notification FIFO regression during authorized integration. Existing independent tests do not yet execute both APIs together.

## 3. Parity structure locks are not the Store FIFO

### 3.1 Actual full write chain

`P:server/index.js:1015-1020` parses/validates whole input **before** `structuralWrite`. `:152-159` uses a private Symbol with `Engine.exclusive`; stable-sorts and deduplicates account IDs. `applyTransfer :579-583` holds structure lock, waits for the current account operations, **then** calls `planTransfer :586-619` on current live objects. `commitTransfer :622-700` builds shallow arrays containing original unchanged object references, detached sealed replacements and new records; initializes only new schedules; awaits `store.commitAccounts`; only afterward clears replaced pending entries.

- Preserve order **structure -> sorted account locks -> Store FIFO**. Saved Engine operations take **account -> Store FIFO** and must never acquire structure from inside an account callback. Store callbacks acquire no route locks. Notification config/delivery/summary writes use the Store FIFO without taking structure or account locks.
- Structure serializes account POST/PUT/DELETE/import and site create/edit/delete (`P:751-810,910-956`); this prevents a waiting import from losing a concurrent new account or resurrecting a deleted one. Per-account locks alone cannot protect membership across the pre-wait snapshot.
- P's successful PUT/POST **already** uses detached candidates; do not transplant B's `applyAccountInput` wrapper (`B:180-186`) that assigns to the live object and clears pending **before** a candidate commit. Reuse B's pure `applyAccountDraft` semantic changes on the detached P draft; clear process-local pending/identity continuation only after durable commit succeeds.
- P always reschedules its PUT draft and compares ciphertext (`P:940-946`); replace those portions with B's semantic `verificationChanged`/`scheduleChanged` (`B:190-304,424-427`). Same-value secrets and metadata must preserve retry/nextRunAt/**scheduleRunDate**; TOTP-only actual changes trigger default verification. Do not undo R05 old refresh/cookie/session/mark cleanup.
- After successful candidate publication resolve the live account again (`store.account(id)`), use `verifyUnlocked` while still holding its account lock, then materialize the public view **after** releasing that lock. Both P create `:926-930` and update `:936-947` currently copy busy=true inside the callback. Carry p2's final honest projection fix into these candidate routes too; do not set `busy:false` unconditionally because a genuinely queued next operation must remain visible.
- P replacement/import `:647-669` spreads the old account and deliberately resets identity/session/secrets/status, preserves schedule and pending retry. Compare its identity-changing replacement policy with B's `mark = null` at `B:index.js:282`: a portable local-ID credential replacement must not retain the old adapter grant merely because the outer account ID survives. Remove only old identity-owned mark/verification metadata from the **detached** candidate under the agreed policy; do not erase historical notification aggregates, replay credentials or rewrite import matching.

### 3.2 Additional cross-branch race to exercise before integration

**Proposed minimum owner decision, not an applied product change:** the timezone route currently lies outside P's structure lock (`P:index.js:731-738`; B's awaited version `:326-334`). A candidate PUT/import can clone a schedule, enqueue behind a blocked Store write, then a concurrent timezone PUT immediately calls `rescheduleAll` on live objects. B's detached replacement is correctly frozen, so its later publication can overwrite the freshly rescheduled live `nextRunAt`/`retry`/`scheduleRunDate` with the pre-timezone candidate. Same-ID outer identity and the Store FIFO do not solve this capture-time plan conflict.

Exercise: block FIFO -> start metadata PUT/import and observe its candidate queued -> submit real timezone PUT -> release FIFO -> inspect final timezone and every schedule field across reload. **N04-C1 protects summary readiness, not this membership/draft overwrite.** The smallest consistent extension to discuss with p2/p3 is to route genuine timezone reschedule writes through the **existing structure lock** too, preserving the same awaited save. That serializes collection drafts with timezone changes without making automatic Engine work take structure; it need not wait for every account lock, so N04's actual running-work/reschedule interleaving remains possible. Do not silently add a second scheduler transaction mechanism or block all busy accounts. This turn authorizes recording this recommendation only.

## 4. Per-branch executable integration checklist

### Stage #3 — establish the base owner, then preserve its final head

- [ ] Integrate a fixed base revision including B1's syntax repairs; keep B Store `:28-66` sessionId migration/security snapshots, B HTTP `:18-164,240-288` complete operation scopes including stripped response Authorization values, B Engine `:80-185` checkpoint/finish cleanup, R01 containment and R23 own-key validation.
- [ ] Read p2's final PUT busy fix and exact PR CI. At B `index.js:421-429` projection is still inside `exclusive`; test-only `f68c4f7` adds success/real-queued-operation assertions at `test/base-review.test.js:163-218` and is deliberately red at PR/push **48032911205 / 48032900325**. Do not call this fixed from B1's earlier green run. The later B2 fix and exact successful evidence are appended in section 6; use B2's post-lock projection when integrating.
- [ ] Retain all base/checkpoint/scheduler/secret/candidate tests, including R05 Alice/Bob mark cleanup and R06 failed checkpoint propagation during both normal and uncertain confirmation. Do not weaken them to match older feature Engines.
- [ ] Gate #3 with its own final full SHA / hosted results; later use that exact head as the owner of shared code, not an old source file copied from E/A/P/N.

### Stage #4 — preserve additive test infrastructure

- [ ] Resolve `.gitignore` adjacency by retaining base `data/` plus E `playwright-report/`/`test-results/`; retain credentials/runtime exclusions. No generated output in Git.
- [ ] Keep E workflow browser job/dependencies (`E:.github/workflows/ci.yml:111-147`) and package `needs:[verify,docker,e2e]`, pinned Playwright 1.57.0 package+lock. Do not regenerate dependency files or drop the cloud guard/immutable action pins/HTTPS policy.
- [ ] Keep fast-batch observation at `E:web/src/state.js:46-50`; it observes the POST-provided batch as well as previous polls. Later P's freshness edits must coexist with it.
- [ ] Keep existing 14 UI assertions, especially stop/start state; validate p2 busy fix rather than raising waits or changing card priority. Preserve app-state setup through real UI; only synthetic upstream control routes may be manipulated.

### Stage #5 — add adapters to the secured base, not the inverse

- [ ] `A:server/engine.js:101,136-141` contributes `ctx.mark` and mark/site metadata persistence only; B's protected fetch, sealed sessionId, safeMessage/safeValue, checkpoint, confirmStatus and cleanup remain. Place `account.mark = ctx.safeValue(mark)` **before final scrub**, not as unprotected state after scrub. B's public `session.issuedAt` already exists; keep one field.
- [ ] Keep A gateway implementations including route-family detection, fixed/ranged rewards and unknown-reason pre-format redaction (`A:sub2api.js:28-35,95-127,325-390`), New API fail-closed encryption (`A:newapi.js:174-201`), upstream-owned default month (`:258-266`), login-as-check-in mark/evidence and `await ctx.checkpoint?.()` **before** dependent profile reads (`:340-376`). No successful password login is itself proof of a reward.
- [ ] Keep A site `loginCheckin` validation/toggle/reprobe preference (`A:index.js:309-321,346-357`, `SiteDialog.vue`). Later merge those checks into P's **detached** site candidates, not live mutation before commit.
- [ ] Preserve one-use New API answers at all four protected POST boundaries (`A:newapi.js:268-290,454-458,600-604`), Sub2API `body.turnstile_token` password login only, no second field and no factor-body invention. Latest p5 `3216f11` now sets Sub2API pending before initial inline OTP (`server/gateways/sub2api.js:286-287`); carry its owner-approved final tested successor rather than A's obsolete missing-inline branch.
- [ ] A already retains New API challenge before inline factor and clears only after adoption (`:471-487`). B's old destructive `takePending` must be reconciled with P's non-consuming expiry-bounded read and adapter clear hook; otherwise A's direct-context successes do not establish saved Engine continuation. **Introduce these small shared context hooks during #5 integration, not only later in #7**, because the new inline-retention adapter is already dependent on successful-adoption cleanup; the later A2 re-login failure below provides concrete evidence. Keep B's scope collection/checkpoint security while adding the chosen pending holder/hooks.
- [ ] Keep A CSS switch-row additions (`web/src/styles.css:123-124`), later P narrow-screen edit visibility (separate hunks). Keep A mock route families/login grant and no-`month` defaults; don't replace it with old E/N mock.
- [ ] Require the previously failing Alice/Bob regression to turn green against integrated B R05. A's 115/116 is not approval to remove it. Read the final p5 A08 regression/implementation CI and independent review before accepting a newer head.

### Stage #7 — compose parity into those secured contracts

- [ ] Store: **only** add P `MAX_CHECKINS` and `markCheckin`; preserve B writer/candidate/security spine. P's old `save` (`P:store.js:35-45`) snapshots at enqueue and swallows failure; never restore it or add a no-op `commitAccounts` shim. P's caller legitimately depends on the real API.
- [ ] Routes: preserve P structure/sorted locks and detached candidate membership; inject B draft-validation/R05/R12/R13 and final busy projection as described in section 3. Carry A `loginCheckin` and current probe metadata into P site candidates. Keep B awaited timezone save, containment and own-key gateway checks; add P transfer/preview routes and per-route body limits without replacing them.
- [ ] Engine context: start from B's SecretScope/protectFetch/checkpoint owner (`B:80-147`), add P `ctx.creds.turnstile`, per-ephemeral pending Map, `hasPending`, non-consuming `takePending`, `clearPending` (`P:100-156`), and A `mark`. Make the scope collector read the **chosen pending holder**, not hard-coded global `this.pending`, so temporary challenge secrets remain operation/context-scoped. `ctx.note(kind,ok,message)` remains an append, not a redefined event.
- [ ] Engine authentication: P pending/code branch (`P:197-202`) must accept stored TOTP when no manual code, keep the adapter as pending-clear owner, and retain B checkpoint after every successful adapter login/refresh including this newly introduced pending branch. Existing p3 Engine WIP contains the TOTP guard fix but is not a reviewed commit at P. Do not retain the submitted code, replay Turnstile A for B, or swallow STORE_WRITE_FAILED while confirming a check-in.
- [ ] Saved operations: carry P turnstile/code options into B outer try/finally cleanup, sanitizing new reward/history/checkin/month-record/batch projections. Clear one-shot fields on each exit while keeping current scope active through publication. Keep `completePeriod` upstream-only (`P:264-269`), confirmed checkin history (`:272-286`) and detailed batch fields, not the stale plan text suggesting fabricated panel-midnight resets.
- [ ] Ephemeral call chain: P `ephemeralOperation :375-395` -> `EphemeralSessions.run` -> Engine context with `ephemeral:true` -> B checkpoint guard (`B:143-146`) must cause **no Store.save/activity/global pending**. Bind caller/browser+site+original credentials; exclude code/Turnstile from binding; preserve context across separate login/checkin challenges for 5 minutes/64 slots (`P:ephemeral-sessions.js:9-102`). Do not clear a continuation's reusable scope/session as though it were a saved one-request operation; clear one-shot inputs/notes each call and drop context on completion/expiry.
- [ ] Additional no-state side-effect gate: B/P context selects a live `store.site` (`B:81`, `P:77`) and A `rememberVariant` mutates `ctx.site.info` (`A:sub2api.js:104-110,344-359`). An unsaved status route discovering a new family can therefore mutate live site metadata despite the guarded credential checkpoint. Exercise fallback detection through preview and compare full live state/disk before/after. Minimal recommendation: use a detached site descriptor for ephemeral contexts rather than disable saved-account capability learning. Owner review required; no product change applied here.
- [ ] Adapters: retain A as protocol owner, not P's older options.turnstile/non-consuming implementations. Merge only P calendar projection `monthRecords/lastCheckinDate` (`P:newapi.js:355-389`, `P:sub2api.js:223-226`) into A's status shapes, including disabled and multi-family variants. Do not lose A encryption fail-closed, login grant, one-use or default-month fixes to get calendar fields.
- [ ] UI: keep P drawer/transfer/unsaved controls and `freshStatus(account,now)` (`P:state.js:103-125`) plus E fast-batch changes; retain A SiteDialog toggle and switch-row styles. P styles keep the sole narrow-screen site edit entry visible; do not restore A's older `display:none` at `A:styles.css:251` over P's R20 fix.
- [ ] Preserve legacy import/export exact-byte contracts, v1 backup and matching/concurrency assertions (`P:parity-atomic.test.js:47-205` plus transfer/browser cases). Read latest p3 L01/L02/I01 and lightweight-extension acceptance; paste fields or synthetic widgets do not certify real user-completed original-site popup. No Chromium/Electron/browser engine enters product/Docker packaging.

### Stage #6 — integrate notification candidates last

- [ ] Store: apply section 2 recipe to the already integrated B+P Store; retain markCheckin, sessionId, SecretScope and commitAccounts. No separate disk writer, no swallowed save, no full-notification candidate or whole-account rollback.
- [ ] Engine checkin: preserve the integrated P signature `checkin(id,source,{turnstile})`; insert N's nominal date snapshot **before the account lock** (`N:engine.js:253-255`), synchronous safe capture after final lastRun/history/checkin mutations, original awaited `store.save({notificationDaily:outcome?.daily})`, then enqueue (`N:315-317`). Keep B outer `finally ctx.clearSecrets()` and checkpoint propagation. Do not move aggregate capture into the delivery queue or commit a second account candidate.
- [ ] Attention hooks need a **new-placement reconciliation**, not a wholesale N finally copy. B `finish :178-185` calls `ctx.clearSecrets()` in its finally; if N's old `notifyResult(...ctx)` is simply put after `await finish`, one-time/old secret scope is already cleared. Capture a detached sanitized attention outcome **before** calling finish; await the unchanged finish; only on success enqueue that captured outcome. Keep this code in the operation's existing finally so original attention errors still propagate, and skip delivery when save fails. Apply to status/login/renew/verify (`B:273,384,405,441`; old N hooks `:246,345,367,397`). Use already captured outcome, never async callbacks that re-read a cleared ctx.
- [ ] Scheduler: use N's private `{at,date}` metadata extension and runtime `runningDates` (`N:scheduler.js:68-88,100,124-174`) while retaining B R14 previousRunAt nominal filter, post-await due recheck and R15 valid/gap/fold mapping (`B:scheduler.js:41-50,67-85,136-162`). Preserve public `nextRunAt` number/null, retries' original nominal date, disabled-plan clearing, STORE_WRITE_FAILED and finally marker cleanup. Do not replace running-date checks with a blanket busy gate.
- [ ] Startup/routes: add service construction/wiring and authenticated notification endpoints (`N:index.js:14,120-127,293-309,528`) to the integrated route module; keep P ephemeral server-close cleanup and B shutdown rejection. Keep notifications private outside settings/public fullState. Config API service queue remains independent of structural membership locking.
- [ ] Summary: retain N preflight before durable receipt, execution-snapshot receipt/daily boundaries, historical date consideration, active occurrence before future live-plan skip (`N:notifications.js:184-190,201-240,276-320`). Do not let a failed capture revive via later commitAccounts/ordinary save/tick, and do not block old-D summary on actual unrelated D+1 work.
- [ ] UI: add only N SettingsDialog child connections; retain dialog-open baseline + latest-state comparison and accurate toast (`N:SettingsDialog.vue:16-28,60`). Do not restore old unconditional timezone PUT. Keep P App/detail/transfer controls and A site settings untouched.
- [ ] Mock conflict: retain all A route variants/auth/first-login grant. Add N notification collection initialization/reset and `/notifications/receive`, `/notifications/reject`, `/__control/notifications` (`N:e2e/mock-upstream.js:13-15,83-95`). No app reset endpoint, fake route bypass or credential disclosure. Keep later shared checkbox helper/fixture and union all distinct spec files.
- [ ] Docs/spec indexes: union accepted endpoint/field additions in `docs/api.md`; keep parity account-verification and notification delivery links in backend index. Never replace other tasks/research or erase historical failed CI to make the handoff appear all-green.

## 5. Integration-only acceptance matrix and independent recommendation

These checks are **future hosted work for the coordinator/integrating owners**, not local commands executed by p4 and not a new testing dependency.

| Gate | Required actual path and assertion |
| --- | --- |
| S1 mixed candidate FIFO | New integrated test using the real Store with commitAccounts plus notification config/receipt/daily interleaving; preserve execution-time unrelated state, same-ID account/site objects and service.state; no candidate publication before rename. |
| S2 failure recovery | Real failed rename for each candidate type -> unrelated successful write of the *other API* -> reload. Failed detached input absent, prior committed daily/config/receipt intact, later saves recover. Keep executed live account results/grants semantics. |
| L1 membership concurrency | Real routes: blocked rotating operation -> replace import -> queued create/delete/site edit; no lost account, resurrection or old orphan rotation; all locks release. P atomic tests stay meaningful. |
| L2 timezone vs candidate | FIFO barrier + detached PUT/import + actual timezone route; final plans match final timezone without cancelling metadata-only retries. Keep genuine running-work N04 timezone-summary interleaving. |
| E1 secret lifecycle | Synthetic old/new short/Unicode grants, code, pending cookie/flow token and Turnstile echo through actual HTTP/adapters, saved and ephemeral paths, then notifications. No raw value in API/state/history/activity/daily/payload/log, diagnostics remain useful. Exercise attention capture before finish clears scopes. |
| E2 checkpoint | Rotated credential visible while next upstream request is blocked; failed checkpoint prevents that request and rejects (including uncertain confirmation and pending factor branch). Ephemeral equivalent performs zero Store writes/notes. |
| E3 no-state preview | Capability fallback must not mutate shared site info in a temporary context. No global pending or Store write, per-binding continuation remains isolated. |
| N1 occurrence readiness | Retain N tests `:385,438,476,497,566,605`: retries/jitter/restart, real running reschedule summary wait, actual unrelated next-day work, overlapping ticks and DST. |
| N2 candidate durability | Retain N tests `:792,821,872,944`: slow HTTP cannot delay account-save daily durability; detached single records; failed original save -> unrelated save/reload/tick; capture-before-save and propagated failure. Add commitAccounts interleaving rather than weakening old assertions. |
| UI | Union original 14, adapter cases, parity import/detail/one-off and notification browser cases. Stop/start and completed PUT idle honest; a genuinely queued action still busy; real poll does not overwrite external timezone. Keep populated narrow/mobile controls. |
| Hosted delivery | Syntax/node/build on both OSes, Linux built-server smoke, Docker, real Playwright, runnable package; non-tag release skip is expected. Each stage's **actual merged PR head** all applicable success before its authorized merge; inspect complete failing jobs and fix owner scope. |
| Real verification / legacy retirement | Separate actual installed-browser extension user-completed original-site return/resume evidence from synthetic mock/old live probes. Preserve PR #2 until legacy matrix + final integrated/main CI gates pass. This preparation grants no merge/archive/cleanup permission. |

**Independent recommendation:** integrate small semantic hunks into the secured base owner, not alternating whole-file “ours/theirs”. First prove the one-FIFO Store composition with mixed-candidate tests, then reconcile structure/draft/timezone ownership, then Engine scope lifetime and pending/checkpoint behavior. N04/N05's accepted fixes should be retained verbatim in behavior, but their old base Engine placement is not safe to transplant blindly. The concrete remaining recommendations above are bounded cross-branch verification/owner decisions, not authorization for this worker to rewrite the application.

## 6. Later exact-head observations — source/evidence updates

### B2: PUT projection repair is now hosted green, not still a pending blocker

While this record was being written, p2 committed **`4bb58cd5fffb5a610a3b9938c931c5fe7c660817`**. The only product hunk is `server/index.js:421-435`: the exclusive callback returns `{account,verify}`, the route awaits it, then calls `engine.view(account)` outside the lock. This preserves an honestly busy queued next operation rather than forcing false. Both regressions from `f68c4f7` pass in the actual job logs. PR **48034396361** and push **48034383163** are both **success**, each OS **48/48**, with syntax/build/Linux smoke/Docker/package success and expected non-tag release skip. Base still has no browser job until #4. B2's Store blob still equals B/B1 (`097af4b425dcad5b895c459641ff5a86dc6602f3`). Use B2 or its reviewed successor for actual integration; fixed B line anchors above remain valid historical source references.

### A2: inline Sub2API continuation fix has a real old-Engine dependency

p5 first added test-only **`324fc4d3d28209dc772f06b0448b13fad3bba11d`**, then product **`3216f1124b026d5b230a71d477020c66b375a189`**. Product diff only moves `ctx.setPending({token:temp,expiresAt:...})` before calculating/submitting the initial inline OTP at `server/gateways/sub2api.js:286-287`, preserving the issued challenge on rejection. The two new explicit-code/stored-TOTP inline tests in `test/adapter-auth-continuation.test.js:149-219` pass, as do all six previous continuation tests.

However exact PR **48033486787** and push **48033473096** remain **failure**, **118 / 116 pass / 2 fail per OS**. Full failed Test logs were read, not reduced to the older Alice/Bob finding:

1. `test/gateways.test.js:97` / assertion `:153` now observes password login count **1 instead of expected 2** on the existing revoked-refresh -> automatic fresh-login path. A's Engine context (`A:engine.js:104-111`) has a destructive read but **no `clearPending` hook**. After a successful initial inline factor, the adapter's optional `ctx.clearPending?.()` therefore cannot remove the newly retained temp token. A later required fresh login can wrongly resume the old completed token rather than execute the expected password login. Minimum integration recommendation: compose the pending holder/expiry/non-consuming read/**successful-adoption clear hook** into the secured B context **at #5**, before asserting adapter-stage green; then preserve it when #7 arrives. Do not weaken the old login-count expectation, retain a code, delete the regression, or make the adapter reach directly into Engine.pending.
2. `test/gateways.test.js:403` / assertion `:429` still reports Alice's old grant for Bob; retain B's identity-change mark clearing when integrating A. This remains distinct from the new re-login dependency.

Browser/Docker/package are skipped behind verification failure; direct adapter continuations passing is not a complete integration certificate. The additional full log is retained at the Temp inspection root as `run-48033486787-failed.log`. p5 owns any standalone compatibility repair and its review/CI; p4 has only documented the exact dependency and minimum composition point.

These B2/A2 observations do not alter product in N, replace earlier failure evidence or certify an unconstructed five-way tree. Recheck the owners' actual final committed heads and all applicable CI immediately before each authorized integration stage.

## 7. Durable handoff procedure for this research-only change

- Commit this completed research record independently using an English imperative Conventional Commit <=72 characters; stage only this record. Push `feat/notifications`; inspect new exact-head GitHub Actions through gh until all applicable jobs succeed. Product/test tree must still equal accepted `10fef7f`.
- Report research file:line, source pin table, resulting commit and hosted run IDs to **wA6:p9**. Keep the active notification task `in_progress`, PR #6 open, owned worktree clean, no product changes/merge/rebase and no other-worker staging.
- Do not overwrite the original review or prior failure evidence with this newer planning record. Later source/CI changes must be appended as new dated evidence, with their own SHA, not retroactively substituted into B/P/A/N anchors.
