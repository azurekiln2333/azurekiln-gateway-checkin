# Notification settings contract

## 1. Scope / trigger

`web/src/components/NotificationsSettings.vue` is an independent child of SettingsDialog. Only the settings dialog gains notification controls; preserve its existing timezone field, credential information, version, save/cancel and logout behavior.

## 2. Signatures

- Child prop: `saving: boolean`.
- Child exposes `await save()` to the existing SettingsDialog save action.
- Fetch `GET /api/notifications` through `web/src/api.js`; save through `put`; test saved channels through `post("/api/notifications/test", { channel })`.

## 3. Contracts

- Server response contains only presence flags for secret fields. Never assign a server secret/ciphertext to an input or global state. Only fields declaring a `has` presence flag may show the saved-secret placeholder; Bark's public server URL is not a secret field.
- Child owns draft URL/header/token/chat/device inputs; blank preserves stored data. Clear draft fields after successful save and on component destruction. Removal sends `null` only after the explicit per-field remove choice.
- Read configuration on open. Capture the timezone at dialog open as the user's dirty baseline. Unchanged notification data does not cause a PUT during timezone-only saves. Send a timezone PUT only when the user selected a value different from that baseline **and** it still differs from the latest global state; background polling must not let a stale untouched selection overwrite another client's newer timezone. Notification-only saves must not PUT an unchanged timezone: that endpoint reschedules every account and clears pending retries. A failed initial read must not send defaults or delete existing channels; show a retry action.
- Successful save uses the original timezone/schedule message only when a timezone PUT actually occurred; notification-only and already-aligned selections use `设置已保存`.
- Each channel has a native details/summary, enable toggle and independent test button/status. Tests use saved configuration even with the enable toggle off; do not implicitly persist unfinished drafts to run a test.
- Events expose failure/attention/dailySummary and HH:MM; summary uses the existing settings timezone. Styles stay scoped to the new child and reuse form classes.

## 4. Validation / errors

| Condition | UI behavior |
| --- | --- |
| Invalid Header JSON | Keep dialog open; error through existing SettingsDialog toast; no notification PUT |
| Backend validation failure | Keep dialog/drafts; display the API's safe message |
| Notification read failure | Show error and retry; do not replace saved configuration with defaults |
| Test delivery failure | Per-channel live status begins with notification failure, no URL/token echo |
| Successful save | Existing dialog closes after timezone refresh; next open shows blank secret inputs and presence placeholder |

## 5. Good / base / bad cases

- Good: enable Webhook, enter URL/headers, save, reopen with empty secret fields, and test a synthetic receipt.
- Base: open settings and change only timezone -> no notification mutation.
- Bad: populate `drafts.telegram.botToken` from GET data or use a global credential store.

## 6. Required tests

`e2e/notifications.spec.js` covers settings save/reopen, event persistence, real synthetic Webhook JSON/headers, failed test status, Telegram/Bark fields, and write-only placeholders. Use exact label matching for secret inputs: a field's explicitly named remove button also contains its label, so substring getByLabel is ambiguous after save. Existing management timezone, mobile and account flows must stay green. Build and browser execution are GitHub-hosted Actions only.

## 7. Wrong vs correct

Wrong: put all notification forms/secrets into SettingsDialog and reuse `/api/state.settings` for credentials. Correct: independent child owns local drafts and dedicated notification endpoints; parent calls the exposed save method without changing existing settings behavior.
