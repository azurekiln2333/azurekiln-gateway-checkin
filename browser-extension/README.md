# Human-verification browser extension

This directory is lightweight MV3 source, not a browser runtime. Load it unpacked
in your existing Chrome/Chromium (Developer mode → Load unpacked → select this
directory). No install/build step, host allowlist, cookies or storage permission
is needed. The only permissions are `activeTab` and `scripting`.

## Firefox 128+ (MV3)

`manifest.json` stays the exact Chrome MV3 contract (`background.service_worker`
+ `minimum_chrome_version`). Firefox 128+ Event Pages use `manifest.firefox.json`
instead: `background: { scripts: ["background.js"], type: "module" }`, no
`service_worker`, no `minimum_chrome_version`, the same `activeTab`/`scripting`
permissions (never host permissions), and `browser_specific_settings.gecko` with
id `gateway-checkin-verification@azurekiln.local` and `strict_min_version`
`128.0`. `background.js`/`popup.js` use `globalThis.browser || globalThis.chrome`;
injected functions stay self-contained because Firefox serializes only
`func.toString()`.

Firefox has no native `documentId` for `scripting.executeScript` or
`runtime.Port.sender`. The worker therefore falls back to a per-document
isolated-world identity: `readPanelRequest`/`readDocument` generate one
`globalThis.__gcDocId` (reset on reload/navigation) and return it as `docId`;
the worker tags it `ff:<docId>` for the broker (protocol validation unchanged),
targets `{ tabId, frameIds: [0] }`, passes `expectedDocId` only to
`connectPanel` and binds the port name
`gc-verification-panel:<requestNonce>:<docId>`. It re-reads the document
through `readDocument` immediately before `runOwnedWidget` (MAIN world) and
before `cancelOwnedWidget`; a same-origin reload yields a new `docId` and fails
closed. Chrome's native `documentId` path is unchanged.

Build the loadable Firefox directory (no network, Node built-ins only):

```sh
node scripts/build-firefox-extension.mjs dist-firefox
# then: about:debugging#/runtime/this-firefox -> Load Temporary Add-on -> dist-firefox/manifest.json
```

`buildFirefoxExtension(outDir)` is also exported from
`scripts/build-firefox-extension.mjs`. It copies `browser-extension/` and writes
`manifest.firefox.json` as `manifest.json` (the Firefox manifest is not copied
itself). Unsigned temporary add-ons load for local testing; a permanent Firefox
install needs Mozilla add-on signing (AMO) or Developer Edition / Nightly with
`xpinstall.signatures.required=false` — self-signed `.xpi` packages are not
accepted by release Firefox. No production certificate, private key or signing
password belongs in this repository or public CI.

## One operation, two explicit approvals

1. Start the desired panel operation. When it requests human verification, leave
   its dialog open. Click this extension's toolbar icon **in the panel tab**.
2. Check the exact panel origin, upstream origin, account binding, action and
   one-time request nonce. Approve that one operation.
3. The extension opens the exact upstream `/login` in a separate normal window
   (normal browser chrome keeps the toolbar available). Click the extension icon
   **in that upstream window** and approve the exact document again.
4. Complete only the independently rendered “网关签到” widget. Do not submit the
   original upstream form or its check-in control. A new answer returns through
   Chrome/Firefox `executeScript` IPC → volatile worker → the original panel's exact
   top-level document; the panel resumes once.

The helper does not read form fields, hidden answers, cookies or storage, invoke
original callbacks, or start an upstream check-in/PoW worker. It renders into its
own container using the original page's official API and inspected key/options,
with its own callback and `response-field:false`. The token is never sent in a
page message on the upstream, a URL, storage, logs or extension popup UI.

Cancel, page/operation change, reload, closure, worker restart and a 120-second
absolute deadline fail closed. Restart from the panel and approve again; an old
answer is never replayed. A missing official API fails within 10 seconds.

## Current acceptance boundaries

Login widget origins are `https://xingchiapi.com/login` and
`https://runanytime.hxi.me/login`; the current public sitekey comes from the
panel's real upstream probe, never a dated hard-coded value. Xingchi check-in
has no demonstrated widget flow and stays fail-closed. Runanytime's same
`/login` hosts an owned widget for `kind:checkin` only when the original action is
`checkin` or `checkin-once`; other check-in origins/actions remain rejected. Its
panel-server adapter obtains a fresh PoW challenge on the retained upstream
session and uses the bounded real proof worker. Each protected POST consumes its
own fresh answer, never the preceding login answer. An explicit cancelled-step
retry obtains a new challenge; an uncertain POST is confirmed by status, not
replayed or retried through forced login.

Hosted unit/mock and installed-extension browser suites cover ownership,
document/nonce binding, one-shot delivery and continuation using synthetic test
upstreams/widgets; their results must be checked at the exact committed head.
The five Runanytime panel cases use built Vue, actual panel HTTP/Engine/adapter,
the real bounded proof worker and an independent WebCrypto oracle. They retain
the login session across login A/check-in B, reject spent/cancelled bindings,
exercise the real detail continuation, and assert zero Store saves and unchanged
live/disk state for unsaved operations. They simulate only the helper's final
result, not installation or human completion. They are not real Cloudflare
challenges or proof of live cross-egress/session acceptance. Actual live acceptance
requires a user-completed challenge; no automatic challenge solving, fabricated
token, IP spoofing or TLS bypass.

The source release archive contains this directory. Docker/Node runtime has no
browser engine or Playwright runtime dependency. Chrome for extension tests is
installed only on GitHub-hosted runners and is not packaged. Firefox coverage is
unit/mock only (`test/browser-extension-firefox.test.js`); installed Firefox
acceptance is separate and not claimed here.
