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
