# 本地 HTTP API 契约

Node.js 服务（`server/`）提供构建后的 Vue 页面（`web/dist`）和 JSON API。接口请求体使用 JSON 对象；除 OIDC 登录与回调等浏览器重定向外，成功响应的 `Content-Type` 为 `application/json; charset=utf-8`。错误响应统一为：

```json
{ "error": { "code": "STRING_CODE", "message": "中文说明" } }
```

服务只有两个网关：`sub2api` 和 `newapi`。数据层级固定为 **网关 → 站点 → 账号**：`Site.gateway` 归属网关，`Account.siteId` 归属站点。站点地址、会话和账号秘密按站点隔离。

密码、TOTP 密钥、Access Token、Refresh Token 和 Cookie 是只写秘密：普通 API 不返回明文，只返回 `account.has.*` 布尔值；只有用户明确请求的 `GET /api/export` 返回可移植凭据文件。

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
    // Sub2API：匿名探测得到的签到路由族与公开登录方式；checkin 为 null 表示站点把签到放在外部页面
    checkin?: { variant: "legacy" | "v1" | "user" | "redeem" } | null,
    telegram?: { enabled: boolean, botUsername: string },
    linuxdo?: { enabled: boolean },
    // New API
    checkinEnabled?: boolean,
    powEnabled?: boolean,
    powMode?: "replace" | "supplement" | "fallback" | "",
    loginCheckin?: boolean
  }
}
```

`info` 由对应网关的站点探测结果产生；不同站点支持的字段不同。站点创建时服务也会保存 `baseUrl`、`name`、`createdAt`。

`checkin.variant` 通过匿名探测站点状态接口判定：`legacy` 为 `/api/checkin/*`，`v1` 为 `/api/v1/check-in/*`，`user` 为同时承担状态和领取的单一 `/api/v1/user/checkin`，`redeem` 为 `GET/POST /api/v1/redeem/checkin`。若运行中发现路由族已迁移，适配器会重新探测并就地更新该字段；旧的 `null` 记录也会用安全 GET 重新检查新增的 redeem 路由。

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
    source: "telegram" | "password" | null,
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

`GET /api/state` 的 `meta` 基础字段为：

```text
{
  version: string,
  now: string,
  timezone: string,
  authRequired: boolean,
  authed: boolean,
  canManageSso?: boolean,
  renewAheadMinutes: integer
}
```

启用密码登录或 SSO 后，受保护接口（包括 `GET /api/health`）需要当前 `gc_session` HttpOnly Cookie。未登录时，`GET /api/state` 只返回 `{ meta }`，可通过公开的 `GET /api/auth/config` 查询登录方式；访问受保护接口返回 `401 AUTH_REQUIRED`。只启用 SSO 仍需登录。

仅当 `ADMIN_PASSWORD` 为空、环境未启用 OIDC 且 `DATA_DIR/sso-settings.json` 不存在时，服务才进入本机匿名模式。此时 `meta` 不含 `canManageSso`，不提供下文的 OIDC、工作区和全局 SSO 设置路由（包括 `/api/auth/config` 和 `/api/auth/session`）。Host 仍需是回环地址或匹配 `ALLOWED_HOSTS`。非 GET 的跨站 Origin 请求会返回 `ORIGIN_FORBIDDEN`。

常见错误状态：请求校验失败 `400 BAD_REQUEST`，请求体过大 `413 TOO_LARGE`，认证失败 `401`，资源不存在 `404 NOT_FOUND`，重复站点 `409 DUPLICATE`，上游或网关问题通常为 `422`，临时上游错误为 `503`，未捕获服务错误为 `500 INTERNAL`。

## 路由

### 服务和认证

| 方法 | 路径 | 请求体 | 成功响应 |
| --- | --- | --- | --- |
| `GET` | `/api/health` | 无 | `{ ok: true, version }` |
| `POST` | `/api/auth/login` | `{ password: string }` | `{ ok: true }`，启用密码登录时设置 `gc_session` HttpOnly Cookie |
| `POST` | `/api/auth/logout` | 无 | `{ ok: true }`，清除当前服务进程中的会话并过期 Cookie |
| `GET` | `/api/state` | 无 | 已认证或本机匿名模式下返回 `{ meta, settings, sites, accounts, activity, batch }`；要求登录但未认证时仅返回 `{ meta }` |

密码错误时延迟响应并返回 `401 BAD_PASSWORD`。仅启用 SSO 时，密码登录返回 `401 PASSWORD_DISABLED`。管理会话只保存在当前服务进程内。

### OIDC 登录与用户工作区

`admin-only` 只接纳配置的 SSO 管理员通过 SSO 登录；`multiuser` 也允许普通用户登录自己的独立工作区。用户身份由已验证的 issuer + subject 确定，不使用邮箱作为权限标识。密码管理员只能进入原有 `legacy` 工作区。SSO 管理员登录后默认进入 `legacy`，可切换到自己的工作区或其他用户工作区。

| 方法 | 路径 | 请求 / 响应 |
| --- | --- | --- |
| `GET` | `/api/auth/config` | `{passwordEnabled,mode,sso:{enabled,providerName,loginUrl}}`，公开登录选项 |
| `GET` | `/api/auth/session` | `{authenticated,user,workspace,isSsoAdmin,canSelectWorkspace}`；未登录时 `user` 和 `workspace` 为 `null` |
| `GET` | `/api/auth/oidc/login` | 建立一次性浏览器绑定事务并重定向至身份提供方；仅启用密码登录时返回 `404 SSO_DISABLED` |
| `GET` | `/api/auth/oidc/callback` | 校验授权码、state、nonce、PKCE 和签名令牌后建立面板会话 |
| `GET` | `/api/auth/workspaces` | 仅 SSO 管理员；返回 `{workspaces:[{id,kind,displayName}]}` |
| `POST` | `/api/auth/workspace` | 仅 SSO 管理员；`{workspaceId}` → `{workspace:{id,kind,displayName}}` |

密码登录入口由 `passwordEnabled` 控制，两种登录方式共用退出路径。面板会话 Cookie 使用 `HttpOnly` 和 `SameSite=Lax`，生效的 `publicUrl` 使用 HTTPS 时加上 `Secure`。回调地址为 `publicUrl` 去掉末尾斜杠后拼接 `/api/auth/oidc/callback`，不从代理请求头推导。

要求登录时（包括仅启用密码登录），`GET /api/state` 的 `meta` 还包含 `loginMethods:{password,oidc}`、`currentUser:{name,email,picture,provider}|null`、`isAdmin`、`workspace:{id,kind}|null`、`canSelectWorkspace` 和 `canManageSso`。未登录时仅返回 `{meta}`，不含工作区数据。`isAdmin` 仅表示 SSO 管理员，密码登录时为 `false`。

账号、站点、时区、令牌、历史、最近动态、批量结果、通知、导入导出、定时任务和临时验证均按工作区隔离。普通用户不能通过请求头、查询参数或账号 ID 指定其他工作区。退出登录或切换工作区后，前端立即清空旧数据并丢弃旧请求的迟到响应。

### 全局 SSO 设置

只有在 `legacy` 工作区的密码管理员或 SSO 管理员可以读写全局登录配置。前端仅在已认证的 `GET /api/state` 返回 `meta.canManageSso === true` 时显示“SSO 设置”，不能用 `isAdmin` 代替。两条路由均校验权限：未登录返回 `401 AUTH_REQUIRED`；普通用户或正在查看其他工作区的 SSO 管理员访问时返回 `403 FORBIDDEN`。

| 方法 | 路径 | 请求体 | 成功响应 |
| --- | --- | --- | --- |
| `GET` | `/api/auth/sso-settings` | 无 | 当前生效的配置 |
| `PUT` | `/api/auth/sso-settings` | 仅提交要修改的可写字段，可另传 `clientSecret: string` | 保存后的生效配置 |

两者均直接返回以下平铺对象，不包裹 `settings` 或 `sso`。PUT 省略的可写字段保留当前值。

```text
{
  enabled: boolean,
  passwordEnabled: boolean,
  passwordConfigured: boolean,
  canDisablePassword: boolean,
  hasClientSecret: boolean,
  publicUrl: string,
  issuer: string,
  clientId: string,
  scope: string,
  providerName: string,
  mode: "admin-only" | "multiuser",
  adminSubjects: string[],
  adminRoleClaim: string,
  adminRoleValues: string[]
}
```

- `enabled` 控制 SSO，`passwordEnabled` 控制密码登录。`passwordConfigured`（环境中已设置 `ADMIN_PASSWORD`）、`canDisablePassword`（当前会话可关闭密码登录）、`hasClientSecret`（已有客户端密钥）只读，**PUT 必须去掉这三项**。
- `clientSecret` 只写，响应不含明文或密文。省略或留空保留原密钥；已有密钥时，修改 `issuer` 或 `clientId` 必须同时重填 `clientSecret`。
- 启用 SSO 需要面板的外部 HTTPS 地址 `publicUrl`、提供方的 HTTPS 签发者标识 `issuer`、`clientId` 和有效的客户端密钥。`scope` 以空格分隔，`providerName` 用于登录按钮。
- `adminSubjects` 匹配当前签发者下的精确 `sub`；也可指定签名 ID Token 的声明名 `adminRoleClaim` 和允许值 `adminRoleValues`。两者须成对配置。以 `admin-only` 模式启用 SSO 至少需要一种管理员授权规则。

**切换为仅 SSO**：先保留密码登录，保存并启用 SSO。再用当前配置完成 SSO 管理员登录，在 `legacy` 重新读取配置。仅当 `canDisablePassword` 为 `true` 时，单独提交 `{"passwordEnabled":false}`。密码会话或旧配置下的 SSO 登录不能代替这次验证。

切换 `passwordEnabled` 时，PUT 不得携带 `enabled`、`publicUrl`、`issuer`、`clientId`、`clientSecret`、`scope`、`mode`、`adminSubjects`、`adminRoleClaim` 或 `adminRoleValues`，即使值未变也会返回 `400 SSO_SETTINGS_INVALID`。仅 SSO 模式下可直接修改 `providerName`。要更改信任配置，先配置 `ADMIN_PASSWORD`，再单独提交 `{"passwordEnabled":true}` 恢复密码登录。信任配置生效后，原有 SSO 会话和待完成的登录事务失效。须用新配置重新登录验证才能再次关闭密码。每次保存必须至少保留一种可用的登录方式。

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
| `POST` | `/api/sites/:id/telegram-auth/start` | `{}` | `{ authUrl, returnTo, botUsername }`；只读接口，仅限 Sub2API，读取站点公开设置与 `https://oauth.telegram.org` 公开 embed 页面构造授权链接 |
| `DELETE` | `/api/sites/:id` | 无 | `{ ok: true }`，同时删除该站点下的全部账号 |

`baseUrl` 会规范化为 HTTPS 站点地址并去掉末尾 `/api` 或 `/api/v1`；仅允许回环地址使用 HTTP。`POST /api/sites/probe` 的 `gateway: "auto"` 依次尝试两个已配置网关并返回识别出的网关，不能产生第三种网关。创建站点时会自动探测；只有显式传入 `force: true` 才会在探测失败时仍保存站点。相同网关和地址不能重复添加。

更新站点时只有非空 `name` 才会替换显示名称；`reprobe: true` 会重新探测并在成功时更新 `info`。`loginCheckin` 只对 `newapi` 站点有效，保存在 `site.info.loginCheckin`；重新探测会保留手动设置的 `loginCheckin`。

### 账号

#### AccountInput

创建和更新都接受以下字段：

```text
{
  siteId?: string,              // 创建时必填；更新时不能改变账号所属站点
  label?: string,               // 最多 60 个字符
  enabled?: boolean,
  authMode?: "password" | "token",
  username?: string,             // Sub2API 邮箱 trim/254；New API 原样 1–8192（含空白）
  userId?: string | number,      // 数字字符串，最多 20 位
  password?: string | null,      // 省略或空字符串保持；null 清除
  totp?: string | null,          // Base32 或 otpauth://；null 清除
  accessToken?: string | null,   // 省略或空字符串保持；null 清除
  refreshToken?: string | null,  // 省略或空字符串保持；null 清除
  telegramAuth?: string,         // 仅限 Sub2API 令牌模式：一次性 Telegram 回调 URL/base64url/JSON，不持久化，不能与手动令牌或 verify:false 同时提交
  schedule?: {
    enabled?: boolean,
    time?: "HH:MM",
    jitter?: integer             // 0–120 分钟
  },
  code?: string,                // 临时验证码或恢复码，不持久化
  turnstile?: string,            // 单次验证答案，不持久化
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
| `POST` | `/api/accounts/:id/reveal-token` | `{ field: string }`，仅 `accessToken` 或 `refreshToken` | `{ value: string }`，只返回指定令牌，未保存时为空字符串 |
| `POST` | `/api/checkin-all` | 无 | HTTP `202`，`{ batch }`；后台按启用账号顺序执行 |

`status`、`login` 和 `refresh` 的 HTTP 响应通常仍为 `200`，上游操作失败时通过响应中的 `ok: false` 和 `message` 表示，并返回最新 `account` 视图。`code` 接受验证器验证码或恢复码，trim 后匹配 `[A-Za-z0-9][A-Za-z0-9-]{3,62}`；非法输入在任何上游/持久化操作前返回 400。错误码保留未过期 pending，成功由适配器清除。`checkin` 先读取状态，只在 `canCheckin` 时提交一次，并在成功后再次读取状态；已签到、不可签到和失败结果记录在 `account.lastRun`。临时错误不会盲目重复提交。

`reveal-token` 仅用于编辑账号时主动点击显示令牌；复用登录与同源校验，在账号锁内读取当前保存值，不产生上游请求、持久化写入或活动记录。响应使用 `Cache-Control: no-store`。不接受密码、2FA 密钥、Cookie 或会话 ID 字段；普通账号和状态响应仍只包含凭证存在标志。

## 账号对齐：临时操作、明细和迁移

所有保存、登录、续期、签到及临时操作只接受一个可选 `turnstile`（trim 后最多 4096 字符，不含空白或控制字符）。它只进入 `ctx.creds.turnstile`，受保护 POST 消费后不恢复；每次 login/2FA/checkin 要分别取得新答案。普通状态、活动和磁盘中不包含答案。

| 方法 | 路径 | 请求 / 返回 |
| --- | --- | --- |
| POST | `/api/accounts/preview` | AccountInput + siteId；`{status,ok,message,needCode,needTurnstile,turnstileKind}` |
| POST | `/api/accounts/checkin-once` | 同上；另含 `rewardText,checkedInAt` |
| GET | `/api/export` | 显式下载含明文凭据的 v2 JSON |
| POST | `/api/import` | `{file:JSON字符串,policy?:"skip"或"replace"}`；`{added,updated,skipped,total}` |

临时操作不保存账号、活动、history 或 state.json。五分钟/64 槽的进程内续接绑定管理会话（本机匿名模式下为 HttpOnly SameSite=Strict 的 `gc_ephemeral` Cookie）+网关+规范站点+原凭据；`code/turnstile` 不属于绑定。保持原凭据继续错误码或新的单次验证；已完成的登录不为签到答案重跑。一次签到完成即丢弃该绑定，不清其他绑定。临时 site 是深拷贝，路由能力学习不更改 live/disk site。容量耗尽返回 `503 EPHEMERAL_CAPACITY`。

Account 公共视图另含 `needTurnstile:boolean,turnstileKind:"login"|"checkin"|null`、`checkins:[{at,day,periodKey,rewardText}]`（最近30天）和 `lastCheckedInAt`。Status 另含站点月记录 `monthRecords:[{date,rewardText}]` 和 `lastCheckinDate`。本地只为观察到的成功填写缺失 `checkedInAt`；未知 period/reset 保留 null，不按面板午夜伪造。真实 reset 决定新鲜度，未知站点时钟使用60秒资格缓存；历史日历仍保留。Batch 每条另含 siteId/label/siteName/gateway/currentLabel/rewardText/at。

导出结构为 `{format:"gateway-checkin-accounts",version:2,exportedAt,accounts:[{provider:"chatflows"|"newapi",site,id,name,email,username,auth_mode,user_id?,password?,token?,refresh_token?,totp?}]}`。保留两网关两种模式及所有配置的密码/TOTP/访问/刷新能力，不导出 Cookie/sessionId/pending。密码与 New API 用户名保留1–8192原字符（含空白），备注60；支持原始legacy v2字段。真实 v1 浏览器迁移保留 `chatflows-checkin.accounts.v1` 原值作为回滚备份；v2成功清理行为不变。

导入整体校验后才取 structure→排序账号锁，按 live 身份重算重复匹配；1000账号/2MiB上限，任一非法不写。优先同站点已知上游ID，冲突ID不合并，其他用兼容用户名/local ID。skip 保持现有对象/重试/计划；replace 清 identity/session/mark/pending，保计划/重试；仅新增初始化计划。`Store.commitAccounts` FIFO durable rename 后才发布，保同ID引用；失败不发布或清pending，无swap-before-save fallback。POST/PUT/DELETE/site写与timezone重排共用structure锁；timezone不等待运行中账号锁。PUT用纯draft比较解密值，仅语义变化验证/重排，投影在本次exclusive释放后。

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

- **Sub2API**：登录和刷新使用 `/api/v1/auth/*`；登录答案使用可选 JSON `turnstile_token`。签到按探测到的 `legacy`、`v1`、`user`、`redeem` 路由族选择，分别为 `/api/checkin/*`、`/api/v1/check-in/*`、`/api/v1/user/checkin`、`/api/v1/redeem/checkin`。redeem 以 GET 查询布尔 `checked_in`、奖励 `reward` 及可选 `date` / `balance`，奖励大于零且未签到才可领取；POST 不带请求体，只提交一次，不重试不确定结果。日期仅采用有效上游日期，不推测重置时刻。
- **New API**：探测使用 `/api/status`，登录使用 `/api/user/login`，身份使用 `/api/user/self`；状态查询 `/api/user/checkin` 不传 `month`，由上游选择其当前月。标准签到使用 `POST /api/user/checkin`；登录、legacy 2FA、flow verify、标准签到分别可附加编码后的 `?turnstile=`。支持会话刷新端点 `/api/user/auth/refresh` 的部署会保存刷新 Cookie。

适配器的人机验证输入只有 `ctx.creds.turnstile`。在受保护 POST 构造边界捕获答案，调用可选 `ctx.rememberSecrets(answer)` 后立即清空输入，再以局部值构造 URL 或 JSON；成功、拒绝、401 和网络失败都不恢复旧答案。普通 GET 与会话刷新不消费答案。登录答案不可复用于 2FA 或签到；临时会话续接应保留 Cookie/待验证挑战并提供新的答案，不应为获得签到答案重新执行已成功的登录。

若 New API 密码登录返回 flow/legacy 两步验证，或 Sub2API 返回 `requires_2fa` 与 `temp_token`，即使当次已有 code/TOTP，也要在内联第二 POST 前保存 challenge。首个 OTP 拒绝后保留原临时 token；New API 登录消耗 A 后，第二 POST 要求新 B 时保留原 flow/Cookie；两者均保持原到期时间，续接不重跑 password login。有已保存 TOTP 时由适配器重算；无 seed 时需重新提供当前 code，不把 code 跨请求保存，New API 第二步 Turnstile 拒绝同时带 `needCode` 与 `needTurnstile`。账号对齐分支的 pending 读取不消费、到期即清；两适配器在认证成功 adopt 后优先调用 `clearPending()`，旧上下文没有该钩子时使用其原有破坏式 `takePending()` 清除已用 challenge。失败不执行成功清理。

上游 Turnstile 登录/签到拒绝映射为 `attention`，附带 `needTurnstile: true` 和 `turnstileKind: "login" | "checkin"`；Sub2API 的已验证接线仅用于登录，不猜测未发现的签到验证码字段。公共 `info.turnstileSiteKey` 来自上游公开 `turnstile_site_key`，非字符串返回空串；不含答案或上游私钥，也不代表 Cloudflare 授权当前面板 hostname。仅提供粘贴输入不能宣告真实验证窗口验收完成。

真实验证窗口可采用上游授权的面板域名、原站支持的回传握手，或已获用户批准的原站轻量扩展辅助；公开 key、粘贴输入或 synthetic widget 均不是实际验收证明。当前采用轻量 MV3 扩展：仅 `activeTab` + `scripting`、无 `host_permissions`，使用现有浏览器、不打包浏览器内核。面板和 normal 原站窗口分别要求一次真实工具栏批准；原站 `/login` 仅渲染扩展自己的组件/回调，通过执行脚本 IPC 交回绑定操作的新鲜答案，不读取账号、Cookie 或存储，也不触发原表单、原签到 callback 或自动 PoW/POST。

Web controller 的请求恰有九字段：`version,panelOrigin,pageNonce,requestNonce,accountId,action,kind,siteOrigin,siteKey`；保留精确 source/origin、document、账号/动作、nonce、公钥、120 秒绝对期限与消费后不可重放。`kind:checkin` 仅对 `https://runanytime.hxi.me` 的原操作 `checkin` / `checkin-once` 放行；Xingchi 签到及其他动作仍拒绝。取消只清验证意图，保留表单/已保存 ID；重试使用新 nonce、新答案，同一原操作续接而非重复创建或重新登录。

New API 的 `powEnabled` 与已识别 `powMode` 决定是否获取 `GET /api/user/pow/challenge?action=checkin`。服务端在原 CookieJar/用户会话上取得新 `challenge_id,prefix,difficulty`，用有界 worker 计算 `SHA-256(TextEncoder(prefix + 八位小写十六进制nonce))` 前导零位证明，再向唯一签到 POST 附加 `pow_challenge` / `pow_nonce` 和当次可选 `turnstile`。本地操作期限从 challenge GET 前开始，不捏造上游 TTL；每个挑战最多一次 POST。签到 callback 的 auth 失败不强制重登录或自动重跑挑战/POST；不确定结果只查状态，下一次显式操作另取新挑战。

`e2e/runanytime-checkin.spec.js` 的五个场景覆盖真实构建页面、面板 HTTP/Engine/适配器和真实有界 PoW worker，只有上游响应及扩展最终回传为 synthetic；独立 WebCrypto 校验实际 proof，断言初始请求、login A/checkin B、取消/新 C、Cookie 会话保持及临时操作零 Store.save/live/disk 变化。它们不证明已安装扩展或真实 Cloudflare 用户完成。安装版双批准测试另行验收；真实用户挑战与跨 IP/会话接受仍未验收。

适配器只将会话交给服务端内存和加密存储；前端和公共 API 不接收上游登录/刷新令牌或 Cookie。
