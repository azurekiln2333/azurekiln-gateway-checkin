# Adapter repair hosted evidence

## Latest handback — d0b0f0a, 2026-12-08

The standalone branch remains unmerged/unrebased. Documentation/spec/evidence
commit **`9898d01049d14c47363a9df579c0f481472a275c`** is pushed; its raw push run
[48037667140](https://github.com/azurekiln2333/azurekiln-gateway-checkin/actions/runs/48037667140)
reports **121/120/1 per OS**, unchanged R05 only. Its product tree matches
`bb7b216`.

Test strengthening **`d0b0f0a5492ff05489f26c74dcba690227be084a`** is also pushed;
[48038373005](https://github.com/azurekiln2333/azurekiln-gateway-checkin/actions/runs/48038373005)
reports **121/120/1 per OS**, unchanged R05 only. Both A08 tests now fix the
clock, advance exactly one 30-second TOTP step, assert the later OTP differs,
keep the original CookieJar/value and temp-token/deadline, and prove pending has
only token/expiry, not manual code. All eleven continuation/cleanup tests pass.
Both OS failed-job logs were read in full; the original R05 assertion remains.

PR #5 now reports **CONFLICTING / DIRTY** against the updated base, after the
independent docs commit. No new PR workflow was generated for these heads; do not
reuse the earlier green merge-ref as a latest-head result. p9 was notified and
controls the #3 → #4 → #5 baseline integration window; p5 has neither merged nor
rebased or changed another checkout. After conflict resolution require current
PR and push jobs to pass. Preserve unrelated `pr-body.md` unchanged (Git blob
hash `ba9f157e70de148a338604393946197e72f2425c`).

## Historical repair matrix

All executable validation below ran on GitHub-hosted Actions, Ubuntu 24.04 and
Windows 2025. No local test/build/analyzer/install/package or artifact download
was used. Counts are per OS and both OS agree in each listed PR run.

| Commit | Coherent change | PR run | Tests / pass / fail |
| --- | --- | --- | --- |
| `5ac3ed7799f4ad5c8ab79823c9d68d3076b322f6` | Resume baseline | [47982035713](https://github.com/azurekiln2333/azurekiln-gateway-checkin/actions/runs/47982035713) | 47 / 46 / 1 |
| `ee8d67b1af4541becf1ef28551d5f597c78d303f` | 44 independent direct-adapter contract tests, red first | [48018637896](https://github.com/azurekiln2333/azurekiln-gateway-checkin/actions/runs/48018637896) | 91 / 60 / 31 |
| `afde6b68ea9cbb424c99251034f92b1f0453971e` | Four New API POSTs capture/remember/clear | [48021397582](https://github.com/azurekiln2333/azurekiln-gateway-checkin/actions/runs/48021397582) | 91 / 87 / 4 |
| `57abec069fe87cef04848e32bec8ea95c5e310b3` | Full reason sanitization before cleanup/80-char limit | [48021635662](https://github.com/azurekiln2333/azurekiln-gateway-checkin/actions/runs/48021635662) | 91 / 90 / 1 |
| `364e60af90182770069188e1910211aa25a10184` | 17 Sub2API/body/sitekey/continuation tests, red first | [48022094931](https://github.com/azurekiln2333/azurekiln-gateway-checkin/actions/runs/48022094931) | 108 / 91 / 17 |
| `bc0df6214e0b457a7adbce39092511b1111476c4` | Sub2API one-shot JSON, attention and public sitekey | [48022406916](https://github.com/azurekiln2333/azurekiln-gateway-checkin/actions/runs/48022406916) | 108 / 107 / 1 |
| `4c7a2941eec8531b30369ef72fa682900fa83bbd` | First-login browser mock/E2E contract, two mock node tests | [48023808145](https://github.com/azurekiln2333/azurekiln-gateway-checkin/actions/runs/48023808145) | 110 / 109 / 1 |
| `02aa6477ed47e24100f358e249ffab3604bfbbc8` | A07 inline-factor continuation red tests, both families/code sources | [48026075865](https://github.com/azurekiln2333/azurekiln-gateway-checkin/actions/runs/48026075865) | 114 / 109 / 5 |
| `2a7217bdc6e91d857a90dc565783dd2246d92341` | Retain flow/legacy challenge before inline factor POST | [48026305432](https://github.com/azurekiln2333/azurekiln-gateway-checkin/actions/runs/48026305432) | 114 / 113 / 1 |
| `9de497f304ad921a5cb45ae8465f14dfa68a1028` | Pending OTP/re-entry and adapter-success cleanup red tests | [48027811801](https://github.com/azurekiln2333/azurekiln-gateway-checkin/actions/runs/48027811801) | 116 / 109 / 7 |
| `88754b131b944b2e3f6b994f48e3cd0637d078ac` | Recompute pending TOTP, manual-code attention and adapter cleanup | [48028336401](https://github.com/azurekiln2333/azurekiln-gateway-checkin/actions/runs/48028336401) | 116 / 115 / 1 |
| `324fc4d3d28209dc772f06b0448b13fad3bba11d` | A08 initial Sub2API inline explicit/TOTP rejection, red first | [48033124251](https://github.com/azurekiln2333/azurekiln-gateway-checkin/actions/runs/48033124251) | 118 / 115 / 3 |
| `3216f1124b026d5b230a71d477020c66b375a189` | Retain Sub2API temp token before initial inline factor | [48033486787](https://github.com/azurekiln2333/azurekiln-gateway-checkin/actions/runs/48033486787) | 118 / 116 / 2 |
| `7f913ada4794763898bdd81c3b96bfcb7914b993` | Three legacy destructive-context success-cleanup cases, red first | [48035489472](https://github.com/azurekiln2333/azurekiln-gateway-checkin/actions/runs/48035489472) | 121 / 116 / 5 |
| `bb7b21631b4ac6b7fda71a83649114b86b2d1332` | Success-only legacy cleanup compatibility | [48035889756](https://github.com/azurekiln2333/azurekiln-gateway-checkin/actions/runs/48035889756) | 156 / 156 / 0 (PR merge ref; details below) |

At `88754b1`, the 69 tests added since the resume baseline pass. Its one failure
predates this continuation: `test/gateways.test.js`'s Alice-to-Bob credential
replacement must not inherit Alice's login-as-check-in mark. The regression is
preserved, not skipped; p2/base owns identity replacement.

A08's `324fc4d` adds two meaningful initial-inline rejection cases. Both fail
before the first factor request has a retained token; `3216f11` closes them, but
exposes a pre-parity compatibility defect: successful inline authentication leaves
a spent challenge in the old destructive pending context because that context
has no `clearPending` hook. The original Sub2API automatic re-login test then
fails with `1 !== 2`; it was not weakened or re-counted. `7f913ad` proves the same
success-cleanup gap for all three adapter families. `bb7b216` fixes it after
`adopt` only, preferring the explicit hook and falling back to the legacy
consuming read. A07/failed-factor preservation through the parity context remains
unchanged. All 74 added tests and the original Sub2API re-login pass in its push
run; the only remaining push failure is R05.

## Exact PR / push split at bb7b216

- Push [48035876995](https://github.com/azurekiln2333/azurekiln-gateway-checkin/actions/runs/48035876995)
  executes branch head `bb7b21631b4ac6b7fda71a83649114b86b2d1332` and reports
  **121 / 120 / 1 on each OS**, R05 only. Frontend build/smoke, browser, Docker
  and packaging skip behind that node failure.
- PR [48035889756](https://github.com/azurekiln2333/azurekiln-gateway-checkin/actions/runs/48035889756)
  reports head `bb7b216`, but actual checkout logs show merge ref
  **`37aed08f5659a3b8ea46d81fd34db87f0bbcecda`**, merging that head into reviewed
  base **`11dc1a3d3ffd3150898353b61493a8e0a5f3d064`**. This includes p2's repair
  and additional base regressions: **156 / 156 / 0 per OS**. Original R05 is
  green without any change to its assertion in this branch.
- Every applicable PR job succeeds: cloud guard, Ubuntu+Windows test/build,
  Linux server smoke, Docker build/smoke, **20/20 Chromium browser tests** and
  runnable package. Tag-only publication is skipped. All six site-adapter E2E
  cases execute and pass, including the first saved rewarding login plus no
  second login on status.
- These green PR merge-ref results do not say the branch's push is green, grant
  permission for p5 to rebase/merge, or prove real-site verification. At this
  checkpoint p9 has merged #3 and is integrating #4; p5 has not altered its
  baseline. Latest-head CI must be checked again after docs/integration pushes.

Corresponding earlier push runs are `48018628053`, `48021387320`,
`48021628257`, `48022086483`, `48022398392`, `48023797781`, `48026065054`,
`48026292341`, `48027801880`, `48028324463`, `48033110665`, `48033473096` and
`48035478084`. Each completes failure from its listed red cases/dependency, not
success. Exact failure logs were read directly with `gh run view --log-failed`;
no artifacts were downloaded.

## Regression map

- `test/adapter-contracts.test.js`: four protected New API POSTs, optional hooks,
  success/rejection/401/network no replay, GET/refresh preservation, encryption
  failure before POST, inline/pending 2FA, same password/token session with fresh
  check-in answer, login-as-check-in pre-quota GET, full reason sanitization and
  duplicate/OK/claimed-today compatibility.
- `test/sub2api-turnstile.test.js`: Sub2API JSON answer single consumption,
  unchanged empty-answer body, fresh retry, fixed non-echoing attention metadata,
  pending 2FA without repeated login, public string sitekey projection in both
  probes, status/identify/refresh preservation.
- `test/adapter-auth-continuation.test.js`: both legacy/flow families and explicit
  code/saved TOTP. Password login consumes A, first inline factor genuinely
  rejects without B, pending exists before that POST, B resumes the same
  record/expiry/cookie with one password login, and the adapter clears pending
  only after successful adopt. A request with only B recomputes stored TOTP;
  missing manual code emits attention without a request or consuming B. Manual
  second-step rejection exposes needCode and needTurnstile together without
  retaining the code. Sub2API pending code/TOTP retries preserve rejection state
  and clear on success too. Initial Sub2API inline explicit/TOTP rejection cases
  additionally assert the original issued temp token/deadline, one login and no
  manual-code retention. At `d0b0f0a`, the retry crosses a fixed 30-second step,
  must submit a different current OTP, and retains the same context cookie jar.
  Three legacy destructive-context cases assert successful
  cleanup plus two intentional password flows rather than reusing a spent
  factor. p3 owns integrated context expiry/ephemeral coverage.
- `test/adapter-mock.test.js`: only first login grants reward; later login returns
  `checked_in:false` with unchanged quota; no-month status uses upstream-today,
  malformed month stays rejected.
- `e2e/site-adapters.spec.js`: saved first rewarding login shows already checked,
  disables repeat check-in, exactly one login and no check-in POST; status does
  not add another login. Executes and passes in PR run `48035889756` on the
  reviewed-base merge ref, not the still-R05-red push head.

## Real sites are not CI fixtures

No real login/check-in/challenge has been repeated during this continuation.
Historical five-site evidence remains dated and script-level in `docs/sites.md`.
The approved extension direction is described in `browser-helper-contract.md`;
synthetic adapter checks do not prove real hostname/IP/session acceptance or a
real user-completed verification window.
