# PR #3 基础修复红→绿验证记录

## 当前结论

**基础 13 项回归、Store 候选提交和 PUT 响应锁状态修复已在 `4bb58cd5fffb5a610a3b9938c931c5fe7c660817` 全部通过：Ubuntu 24.04 / Windows 2025 各 48 tests / 48 pass / 0 fail。** PR run [48034396361](https://github.com/azurekiln2333/azurekiln-gateway-checkin/actions/runs/48034396361) 与 push run [48034383163](https://github.com/azurekiln2333/azurekiln-gateway-checkin/actions/runs/48034383163) 均 completed/success；syntax、test、Vue build、Linux server smoke、Docker smoke 与 runnable package 全部成功，非 tag release 按条件 skipped。此结论仅认证该固定 base head，不认证尚未构造的 parity/notifications 合并版本。

- `7a227e8a2ea9583a4ea834e2de159c860b0cc69b`：PR run [48032248716](https://github.com/azurekiln2333/azurekiln-gateway-checkin/actions/runs/48032248716)，push run [48032237345](https://github.com/azurekiln2333/azurekiln-gateway-checkin/actions/runs/48032237345)。Ubuntu 24.04 与 Windows 2025 均 **46 tests / 46 pass / 0 fail**；两 run 的 syntax、test、Vue build、Linux smoke、Docker 和 runnable package 均成功，非 tag release 按预期 skipped。
- `f68c4f7bdf6d7c98b52818693fce561b49877e16`：PR run [48032911205](https://github.com/azurekiln2333/azurekiln-gateway-checkin/actions/runs/48032911205)，push run [48032900325](https://github.com/azurekiln2333/azurekiln-gateway-checkin/actions/runs/48032900325)。Ubuntu 与 Windows 均 **48 tests / 47 pass / 1 fail**，唯一失败为 `completed account edits report idle after saving and verification`：实际 `busy:true`、预期 `false`。这是当前 base route projection 阻塞，不是 R02、R05、R12、R13 或候选 API 回归。
- `4bb58cd5fffb5a610a3b9938c931c5fe7c660817`（`fix(accounts): project edit responses after releasing the lock`）：上述 PR/push 双 run 在两个 OS 上均为 **48/48、0 fail**。保留 detached validation、保存和 `verifyUnlocked` 在 account lock 内，仅在 `await exclusive` 返回后物化 public view；完成编辑返回 idle，真实后续操作仍能报告 busy。由 `f68c4f7` 的 **47/48 红 → 4bb58cd 的 48/48 绿**构成该问题的 hosted 回归证据。
- `dc2cf32` 的 43/43、`7a227e8` 的 46/46 与 `f68c4f7` 的 47/48 均为历史检查点；本次最终状态以固定 `4bb58cd` 的上述双 run 为准。

## 当前整合审查：Store / parity / notifications

### Base `commitAccounts` 与 parity

- parity PR #7 当前 head `73554b3c983b956eabd8a900f81cb5e6f96c4574`，PR/push runs [48029672636](https://github.com/azurekiln2333/azurekiln-gateway-checkin/actions/runs/48029672636) / [48029660981](https://github.com/azurekiln2333/azurekiln-gateway-checkin/actions/runs/48029660981) 均失败；这是 parity 分支自身当前证据，不代表 canonical `7a227e8` 的 46/46。
- parity `server/index.js:152-158` 的结构锁与稳定 account lock 顺序符合 P10；`server/index.js:697` 的 import、`:776`, `:797`, `:805`, `:928`, `:943`, `:953` 均消费 `store.commitAccounts({sites,accounts})`，没有 save/swap fallback。候选发布后才删除 pending，skip/无关账号保留 retry/nextRunAt，替换保留 schedule，测试 `test/parity-atomic.test.js` 断言同 ID live 引用。
- **精确整合要求 1：** parity worktree 的 `server/store.js:36-45` 仍是旧 `save()` 实现，且吞掉写入拒绝；集成时必须保留 canonical Store 的执行时快照、失败传播、秘密脱敏和 `commitAccounts`，不能用 parity Store 覆盖 canonical Store。parity routes 的 `commitAccounts` 调用只能接入 base `1419a19`/后续修复后的 Store。
- **精确整合要求 2：** parity `server/index.js:933-948` 的 PUT 也在 `engine.exclusive` 回调内执行 `engine.view(store.account(id))`，会复现当前 base `f68c4f7` 的 `busy:true`。base 的锁外 view 修复必须同时适用于 parity PUT；不能只修 canonical 原 route 后整文件合并 parity route。

### Base `commitAccounts` 与 notifications `save` 候选

- notifications PR #6 当前 head `10fef7fb04222d7959d523ebd2f6e787f2e4eaab`，PR/push runs [48031199510](https://github.com/azurekiln2333/azurekiln-gateway-checkin/actions/runs/48031199510) / [48031187381](https://github.com/azurekiln2333/azurekiln-gateway-checkin/actions/runs/48031187381) 全部成功，包含双 OS、Docker、browser、package。
- notifications `server/store.js:35-74` 的 `save({ notificationConfig, notificationReceipt, notificationDaily })` 与 base `commitAccounts` 共用 FIFO 语义：候选调用时 clone，队列执行时读取最新无关 live state，原子 rename 成功后只发布 owned notification fields，并保持 `state.notifications` 对象身份。N04/N05 已在该分支以 hosted 回归验证。
- **精确整合要求 3：** canonical Store 当前只接受普通 `save()` 和 `commitAccounts({sites,accounts})`；整合 notifications 时必须把 `notificationDaily` 选项并入 canonical `save`，保留 base 的秘密快照、执行时 snapshot、`STORE_WRITE_FAILED` 传播和队列恢复。不能用 `commitAccounts` 发布 daily，也不能让通知候选替换整个 `state.notifications` 对象。
- **精确整合要求 4：** notifications Engine 在 `server/engine.js:315-317` 将 `notificationDaily` 传给同一次账号 save；集成时必须保留“daily capture → 原账号 save → 成功后 enqueue”的顺序。失败不得发布 daily 或 enqueue，但不回滚账号 `lastRun/history/activity` 或已轮换凭证。

## 13 项状态矩阵

| ID | 问题 | 产品回归状态 | 绿证据 |
| --- | --- | --- | --- |
| R01 | 静态资源路径越界 | **通过** | `42b30c7` / run [47980820559](https://github.com/azurekiln2333/azurekiln-gateway-checkin/actions/runs/47980820559)，双平台回归通过。 |
| R02 | 实际秘密泄露至错误、状态、历史、日志等边界 | **通过** | `dc2cf32` / runs [48026153319](https://github.com/azurekiln2333/azurekiln-gateway-checkin/actions/runs/48026153319) 和 [48026141108](https://github.com/azurekiln2333/azurekiln-gateway-checkin/actions/runs/48026141108)，双平台 43/43；覆盖短/非 ASCII 密码、一次性码、pending token、cookie、轮换前后凭证、sessionId 加密。 |
| R03 | Store 保存失败被吞掉 | **通过** | `0c7f1db` / run [47981412325](https://github.com/azurekiln2333/azurekiln-gateway-checkin/actions/runs/47981412325)，双平台回归通过。 |
| R04 | 并发账号编辑被旧操作快照覆盖 | **通过** | `0123abc` / run [47982272781](https://github.com/azurekiln2333/azurekiln-gateway-checkin/actions/runs/47982272781)，双平台回归通过。 |
| R05 | 更换 Access Token 后仍沿用旧 Refresh Token 身份 | **通过** | `43ce5d0`，并在 `dc2cf32` PR/push run 中保持通过；覆盖旧 refresh/session/mark/pending 清理及仅删除 refresh 保留 access。 |
| R06 | 轮换凭证未在后续上游请求前 checkpoint | **通过** | `560d336` / run [47981753352](https://github.com/azurekiln2333/azurekiln-gateway-checkin/actions/runs/47981753352)；`bbc6f07` 后置失败传播回归在 run [47987252402](https://github.com/azurekiln2333/azurekiln-gateway-checkin/actions/runs/47987252402) 日志通过。 |
| R07 | 拒绝的账号更新污染 live / durable 状态 | **通过** | `59c7b1e` / run [47981936739](https://github.com/azurekiln2333/azurekiln-gateway-checkin/actions/runs/47981936739)，双平台回归通过。 |
| R12 | 仅更新 TOTP 未触发默认验证 | **通过** | `9631ac5`，在 `dc2cf32` PR/push run 中双平台通过；覆盖 TOTP-only 默认验证、`verify:false` 和规范化后不变值。 |
| R13 | 仅修改 metadata 意外重置重试时间与计数 | **通过** | `8a5f8c8`，在 `dc2cf32` PR/push run 中双平台通过；metadata-only 保留 `retry/nextRunAt`，实际 schedule/enabled 变更才重排。 |
| R14 | 每日任务成功后 jitter 可能同日再次执行 | **通过** | `0fac32e` / run [47984868089](https://github.com/azurekiln2333/azurekiln-gateway-checkin/actions/runs/47984868089)，双平台回归通过。 |
| R15 | DST 缺失墙钟时间可能提前执行 | **通过** | `afc7fc1` / run [47985186480](https://github.com/azurekiln2333/azurekiln-gateway-checkin/actions/runs/47985186480)，双平台回归通过。 |
| R23 | 继承属性绕过网关 key 校验 | **通过** | `ddfcb2b` / run [47981041081](https://github.com/azurekiln2333/azurekiln-gateway-checkin/actions/runs/47981041081)，双平台回归通过。 |
| R24 | 过期两步验证挑战仍显示 `needCode` | **通过** | `bb67763` 已包含于 `5876b96`；run [47986754180](https://github.com/azurekiln2333/azurekiln-gateway-checkin/actions/runs/47986754180) 双平台通过。 |

## 当前 head 的 Store 候选提交

`1419a19` 新增 `Store.commitAccounts({ sites, accounts })`：

- 候选在入队时 clone，调用方后续修改不污染提交内容；
- FIFO 队列执行时读取最新 live state；普通 `save()` 也在队列执行时取快照；
- 原子 write+rename 成功后才发布 sites/accounts；失败不发布 live 或 disk；
- 同 ID live 对象保留原引用，并删除候选中不存在的旧字段；
- 不改无关 settings/activity/notifications 对象；通知分支的 `notificationDaily` 仍按同一队列独立合并。

`1419a19` 原 PR/push runs 48028721030 / 48028710848 曾因两处测试语法错误各 39 pass / 2 fail：缺失 legacy session 测试声明、重复 `const live`。`7a227e8` 修复测试声明后，候选和响应头回归在双平台 46/46 中实际通过；最终 `4bb58cd` 双平台 48/48 保持通过。该语法红仅为历史断点，不再是当前阻塞。

## 早期基线

原始红测 `1145456` 的 PR run [47980290971](https://github.com/azurekiln2333/azurekiln-gateway-checkin/actions/runs/47980290971) 双平台各 29 tests / 13 pass / 16 fail。之后基础修复逐项收敛：`dc2cf32` 43/43 → `1419a19` 两处测试语法红 → `7a227e8` 46/46 → `f68c4f7` busy 红测 47/48 → `4bb58cd` 48/48。新增测试数量与失败数量分别记录，不把历史绿灯当作后续 head 的执行证据。

## 最终结论与交接

- 固定产品 head `4bb58cd` 的双 OS 48/48 和两套适用 CI jobs 均已实查成功；原基础回归、候选提交、响应头裸 token 脱敏及 PUT busy 回归无剩余失败。
- `verification.md` 写权交回主协调 wA6:p9，由主协调提交 records、等待该新 records head 的适用 CI 并执行 PR #3 合并；p2 不 stage/commit/merge，不再修改该文档。
- parity 和 notifications 的上节整合要求仍需在合并版本保留，并以该版本自己的 hosted CI 重新验证；PR #3 的 base 绿灯不替代后续分支整合验证。
