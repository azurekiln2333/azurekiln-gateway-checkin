# Browser end-to-end tests

All execution belongs on GitHub-hosted Actions. Do not run npm, builds, the app,
Playwright, or these mocks locally. CI installs Chromium, builds `web/dist`, and
runs `npx playwright test --config test/playwright.config.js`. Playwright 1.57.0 is pinned exactly; npm published it
on 2025-11-25 (more than two weeks before adoption on 2026-12-08).

## Reuse from another feature branch

Fetch `origin`, then rebase your feature branch onto `origin/feat/e2e-playwright`
(or onto the infrastructure commit announced by p4). After the Node/Vue base
lands, rebase onto `origin/main` as directed by the coordinator. Keep other
workers' tests when resolving conflicts; add a distinct `test/e2e/*.spec.js` file.
Do not merge PRs from a worker session.

Import `test` and `expect` from `./fixtures.js`. The auto fixture removes sites
(and their accounts) through the real UI, restores the timezone, and resets the
fake upstream. A single worker prevents concurrent mutations of the app store.
Use UI buttons and fields for every app mutation, including test setup. Do not
use `page.route`, backend API setup, injected Vue state, or storage seeding.

`test/playwright.config.js` starts `node test/e2e/mock-upstream.js` and
`node server/index.js`, with a newly created temporary `DATA_DIR` each run.
The app serves the production build, not Vite. Fixed loopback origins are:

- Application: `http://127.0.0.1:8876`
- **Sub2API → Sub2API 测试站 → alice/bob**: port 8877
- **New API → New API 测试站 → alice/bob**: port 8878

Only these two gateways exist. Site names are not gateway types. All identities
and credentials in `test-data.js` are synthetic (`example.test` addresses and a
public RFC TOTP seed); no live upstream is contacted. The mock checks login,
2FA, Bearer/cookie authentication, New-Api-User, session ID, refresh Origin,
refresh rotation, status, reward, and duplicate responses using the documented
adapter protocols. New API defaults to the standard cookie-session protocol;
`mode: "session"` enables access-token/rotating-refresh-cookie sessions.

## Mock-only controls

`control(request, gateway, patch)` calls `POST /__control` on the mock, never the
application. Optional `username` scopes the patch; omission targets all users.
Supported fields: `invalidateAccess`, `revokeRefresh`, `require2fa`, `checkedIn`,
`duplicateNext`, `balance`, `enabled`, `checkinDelayMs`, and `mode` (`cookie` or
`session`). `duplicateNext` keeps the precheck eligible, then answers a genuine
duplicate on the check-in POST. `POST /__control/reset` resets the mock.
`mockState(request, gateway)` returns safe counters and check-in/balance facts,
not tokens or passwords. Counters supplement, never replace, visible assertions.

No production reset route, TLS bypass, plaintext secret storage, or application
contract change is introduced. Failure reports/screenshots/traces remain on
GitHub in `playwright-report/` and `test-results/`; never download them locally.
