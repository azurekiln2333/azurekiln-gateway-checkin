# PR #3 只读审查报告

**结论：修完再合并。**

- 审查者：p2。
- PR：https://github.com/azurekiln2333/azurekiln-gateway-checkin/pull/3
- 审查 head：`dd7a5bde3aedfa744224cd866db981cadf83cad9`（`feat/node-vue-rewrite → main`）。
- 对照：`37761be` 旧页面及 Python 实现；`D:/My2KProjects/new-api`，SHA `60c54385278eb1f0fde79b7bca8b7c5edd13fcc4`。
- 已逐文件完整阅读指定当前源码、文档和配置、完整 PR diff、指定旧实现及 New API 协议源码。以下为静态调用链与具体状态推演；本机没有运行构建、测试或依赖安装，没有修改仓库、提交、推送或评论 PR。
- CI：head 对应的 [PR run 47916313694](https://github.com/azurekiln2333/azurekiln-gateway-checkin/actions/runs/47916313694) 与 [push run 47915888749](https://github.com/azurekiln2333/azurekiln-gateway-checkin/actions/runs/47915888749) 均成功；Ubuntu、Windows、Docker 构建/冒烟和打包通过，标签发布按条件跳过。

## 确认的问题

server/index.js:441 — 问题：静态文件边界只检查字符串前缀，允许穿越到与 `WEB_DIR` 同前缀的兄弟目录，而且静态请求不需要管理登录；触发条件：例如 `WEB_DIR=/srv/web`、`DATA_DIR=/srv/web-data` 且前端已构建，请求 `/..%2Fweb-data%2Fsecret.key` 或 `/..%2Fweb-data%2Fstate.json`，解码后路径为 `/srv/web-data/...`，仍通过 `startsWith('/srv/web')`；错误结果：未登录者可读取加密密钥和账号数据库，继而解密全部凭证；严重程度：高。

server/http.js:155 — 问题：错误消息只遮盖连续至少 48 位的类 Token 字符串，不移除实际提交的密码、TOTP、短令牌或 Cookie；触发条件：上游登录失败返回例如 `{code:400,message:"密码 汉字口令! 被拒绝"}`，其中 `汉字口令!` 就是提交的密码；错误结果：该密码经适配器错误直接进入 `history`、`activity`、`state.json` 和公共账号响应，绕过只写秘密与字段加密；严重程度：高。

server/store.js:41 — 问题：写入或原子替换失败被捕获后，`save()` 仍作为成功完成；触发条件：账号新增、删除或刷新令牌后遇到 `ENOSPC`、`EACCES` 等写盘错误；错误结果：API 仍返回保存成功，内存与磁盘分叉，重启丢失修改；已经轮换的 Refresh Token 也会退回磁盘中的失效旧值；严重程度：高。

server/index.js:377 — 问题：账号更新在 `Engine.exclusive()` 锁外修改同一账号，随后旧操作的 `persist()` 无条件写回其凭证快照；触发条件：账号续期或查询正在等待上游响应时，另一个页面执行 `PUT /api/accounts/:id` 提交新的 `accessToken`、`refreshToken`，并设 `verify:false`；错误结果：先返回成功的新凭证会被旧请求完成时覆盖，账号回退旧身份或旧刷新链，之后续期失效；严重程度：高。

server/index.js:238 — 问题：替换 Access Token 时没有解绑原 Refresh Token，也没有验证两者属于同一上游账号；触发条件：Sub2API 账号原来保存账号 A 的 Access/Refresh Token，编辑时仅换成账号 B 的 Access Token，默认验证成功识别 B，随后 B 的 Access Token 过期或被撤销；错误结果：`ensure()` 用保留的 A Refresh Token 续期，身份重新变成 A，并对 A 查询或签到，B 漏签；严重程度：高。

server/engine.js:152 — 问题：成功轮换的凭证仅保存在操作上下文，直到后续上游请求全部结束才在外层 `finally` 写盘，不是轮换后立即持久化；触发条件：Sub2API 已将 `r0` 轮换成 `r1`，后续 `/auth/me` 或签到状态请求仍在等待，此时进程重启或收到 SIGTERM 后被 3 秒退出定时器结束；错误结果：磁盘只剩已失效的 `r0`，令牌方式账号失去续期能力，后续定时签到失败；严重程度：高。

server/index.js:243 — 问题：更新直接修改已有账号和秘密，再执行令牌账号的必填校验，没有失败回滚；触发条件：对已有 New API 令牌账号执行 `PUT /api/accounts/:id`，请求体为 `{"accessToken":null,"verify":false}`；错误结果：接口返回 `400`“请填写系统访问令牌”，但原 Token、身份和状态已在内存中被清除，后续后台保存还会持久化这次被拒绝的修改；严重程度：高。

web/src/App.vue:172 — 问题：新版启动只加载服务端状态，没有读取或迁移旧浏览器账号；触发条件：使用原浏览器和地址升级，`localStorage` 中已有 `gateway-checkin.accounts.v2` 或 `chatflows-checkin.accounts.v1`，服务端 `DATA_DIR` 尚为空；错误结果：旧账号、备注和续期凭证不再出现在面板，也没有迁移入口，原有保存账号无法继续使用；严重程度：高。

server/gateways/newapi.js:117 — 问题：密码加密能力请求失败会被当成“不支持加密”，降级提交明文密码；触发条件：`/api/user/login/encryption-key` 返回非 JSON 的 HTTP 500，或返回 HTTP 200、`success:false`（参考实现公钥不可用时正会返回这种失败），但站点启用了密码加密；错误结果：随后仍发送含 `password` 的登录请求，违反站点要求的加密信封协议；旧实现对此类失败会停止登录；严重程度：中。

server/gateways/newapi.js:366 — 问题：移除了 New API 登录和签到的一次性 Turnstile 结果输入及转发；触发条件：New API 站点开启 Turnstile，用户已在原站取得有效验证结果，即使用有效系统访问令牌查询状态成功，签到请求仍不携带 `?turnstile=...`；错误结果：上游返回 `Turnstile token is empty`，面板只能报需要处理，无法完成旧页面已支持的人工验证签到，改用令牌也不能绕过签到中间件；严重程度：中。

server/index.js:408 — 问题：把 New API 两步验证限定为 6–8 位纯数字，前端也使用相同正则并限制长度；触发条件：账号只有合法恢复码，例如 `ABCD-EF12`；参考实现的 `VerifyTwoFactorCode()` 接受这种恢复码，旧页面也允许提交；错误结果：新版在到达上游前即拒绝，丢失用恢复码登录的功能；严重程度：中。

server/index.js:376 — 问题：凭证变更比较没有包含 TOTP 密钥，单独更新密钥不会触发默认验证；触发条件：账号因未保存或错误的 2FA 密钥而处于需要处理状态，编辑时只填入正确 `totp`，其他凭证留空保持；错误结果：返回 `verify:null`，页面提示已保存并关闭，但账号仍未登录、原 attention 不清除，后台续期还会因原 attention 冷却而跳过；严重程度：中。

server/index.js:378 — 问题：任何账号更新都会重新计算日程并将重试计数清零，即使没有修改定时字段；触发条件：08:00 定时签到失败，已经安排 08:05 重试，用户在 08:01 仅修改备注，例如 `{"label":"主号","verify":false}`；错误结果：08:05 重试被取消，下一次变成明天 08:00，今天不再自动签到；严重程度：中。

server/scheduler.js:66 — 问题：一次任务完成后重新抽取当天的随机延后，没有推进到下一个计划日期；触发条件：计划为 08:00、`jitter:60`，当天抽到 0 并在 08:00:01 完成，`reschedule()` 再抽到 30；错误结果：`nextRunAt` 被设置为同一天 08:30，而非明天，同一个每日任务再次执行并覆盖首轮结果、重复访问上游；严重程度：中。

server/scheduler.js:44 — 问题：DST 跳时缺失时段的二次偏移计算会回到跳时前；触发条件：时区 `America/New_York`，当前为 `2027-03-14T05:00:00Z`，计划时间 `02:30`、无随机延后；错误结果：计算得到 `2027-03-14T06:30:00Z`，即当地 `01:30`，比配置的墙钟时间提前一小时执行，而不是在跳时后处理缺失时段；严重程度：中。

web/src/state.js:108 — 问题：New API 没有 `nextResetAt` 时，用全局定时时区判断上游签到状态是否仍有效；触发条件：上游按 UTC 换日，面板时区为 `Asia/Shanghai`，07:55 查询得到上游当天已签，08:01 上游已换日，账号未开启自动签到；错误结果：两次时间在上海属于同一天，轮询又只读取缓存，卡片继续显示“今日已签”并禁用签到按钮，必须额外手动刷新状态才能恢复；严重程度：中。

server/gateways/newapi.js:316 — 问题：按面板时区指定历史月份，却把上游独立计算的 `checked_in_today` 与该月份最后一条记录拼成今日奖励和周期；触发条件：面板时区 `America/Los_Angeles`、上游 UTC，当前为 `2027-03-01T00:05:00Z`，今天已签奖励 1000000 quota，2 月 28 日奖励 500000 quota；请求指定 `month=2027-02`，返回的历史不含 3 月 1 日；错误结果：今日奖励显示成上一日的 500000 quota，`periodKey` 也错误地变成 `2027-02-28`；严重程度：中。

server/gateways/sub2api.js:215 — 问题：未签到时完全忽略状态中的固定 `amount`，只使用可选的 `reward_min`、`reward_max`；触发条件：旧页面已支持的状态 `{can_checkin:true,checked_in:false,amount:50}`，没有奖励范围字段；错误结果：统一状态的两种奖励文本均为 `null`，卡片显示“—”，原来可查看的本轮领取额度丢失；严重程度：中。

web/src/components/AccountCard.vue:153 — 问题：卡片及其他页面没有呈现已经由 API 返回的上游周期、实际签到时间和下次重置时间；触发条件：Sub2API 状态包含 `periodKey`、`checkedInAt`、`nextResetAt`；错误结果：用户无法查看旧页面已有的“本轮周期 / 签到时间 / 下次重置”信息，卡片的本地操作时间和下次定时执行时间不能替代这些上游字段；严重程度：中。

web/src/styles.css:249 — 问题：窄屏把唯一的站点编辑入口设为 `display:none`，没有替代入口；触发条件：视口宽度不超过 900px，用户需要修改或删除已存在站点；错误结果：站点导航只剩选择行为，顶部“添加站点”只打开创建模式，站点编辑、地址更改及删除功能不可达；严重程度：中。

web/src/App.vue:189 — 问题：旧版账号导入、导出及重复处理策略在新页面和服务端 API 中全部缺失；触发条件：用户持有旧版 `gateway-checkin-accounts`、version 2 导出文件，或需要导出当前账号备份；错误结果：没有导入文件、导出账号、保留现有或替换重复账号的入口与实现，旧页面完整功能被移除；严重程度：中。

web/src/components/AccountDialog.vue:83 — 问题：移除了“不保存凭证，仅查询和手动签到”的流程，首次验证一律走持久化创建接口；触发条件：用户仅想临时用一个 Access Token 查询或签到，不希望保存账号；错误结果：新版必须先把账号和秘密写入服务端，连验证失败也会保存，无法执行旧页面支持的一次性、不保存操作；严重程度：中。

server/index.js:299 — 问题：网关校验读取普通对象的继承属性，没有限定为两个自有网关键；触发条件：执行 `POST /api/sites`，请求体为 `{"gateway":"constructor","baseUrl":"https://example.com","force":true}`；错误结果：校验通过且强制探测失败后仍持久化第三种网关，违反 `docs/api.md`；站点不出现在两网关导航中，其账号操作也因适配器方法不存在而失败；严重程度：中。

server/engine.js:475 — 问题：`needCode` 只检查 pending Map 是否含账号，不检查待验证流程的到期时间；触发条件：取得两步验证挑战后等待超过 5 分钟，不执行新的账号操作，再读取 `/api/state`；错误结果：API 仍返回 `needCode:true`、页面仍提示输入原流程验证码，与 `docs/api.md:98` 明确约定的“只有尚未过期的流程才为 true”不一致；严重程度：低。

## 最终结论

**修完再合并。** 当前 CI 已通过，但上述凭证泄露、持久化/并发覆盖、账号身份切换、定时错误和旧功能缺失不在现有检查的有效覆盖范围内。

---

## 接管复核与修复分工（2026-12-08）

原列表按出现顺序编号 R01–R24。复核基线仍为 `dd7a5bd`；主分支现为仅新增任务记录的 `7a925b4`。以下为源码复核和拟执行的最小回归测试，不表示已在本机执行测试。

### 分组与分支快照

- **基础后端修复 / p2（13）**：R01、R02、R03、R04、R05、R06、R07、R12、R13、R14、R15、R23、R24。
- **p3 功能对齐（8）**：R08、R10、R11、R16、R19、R20、R21、R22。涉及适配器的 Turnstile 转发与 p5 协作。
- **p5 站点协议（3）**：R09、R17、R18。
- 已检查 `feat/account-parity@48d03de`、`feat/site-adapters@963d430` 及新增红测提交 `3a363e8`、`feat/e2e-playwright@465e7de`、`feat/notifications@dc904dc`。notifications 未提交工作仅只读观察，不列为完成；其他人的工作均未改动。
- parity run [47977599608](https://github.com/azurekiln2333/azurekiln-gateway-checkin/actions/runs/47977599608) 成功。sites 基线 run [47977233612](https://github.com/azurekiln2333/azurekiln-gateway-checkin/actions/runs/47977233612) 成功；新红测 run [47978694720](https://github.com/azurekiln2333/azurekiln-gateway-checkin/actions/runs/47978694720) Ubuntu/Windows 各 5 个失败，覆盖 R09/R10/R17/R18 的待修场景。已读取失败测试日志，没有修改 CI。

### 基础后端修复（p2）

server/index.js:441 — **R01，高，未修**。链：非 API 静态 GET → 解码 `%2F` → `path.join/normalize` 到同前缀兄弟目录 → 前缀检查放行 → 明文返回数据文件。最小测试：临时 `web/` 与 `web-data/`，设置管理密码但不登录，以原始 HTTP path 请求编码穿越的 `secret.key` 和 `state.json`；断言 403 且无秘密，同时正常首页/资源仍 200。计划：使用相对路径的目录边界，兼顾 Windows 分隔符；不改鉴权契约。已查分支均保留该检查。

server/http.js:155 — **R02，高，未修**。链：上游回显真实短/中文秘密 → adapter unwrap/loginFailure → engine 错误记录/返回 → history/activity/磁盘/API；旧值轮换后和一次性 code/Turnstile 不在当前 store 中。最小测试：上游回显中文密码、短 token/cookie、TOTP 密钥、一次性验证码及轮换前值，检查响应、state、磁盘、捕获日志均不含原值，且保留错误原因；另测成功响应里的 message。计划：操作级累计秘密集合，在请求/轮换/记录/错误边界脱敏；不是只读最新 store。已查分支均仍只用长度启发式。

server/store.js:41 — **R03，高，未修**。链：保存快照 → write/rename 抛错 → catch 吞错 → await 成功 → API 假成功。最小测试：使临时写入路径被目录占据，断言 `save()` reject、旧文件不变；解除冲突后第二次 save 成功；HTTP 保存失败不报成功。计划：每次写入 Promise 保留拒绝，内部队列捕获只用于恢复；审计调度器等 fire-and-forget 调用。parity 仅新增 markCheckin，没有修 save。

server/index.js:377 — **R04，高，未修**。链：status/refresh 在锁内持有旧 ctx 等上游 → PUT 在锁外改凭证 → 旧 persist 覆盖新值。最小测试：deferred 假 fetch 卡住旧查询，同时发 PUT 新 token/refresh，释放后断言最终新值和新身份保留，无重复使用旋转 token。计划：校验后的应用和操作同锁，验证采用无重复获取锁的内部方法。parity 普通 PUT 和 import replace 均需在集成时复查。

server/index.js:238 — **R05，高，未修**。链：A access/refresh → 仅替换 B access → verify B 成功 → B 401 → refresh 仍用 A → 回到 A。最小测试：A/B 双身份假上游，替换后撤销 B access，断言不发送 A refresh、不对 A 签到；显式提交 B 的新 refresh 则正常。计划：凭证替换切断未显式更新的 refresh/密码身份依赖；相同凭证或纯备注编辑不清会话。已查分支保持原逻辑。

server/engine.js:152 — **R06，高，未修**。链：refresh `r0→r1` 或 login 返回新会话 → 下游 GET 等待 → 进程停止 → finally 未到 → 磁盘只有失效 r0。最小测试：refresh 成功后，下一个状态 GET 的 handler 中读取磁盘解密应已为 r1；持久化失败时不能发下游请求；新 Store 复读可继续续期。计划：ctx.checkpoint 在每次登录/刷新完成后且下游前 await，通知 p5 内部“登录即签到”的直接 login 调用也使用该契约。各分支仍在 finally 保存。

server/index.js:243 — **R07，高，未修**。链：PUT 直接改 live secrets/session → 必填校验失败 → HTTP 400 → 内存已坏，后续 save 持久化坏值。最小测试：已有 New API token 账号，提交 accessToken:null；400 后账号对象和磁盘逐字段不变；再测非法日程夹带 username/password 的更新不污染旧值。计划：对分离草稿执行完整输入校验再应用。parity transfer 自身有草稿，但普通 PUT 未修。

server/index.js:376 — **R12，中，未修**。链：只补正确 totp → before/after 不包含 totp → verify:null → attention 冷却仍在。最小测试：无密钥 2FA challenge 账号只 PUT 正确 totp，断言默认 verify.ok、已登录、attention 清除；verify:false 仍跳过。计划：TOTP 变更进入凭证验证判定，保留空值保持语义。已查分支无修复。

server/index.js:378 — **R13，中，未修**。链：08:05 待重试 → 08:01 仅改 label → 无条件 reschedule → 明日08:00/retry=0。最小测试：预置 nextRunAt/retry，再 PUT label，断言两值不变；改 schedule.time 或 enabled 才重排。计划：只在日程有效值/启用状态确实变化时重排。parity import 中对所有账号重排也需集成门禁。

server/scheduler.js:66 — **R14，中，未修**。链：当日 jitter=0 已跑完 → 重新抽当天 jitter=30 → 再安排当天08:30。最小测试：固定 Date.now 和 Math.random 序列，经 Scheduler.tick 成功后 nextRunAt 的逻辑计划日期必须是明天，多次 tick 当日只执行一次；重试仍5/15/45。计划：完成后推进逻辑计划日期再抽 jitter，初次创建仍可安排今天。所有分支 scheduler 与基线相同。

server/scheduler.js:44 — **R15，中，未修**。链：NY 2027-03-14 02:30 不存在 → guess 用-5 → 候选07:30Z用-4 → 二次回退06:30Z=01:30。最小测试：固定日期断言非提前候选（跳时后03:30/07:30Z），并保留普通冬夏时间与秋季重复时段只跑一次。计划：识别缺失墙钟时段并选不提前的转换，不硬编码特定时区。scheduler 无其他分支修复。

server/index.js:299 — **R23，中，未修**。链：`GATEWAYS.constructor` 为继承函数 → 校验放行 → force:true 吞探测失败 → 存第三网关。最小测试：constructor/toString/__proto__ 的 create（force:true）和 probe 均400，不写站点且不访问上游；两个合法网关仍成功。计划：共享自有键判定覆盖 route 与 engine.adapter。已查分支无修复。

server/engine.js:475 — **R24，低，未修**。链：pending 超时但 Map 条目保留 → view 只看 has → needCode:true。最小测试：固定时钟插入已到期 pending 读取 API，断言 false 且移除到期 pending；未来有效 pending 仍 true。计划：公共视图和 takePending 共用过期判定，不泄露 challenge token。所有分支仍只检查 has。

### p3 功能对齐

web/src/App.vue:172 — **R08，高，部分实现**。链：旧 localStorage → 新 state 不读 → 旧账号不可用。parity `TransferDialog.vue:20` 已有 v2 检测/显式迁移；但 v1 的 `{id,name,email,token}` 未转换 provider/site 就包成 v2，`transferEntry()` 拒绝 provider，不能标为完全修复。最小测试：分别种入真实 v1/v2，打开迁移入口导入、重载后可见；损坏数据保留不删。由 p3 完成 v1 转换和兼容长度/凭证校验。

server/gateways/newapi.js:366 — **R10，中，部分实现**。链：Turnstile middleware 要求 query → 新请求缺 query → 永远attention。parity 已加输入与 query 转发，但 `actionTurnstile()` 拒绝所有 token 账号，原报告的系统访问令牌签到链仍坏；另 ensure→adapter.login(ctx) 未传显式 turnstile。sites@3a363e8 只新增红测，尚非修复。最小测试：password 登录与token签到各用独立一次性结果；自动重登录也可传；断言仅执行一次且不落盘/公开。p3负责路由/UI，p5负责各adapter入口转发。

server/index.js:408 — **R11，中，未修**。链：合法恢复码 `ABCD-EF12` → UI数字正则或HTTP400 → VerifyLogin不被调用。最小测试：真实格式备份码贯通 CodeDialog 与 /login/verify，保留6位TOTP；Sub2API仍限定自己的协议。parity/ sites 当前仍原数字校验。p3调整路由与UI校验，不更改上游验证策略。

web/src/state.js:108 — **R16，中，未修**。链：上游 UTC 换日，上海同日 → freshStatus仍true → cached polling → 按钮禁用。parity `completePeriod()` 还会给缺失reset填全局时区午夜，不能视为已修。最小测试：时间从07:55到08:01、上游从已签到未签到，轮询后不会长期锁按钮；不要把本地推测当上游reset。p3与p5商定未知重置时的刷新/有效期。

web/src/components/AccountCard.vue:153 — **R19，中，已在功能分支实现，未集成**。parity `AccountDetail.vue:75–77,148–150` 直接呈现 period/checkedInAt/nextResetAt，App挂载详情且卡片可打开；原“没有展示入口”已有修复。最小测试：喂固定上游三字段，在详情精确断言三值（不是仅检查标签或本地fabricated字段）；已有 e2e/detail.spec.js 覆盖入口，需补精确值。对应0502b5d、6d70662；不要重复造详情。

web/src/styles.css:249 — **R20，中，未修**。链：<=900px隐藏唯一edit → 无法进入编辑/删除。parity/sites的CSS增量未改变该规则。最小测试：390px视口创建站点后从页面修改地址/名称再删除，断言请求和最终状态；不能只测桌面hover。由p3补可达入口，保留现有UI行为。

web/src/App.vue:189 — **R21，中，已有主体但兼容性未闭环**。parity已添加 TransferDialog 与 `/api/import`、`/api/export`、skip/replace/整份拒绝及云端测试；不再是“完全缺失”。但旧合法New API密码包含空白会被 `transferSecret()` 拒绝，旧60字备注也被压到40字；New API token导出不含accessToken。最小测试：从37761be合法v2文件（含空格密码/60字备注）导入再导出重导，身份/凭证无损；两网关不同站点同ID不冲突。p3修兼容而不是重写已有主体。

web/src/components/AccountDialog.vue:83 — **R22，中，未修**。链：临时查询/签到只能post持久化create → 敏感凭据先落盘。parity仍使用相同保存流程。最小测试：临时账号仅status→checkin，在磁盘/state/重启后均无账号或秘密，真实checkin一次；显式保存仍工作。p3负责一次性表单/API与生命周期，基础安全边界需共同复用。

### p5 站点协议

server/gateways/newapi.js:117 — **R09，中，未修，已有红测**。链：能力端点500 HTML/data=null或200 success:false → null → 明文password请求。最小测试：500HTML/JSON、200HTML/失败均不发login；仅404/405或显式enabled:false允许传统登录，enabled:true必须信封。sites@3a363e8 `test/adapters.test.js:361` 云端缺少预期reject，p5正修；勿把红测提交当修复。

server/gateways/newapi.js:316 — **R17，中，未修，已有红测**。链：按LA面板月份取2月记录 + UTC3月已签flag → 把2/28奖励当3/1。最小测试：冻结2027-03-01T00:05Z，上游默认月份3月，不同奖励，断言实际今日奖励/周期；未提供可靠时区时不猜历史latest为今日。sites@3a363e8已有测试，但ctx.now在原实现未读取，需保证冻结时钟真正生效，再验月份/金额。p5保留未知字段null而不伪造。

server/gateways/sub2api.js:215 — **R18，中，未修，已有红测**。链：legacy amount=50且未签 → todayRewardText null、range null → UI“—”。sites已扩展v1/user协议，但legacyStatus仍相同遗漏。最小测试：legacy仅amount为数值/数值字符串/0且无range，rewardRangeText正确；有range时range优先且已签今日奖励保留。sites@3a363e8 `test/adapters.test.js:452` 云端为null而非50，p5负责。

### 基础实施与集成顺序

1. p2先提交上述13项回归（观察Actions红灯），静态目录/自有网关键、写盘传播/检查点、账号事务/锁/refresh绑定、完整秘密脱敏、日程与pending分别独立修复提交；最后全量CI为绿。
2. p3/p5继续独立worktree；基础不改他们的产品文件。集成需合并同一 `server/index.js`、`engine.js` 的功能增量，而不是整文件覆盖；共享ctx的脱敏与持久化checkpoint契约提前协调。
3. 当前仍是“修完再合并”；parity分支已有绿灯仅证明其已有检查，不证明上述剩余兼容性与基础13项已通过。所有新增测试只在GitHub-hosted Actions执行。
