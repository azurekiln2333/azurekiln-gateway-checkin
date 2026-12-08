# Implementation plan

1. Reconcile the branch with the base migration only after the coordinator reports that it is merged into `main`; otherwise keep this branch at the current clean baseline. Confirm `origin/feat/e2e-playwright` infrastructure commit before frontend work.
2. Write and run only an anonymous Node research script in the designated temporary research directory. Capture public HTML, bundles and JSON metadata; redact or omit credential-like values. Summarize evidence in `docs/sites.md`.
3. Create the live read-only probe script in the designated live temporary directory. Validate public detection and login/status paths without submitting check-in. Keep all output sanitized.
4. Add failing node:test cases for each new adapter protocol and the login-as-check-in lifecycle. Push the test-only commit and inspect the hosted CI failure.
5. Implement adapter, engine, store/API, documentation and UI changes. Add site-specific metadata, login-as-check-in toggle and detection rendering. Push coherent commits after each completed unit and inspect CI after every push.
6. Rebase/cherry-pick the Playwright infrastructure as allowed by the coordinator, add E2E coverage for the site dialog switch and detection result, and push the test/implementation commits.
7. Run the live script serially against the five configured sites, at most one check-in POST per account per day and only after a fresh status says it is eligible. Save sanitized output in the live temporary directory and summarize it in the final report.
8. Perform text/hash history checks for credential leakage, read CI failure logs fully when fixing failures, and update docs/spec records if the implementation reveals durable conventions.
9. Create the PR without merging; record PR URL, each commit SHA, CI run IDs and remaining work. Keep notification worktrees untouched.

## Authorized continuation checkpoint (2026-12-08)

- [x] Resume the existing task at sites `5ac3ed7` without another approval;
  preserve canonical/p2 and parity/p3 ownership. Load complete upstream/downstream
  call chains and cross-branch operation contracts. Keep long-context continuation
  state in `research/continuation.md` across compaction/new sessions.
- [x] Push independent direct-adapter red tests (`ee8d67b`), verify hosted failures,
  then independently push four-POST consumption (`afde6b6`) and full-reason
  sanitization (`57abec0`); inspect each hosted result.
- [x] Read public captures and anonymous headers for popup feasibility; report
  precise lack of hostname/return-handshake evidence, no live check-in replay.
- [x] Push Sub2API JSON one-shot/attention/public-sitekey red tests (`364e60a`),
  then wiring (`bc0df62`); both OS show 108 tests / 107 pass / 1 p2-owned failure.
- [x] Correct the adapter-owned browser mock so later login is not a fresh grant,
  and assert the first saved login is already checked in without a second login.
  Add direct mock month/grant checks (`4c7a294`); inspect hosted result.
- [x] Supply exact original popup origins/render parameters and callback/PoW/IP
  evidence for p3's user-approved lightweight extension; no bundled browser
  engine, original callback/submit or unrelated account data. See
  `research/browser-helper-contract.md`.
- [x] Fix independent review A07: save flow/legacy pending before inline factor
  POST; add four genuine missing-B rejection/retry tests (`02aa647` red,
  `2a7217b` fix). Hosted both OS: 114 / 113 / 1 (only p2 mark dependency).
- [x] Complete p3 pending lifetime contract: both adapters clear after successful
  adopt, not on failure; pending TOTP retry recomputes the code with B and no new
  password login. Manual code remains request-only and missing-code requests do
  not consume B. `9de497f` extends red tests; `88754b1` implements the contract.
- [x] Address A08 with initial Sub2API explicit/TOTP rejection red tests
  (`324fc4d`, PR `48033124251`: 118/115/3 per OS), then register the temp token
  before inline factor (`3216f11`, PR `48033486787`: 118/116/2). A08 passes;
  the minimal fix exposes a legacy-success cleanup gap, not an A08 test weakness.
- [x] Add three destructive-context cleanup red tests (`7f913ad`, PR
  `48035489472`: 121/116/5 per OS), then success-only clear-hook/destructive-read
  compatibility (`bb7b216`). Preserve the original Sub2API automatic re-login
  assertion and every A07/one-shot assertion; no Engine or identity repair here.
  Its push run `48035876995` is 121/120/1 per OS (R05 only); PR merge-ref run
  `48035889756` includes base `11dc1a3`, passes 156/156 per OS, 20/20 Chromium,
  Docker/build/smoke/package. The branch itself has not been rebased/merged.
- [x] Prepare and push docs/spec/evidence (`9898d01`), update the remote PR
  summary, and send actually submitted milestones to p9/p3. Preserve preexisting
  `pr-body.md`; correct historical-script versus real-browser acceptance claims.
- [x] Strengthen A08 at `d0b0f0a`: fixed clock crosses one TOTP step, requires
  a different current OTP, same cookie jar/temp/deadline and no stored code.
  Push `48038373005` passes every continuation case, 121/120/1 per OS (R05 only).
- [ ] Coordinator resolves current PR #5 `CONFLICTING / DIRTY` against updated
  base, then updates baseline in the explicit integration window and requires
  current PR/push CI. No latest-head PR run exists after the docs conflict;
  historical green merge-ref cannot substitute. Preserve the R05 assertion.
- [ ] Wait for p9's #3/#4 merge notice, update baseline only then, and require all
  PR jobs success including Playwright before reporting merge readiness. Preserve
  `test/gateways.test.js` Alice/Bob mark regression; do not implement p2's R05.
- [ ] Integrated real browser verification remains a separate acceptance gate;
  a public key, paste token or synthetic widget is insufficient.

Local validation is limited to source editing, Git, text/metadata/hash inspection
and Herdr coordination. The historical direct live scripts were individually
authorized evidence collection, not permission to run local tests/builds or repeat
check-ins. All tests, builds, analyzers, dependency installs and packaging run only
on GitHub-hosted Actions; inspect via gh and never download artifacts locally.
