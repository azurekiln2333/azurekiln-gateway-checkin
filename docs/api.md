# 本地 HTTP API 契约

Node.js 服务（`server/`）提供构建后的 Vue 页面（`web/dist`）和 JSON API。除静态页面外，接口请求体均为 JSON 对象；成功响应的 `Content-Type` 为 `application/json; charset=utf-8`。错误响应统一为：

```json
{ "error": { "code": "STRING_CODE", "message": "中文说明" } }
```

服务只有两个网关：`sub2api` 和 `newapi`。数据层级固定为 **网关 → 站点 → 账号**：`Site.gateway` 归属网关，`Account.siteId` 归属站点。站点地址、会话和账号秘密按站点隔离。

密码、TOTP 密钥、Access Token、Refresh Token 和 Cookie 是只写秘密：API 永远不返回明文，只返回 `account.has.*` 布尔值。

## 公共类型

### Site

```text
{
  id: string,
  gateway: "sub2api" | "newapi",
  name: string,
  baseUrl: string,
  createdAt: string,
  info: {
    systemName?: string,
    turnstile?: boolean,
    // 公开 sitekey 标识（字符串，trim 后最多 256 字符）；不是面板域名授权证明
    turnstileSiteKey?: string,
    passwordLogin?: boolean,
    encryption?: boolean,
    quotaPerUnit?: number | null,
    quotaDisplayType?: string,
    usdExchangeRate?: number | null,
    customCurrencySymbol?: string,
    customCurrencyRate?: number | null,
    // Sub2API：匿名探测得到的签到路由族；null 表示站点把签到放在外部页面
    checkin?: { variant: "legacy" | "v1" | "user" } | null,
    // New API
    checkinEnabled?: boolean,
    powEnabled?: boolean,
    loginCheckin?: boolean
  }
}
```

`info` 由对应网关的站点探测结果产生；不同站点支持的字段不同。站点创建时服务也会保存 `baseUrl`、`name`、`createdAt`。

`checkin.variant` 通过匿名探测站点状态接口判定：`legacy` 为 `/api/checkin/*`，`v1` 为 `/api/v1/check-in/*`，`user` 为同时承担状态和领取的单一 `/api/v1/user/checkin`。若运行中发现路由族已迁移，适配器会重新探测并就地更新该字段。

`info.loginCheckin` 表示该 New API 站点的每日奖励来自“重新登录”而不是签到接口：标准签到接口对谁都返回权限错误，因此无需凭据即可公开识别。站点编辑对话框可以手动覆盖该开关。

### Account（`Engine.view()` 公共视图）

```text
{
  id: string,
  siteId: string,
  label: string,
  enabled: boolean,
  createdAt: string,
  authMode: "password" | "token",
  username: string,
  userId: string,
  has: {
    password: boolean,
    totp: boolean,
    accessToken: boolean,
    refreshToken: boolean,
    cookies: boolean
  },
  session: {
    state: "valid" | "expiring" | "expired" | "none",
    expiresAt: string | null,
    issuedAt: string | null,
    autoRenew: "refresh+password" | "refresh" | "password" | null,
    lastRefreshAt: string | null,
    lastLoginAt: string | null
  },
  schedule: {
    enabled: boolean,
    time: "HH:MM",
    jitter: integer
  },
  nextRunAt: string | null,
  identity: { userId: string, email: string, username: string } | null,
  status: Status | null,
  statusAt: string | null,
  lastRun: {
    at: string,
    result: "success" | "already" | "unavailable" | "failed" | "attention",
    message: string,
    rewardText: string | null,
    source: "manual" | "schedule" | "batch"
  } | null,
  attention: string | null,
  needCode: boolean,
  busy: boolean,
  history: [
    {
      at: string,
      kind: "checkin" | "login" | "refresh" | "status",
      ok: boolean,
      message: string
    }
  ]
}
```

服务端内部的 `mark.day` 是最近一次成功“登录即签到”的本地日期（按 `settings.timezone`），所以读取状态不会触发登录、不会消耗奖励。内部 `mark.quota` 是适配器最近一次读到的余额，用于计算下次奖励，并在站点拒绝读取个人信息时仍能展示余额。`mark` 不属于 `Engine.view()` 公共响应；客户端通过 `status` 查看签到结果。

`session.state` 的判断使用是否有 Access Token/Cookie 以及 `expiresAt`；`issuedAt` 是会话签发或最近一次登录/续期时记录的时间。`autoRenew` 表示当前凭证可用的自动续期路径：Sub2API 使用 Refresh Token，New API 使用刷新 Cookie，密码可作为登录兜底；没有可用路径时为 `null`。`needCode` 只有在服务端保存了尚未过期的两步验证待完成流程时才为 `true`。`busy` 表示该账号当前有串行操作。

### Status

```text
{
  checkedIn: boolean,
  canCheckin: boolean,
  enabled: boolean,
  balanceText: string | null,
  todayRewardText: string | null,
  rewardRangeText: string | null,
  periodKey: string | null,
  checkedInAt: string | null,
  nextResetAt: string | null,
  message: string | null
}
```

### Activity event

存储层最多保留 200 条活动记录；`GET /api/state` 返回最新 60 条：

```text
{ id: string, at: string, accountId: string, siteId: string,
  kind: "checkin" | "login" | "refresh" | "status",
  ok: boolean, message: string }
```

### Batch

```text
{
  running: boolean,
  total: integer,
  done: integer,
  startedAt: string | null,
  finishedAt: string | null,
  results: [
    { accountId: string,
      result: "success" | "already" | "unavailable" | "failed" | "attention",
      message: string }
  ]
}
```

服务启动时和没有批量签到时，`batch` 也会返回上述结构。

## 认证、元数据和错误

`meta` 的完整字段为：

```text
{
  version: string,
  now: string,
  timezone: string,
  authRequired: boolean,
  authed: boolean,
  renewAheadMinutes: integer
}
```

当设置了 `ADMIN_PASSWORD` 时，除标记为开放的认证登录、认证退出和 `GET /api/state` 外，接口需要当前 `gc_session` HttpOnly Cookie；`GET /api/health` 也属于受保护接口。未登录的 `GET /api/state` 只返回 `{ meta }`；其他受保护接口返回 HTTP `401` 和 `AUTH_REQUIRED`。

未设置 `ADMIN_PASSWORD` 时不建立登录门槛，但 Host 仍需是回环地址，或匹配 `ALLOWED_HOSTS`。非回环环境应设置管理密码。非 GET 的跨站 Origin 请求会返回 `ORIGIN_FORBIDDEN`。

常见错误状态：请求校验失败 `400 BAD_REQUEST`，请求体过大 `413 TOO_LARGE`，认证失败 `401`，资源不存在 `404 NOT_FOUND`，重复站点 `409 DUPLICATE`，上游或网关问题通常为 `422`，临时上游错误为 `503`，未捕获服务错误为 `500 INTERNAL`。

## 路由

### 服务和认证

| 方法 | 路径 | 请求体 | 成功响应 |
| --- | --- | --- | --- |
| `GET` | `/api/health` | 无 | `{ ok: true, version }` |
| `POST` | `/api/auth/login` | `{ password: string }` | `{ ok: true }`，启用管理密码时设置 `gc_session` HttpOnly、`SameSite=Strict` Cookie |
| `POST` | `/api/auth/logout` | 无 | `{ ok: true }`，清除当前服务进程中的会话并过期 Cookie |
| `GET` | `/api/state` | 无 | 已认证时 `{ meta, settings, sites, accounts, activity, batch }`；未认证时仅 `{ meta }` |

认证登录密码错误会延迟响应并返回 `401 BAD_PASSWORD`。管理会话只保存在当前服务进程内。

### 设置

| 方法 | 路径 | 请求体 | 成功响应 |
| --- | --- | --- | --- |
| `PUT` | `/api/settings` | `{ timezone?: string }` | `{ settings: { timezone } }` |

`timezone` 必须是有效 IANA 时区；省略时保留当前值。更改时区会重新计算所有启用定时签到账号的 `nextRunAt`。默认时区为 `Asia/Shanghai`。

### 站点

| 方法 | 路径 | 请求体 | 成功响应 |
| --- | --- | --- | --- |
| `POST` | `/api/sites/probe` | `{ gateway: "auto" | "sub2api" | "newapi", baseUrl: string }` | `{ gateway, baseUrl, name, info }` |
| `POST` | `/api/sites` | `{ gateway: "sub2api" | "newapi", baseUrl: string, name?: string, force?: boolean, loginCheckin?: boolean }` | `{ site }` |
| `PUT` | `/api/sites/:id` | `{ name?: string, baseUrl?: string, reprobe?: boolean, loginCheckin?: boolean }` | `{ site }` |
| `DELETE` | `/api/sites/:id` | 无 | `{ ok: true }`，同时删除该站点下的全部账号 |

`baseUrl` 会规范化为 HTTPS 站点地址并去掉末尾 `/api` 或 `/api/v1`；仅允许回环地址使用 HTTP。`POST /api/sites/probe` 的 `gateway: "auto"` 依次尝试两个已配置网关并返回识别出的网关，不能产生第三种网关。创建站点时会自动探测；只有显式传入 `force: true` 才会在探测失败时仍保存站点。相同网关和地址不能重复添加。

更新站点时只有非空 `name` 才会替换显示名称；`reprobe: true` 会重新探测并在成功时更新 `info`。`loginCheckin` 只对 `newapi` 站点有效，保存在 `site.info.loginCheckin`；重新探测会保留手动设置的 `loginCheckin`。

### 账号

#### AccountInput

创建和更新都接受以下字段：

```text
{
  siteId?: string,              // 创建时必填；更新时不能改变账号所属站点
  label?: string,               // 最多 40 个字符
  enabled?: boolean,
  authMode?: "password" | "token",
  username?: string,             // Sub2API 为邮箱，New API 为用户名；最多 254 个字符
  userId?: string | number,      // 数字字符串，最多 20 位
  password?: string | null,      // 省略或空字符串保持；null 清除
  totp?: string | null,          // Base32 或 otpauth://；null 清除
  accessToken?: string | null,   // 省略或空字符串保持；null 清除
  refreshToken?: string | null,  // 省略或空字符串保持；null 清除
  schedule?: {
    enabled?: boolean,
    time?: "HH:MM",
    jitter?: integer             // 0–120 分钟
  },
  verify?: boolean
}
```

创建密码账号必须同时提供用户名和密码。Sub2API 令牌账号至少需要 Access Token 或 Refresh Token；New API 令牌账号必须提供系统访问令牌和用户 ID。更新密码、用户名、用户 ID、Access Token 或认证方式会清除旧会话并使账号重新验证；更新 Refresh Token 不会把它返回给客户端。新建账号的 `schedule` 默认关闭、时间 `08:00`、随机延后 `0`；前端新建表单会显式提交自己的默认值。

| 方法 | 路径 | 请求体 | 成功响应 |
| --- | --- | --- | --- |
| `POST` | `/api/accounts` | `AccountInput`，创建时包含 `siteId` | `{ account, verify }` |
| `PUT` | `/api/accounts/:id` | `AccountInput` 的部分字段 | `{ account, verify }` |
| `DELETE` | `/api/accounts/:id` | 无 | `{ ok: true }` |

`verify` 默认是 `true`。`verify: false` 时保存后不验证并返回 `verify: null`；否则服务会尝试登录、识别身份和读取状态。账号即使验证失败也会保存，验证结果为 `{ ok: false, message, needCode }`；成功时为 `{ ok: true, message }`。更新时若未修改凭证且未显式 `verify: true`，服务不重复验证并返回 `verify: null`。

#### 账号操作

| 方法 | 路径 | 请求体 | 成功响应 |
| --- | --- | --- | --- |
| `POST` | `/api/accounts/:id/status` | 无 | `{ account, ok, message }` |
| `POST` | `/api/accounts/:id/checkin` | 无 | `{ account }` |
| `POST` | `/api/accounts/:id/login` | `{ code?: string }` | `{ account, ok, message }` |
| `POST` | `/api/accounts/:id/refresh` | 无 | `{ account, ok, message }` |
| `POST` | `/api/checkin-all` | 无 | HTTP `202`，`{ batch }`；后台按启用账号顺序执行 |

`status`、`login` 和 `refresh` 的 HTTP 响应通常仍为 `200`，上游操作失败时通过响应中的 `ok: false` 和 `message` 表示，并返回最新 `account` 视图。`login.code` 只接受 6–8 位数字，用于完成暂存的两步验证流程；不传时执行新登录或强制续期逻辑。`checkin` 先读取状态，只在 `canCheckin` 时提交一次，并在成功后再次读取状态；已签到、不可签到和失败结果记录在 `account.lastRun`。临时错误不会盲目重复提交。

### 通知

| 方法 | 路径 | 请求体 | 成功响应 |
| --- | --- | --- | --- |
| `GET` | `/api/notifications` | 无 | `{ channels, events }`；秘密字段只返回 `has*` 布尔值 |
| `PUT` | `/api/notifications` | `{ channels?, events? }` | `{ channels, events }`；秘密只写，省略或空值保持，`null` 清除 |
| `POST` | `/api/notifications/test` | `{ channel: "webhook" | "telegram" | "bark" }` | `{ ok, channel, message }`；使用已保存配置发送测试 |

`notifications.channels` supports `webhook`, `telegram`, and `bark`. A partial PUT accepts `webhook: { enabled?, url?, headers? }`, `telegram: { enabled?, botToken?, chatId? }`, and `bark: { enabled?, serverUrl?, deviceKey? }`. Webhook `headers` is an optional string-to-string JSON object (including Authorization when needed); routing, cookie and connection-control headers are rejected. URLs require HTTPS (HTTP loopback is accepted for synthetic testing), reject embedded credentials and fragments, and only Webhook accepts a query. Telegram always uses `https://api.telegram.org`. All secret fields, including the Webhook URL, headers, Bot Token, Chat ID and Device Key, are encrypted in `state.json` and never returned. Omitted or empty secret values preserve them; `null` clears them. The public response is:

```json
{
  "channels": {
    "webhook": { "enabled": false, "hasUrl": false, "hasHeaders": false },
    "telegram": { "enabled": false, "hasBotToken": false, "hasChatId": false },
    "bark": { "enabled": false, "serverUrl": "", "hasDeviceKey": false }
  },
  "events": { "failure": true, "attention": true, "dailySummary": false, "summaryTime": "20:00" }
}
```

`events.failure` notifies check-in failures and `events.attention` notifies accounts requiring human action during check-in, status, verification, login or renewal. The same account and safe reason are deduplicated per channel for six hours across restart. Delivery attempts are persisted before sending; an uncertain or rejected attempt is not retried within the window. Enabled channels missing required configuration start no request and reserve no alert/summary receipt; completing that configuration leaves the event eligible. `events.dailySummary` enables one summary per channel/local date after `summaryTime` in `settings.timezone` and after pending scheduled runs/retries. The summary uses each account's latest scheduled result under its original planned local date (not the completion date, manual/batch runs or truncated activity). Jitter and retries crossing midnight keep that date across restart; a due prior-day summary sends after that occurrence finishes without waiting for unrelated next-day work. It counts attention/unavailable as failed, and includes failure reasons. Private aggregates/receipts retain eight local dates. Tests work with saved configurations even when their automatic-delivery toggle is off and return `{ ok: false, channel, message }` on delivery failure. Validation errors return 400 without partially applying the patch. Automatic delivery cannot change account operation results. All delivery uses the existing bounded JSON client: redirects are rejected and HTTPS certificate verification remains enabled.

### 页面和静态资源

所有不以 `/api/` 开头的 `GET` 和 `HEAD` 请求由 `server/index.js` 从 `web/dist` 提供：已存在的文件按扩展名返回，其他路径回退到 `index.html` 以支持前端路由。构建产物不存在时返回 HTTP `503` 提示先运行 `npm run build`。非 GET/HEAD 静态请求返回 `405 METHOD`。

## 上游适配器协议

本地路由只暴露统一的站点/账号模型；实际请求由站点所属的两个网关适配器完成：

- **Sub2API**：登录和刷新使用 `/api/v1/auth/*`；登录答案使用可选 JSON `turnstile_token`。签到按探测到的 `legacy`、`v1`、`user` 路由族选择，分别为 `/api/checkin/*`、`/api/v1/check-in/*`、`/api/v1/user/checkin`。
- **New API**：探测使用 `/api/status`，登录使用 `/api/user/login`，身份使用 `/api/user/self`；状态查询 `/api/user/checkin` 不传 `month`，由上游选择其当前月。标准签到使用 `POST /api/user/checkin`；登录、legacy 2FA、flow verify、标准签到分别可附加编码后的 `?turnstile=`。支持会话刷新端点 `/api/user/auth/refresh` 的部署会保存刷新 Cookie。

适配器的人机验证输入只有 `ctx.creds.turnstile`。在受保护 POST 构造边界捕获答案，调用可选 `ctx.rememberSecrets(answer)` 后立即清空输入，再以局部值构造 URL 或 JSON；成功、拒绝、401 和网络失败都不恢复旧答案。普通 GET 与会话刷新不消费答案。登录答案不可复用于 2FA 或签到；临时会话续接应保留 Cookie/待验证挑战并提供新的答案，不应为获得签到答案重新执行已成功的登录。

若 New API 密码登录返回 flow/legacy 两步验证，或 Sub2API 返回 `requires_2fa` 与 `temp_token`，即使当次已有 code/TOTP，也要在内联第二 POST 前保存 challenge。首个 OTP 拒绝后保留原临时 token；New API 登录消耗 A 后，第二 POST 要求新 B 时保留原 flow/Cookie；两者均保持原到期时间，续接不重跑 password login。有已保存 TOTP 时由适配器重算；无 seed 时需重新提供当前 code，不把 code 跨请求保存，New API 第二步 Turnstile 拒绝同时带 `needCode` 与 `needTurnstile`。账号对齐分支的 pending 读取不消费、到期即清；两适配器在认证成功 adopt 后优先调用 `clearPending()`，旧上下文没有该钩子时使用其原有破坏式 `takePending()` 清除已用 challenge。失败不执行成功清理。

上游 Turnstile 登录/签到拒绝映射为 `attention`，附带 `needTurnstile: true` 和 `turnstileKind: "login" | "checkin"`；Sub2API 的已验证接线仅用于登录，不猜测未发现的签到验证码字段。公共 `info.turnstileSiteKey` 来自上游公开 `turnstile_site_key`，非字符串返回空串；不含答案或上游私钥，也不代表 Cloudflare 授权当前面板 hostname。仅提供粘贴输入不能宣告真实验证窗口验收完成。

真实验证窗口可采用上游授权的面板域名、原站支持的回传握手，或已获用户批准的原站轻量扩展辅助；公开 key、粘贴输入或 synthetic widget 均不是实际验收证明。扩展由账号对齐分支实现，使用现有浏览器、不打包浏览器内核，只回传绑定操作的新鲜答案，不读取账号、Cookie 或存储。Runanytime 原签到 callback 会立即执行 PoW/POST，扩展不得触发它；跨 IP/会话接受及 PoW 仍需真实用户完成或上游证据。

以上为适配器契约；将 route body 接到上下文和临时会话的 Engine/routes/UI 变更由账号对齐分支集成，本节不宣称本分支已有完整浏览器验证流程。适配器只将会话交给服务端内存和加密存储；前端和公共 API 不接收上游登录/刷新令牌或 Cookie。
