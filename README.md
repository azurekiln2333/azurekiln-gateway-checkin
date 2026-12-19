# 网关签到

一个本地运行的多账号网关签到面板：Node.js 后端负责站点通信、凭证加密、自动续期和定时任务，Vue 3 前端负责管理界面。后端只使用 Node.js 内置模块，运行时不需要 npm 依赖；前端构建使用 Vite。

## 功能和数据层级

项目只有两个网关：

- **Sub2API**：一个网关下可以添加多个站点；每个站点保存自己的地址和探测到的站点信息。
- **New API**：一个网关下可以添加多个站点；每个站点独立保存会话和账号。

固定层级是 **网关 → 站点 → 账号**：

- 站点只属于一个网关，`site.gateway` 只能是 `sub2api` 或 `newapi`。
- 账号通过 `siteId` 挂在一个站点下面，不能跨站点复用会话、Cookie 或令牌。
- 左侧导航先按两个网关分组，再列出该网关下的站点；账号卡片只显示在所属站点中。
- 每个账号可以查询状态、手动签到、重新登录、立即续期、启用或停用，并可加入每日定时签到和批量签到。

站点检测支持自动识别，也可以直接选择网关。检测结果写入站点的 `info`，不会新增第三种网关；站点名称只是显示名称，不是网关类型。

## 凭证方式

### Sub2API

- **账号密码**：填写邮箱和密码；如果站点要求两步验证，可保存 Base32 2FA 密钥以自动生成验证码，也可以在需要时输入一次性验证码。
- **令牌**：填写 Access Token；填写 Refresh Token 后可以在 Access Token 快到期时自动续期。Refresh Token 轮换后会立即保存新的令牌。
- **Telegram 授权（ChatflowsAI 等支持 Telegram 登录的分支站点）**：在「令牌」页点击「打开 Telegram 授权」，在新标签页完成授权后粘贴返回的完整地址（含 `tgAuthResult=...`），服务端直接向上游 `/api/v1/auth/telegram/login` 换取面板专属 Access / Refresh Token 并自动续期；粘贴的授权回调仅一次性使用，不落盘、不回显。

### New API

- **账号密码**：填写用户名和密码。支持普通密码登录，也支持站点通过 `/api/user/login/encryption-key` 提供的加密密码登录；两步验证和 Turnstile 等无法自动完成的挑战会显示为需要处理。
- **令牌**：填写系统访问令牌和用户 ID。令牌不会由本地服务自动刷新；失效后需要更新令牌，或改用账号密码方式。

密码、2FA 密钥、Access Token、Refresh Token 和 Cookie 都只会提交到本地服务端并加密保存，接口只返回 `has` 布尔值，不返回明文秘密。

## 自动续期和自动重新登录

每个账号的操作在服务端按账号串行化，避免并发使用轮换中的 Refresh Token。

1. 查询状态、签到等需要认证的操作开始前，服务检查当前会话是否存在以及是否接近过期。
2. 如果适配器支持续期，先使用 Refresh Token 或 New API 刷新 Cookie 续期。
3. 续期返回认证失败时，若账号保存了用户名和密码，则清除旧会话并重新登录；登录成功后再继续当前操作。
4. 网络错误、限流或其他临时错误不会重复提交不确定的签到请求；服务会先重新查询状态确认结果。
5. 后台每 `RENEW_INTERVAL_MINUTES` 分钟扫描启用的账号，在会话即将过期或账号缺少会话时执行续期。需要人工处理的账号在短时间内不会被反复请求。

自动续期能力由账号实际保存的凭证决定，面板中的会话状态会显示 `autoRenew` 对应的续期或密码兜底方式。

## 每个账号定时签到

编辑账号时可以开启每日签到，设置 `HH:MM` 时间和 0–120 分钟的随机延后。所有账号使用“设置”中的 IANA 时区，默认是 `Asia/Shanghai`。服务启动时会为启用定时的账号计算下一次运行时间；停机错过的任务会在启动后重新安排。签到失败会按 5、15、45 分钟间隔重试，之后进入下一天的计划。

## 本地运行

要求 Node.js `>=22.12`。在项目根目录执行：

```powershell
npm ci
npm run build
npm start
```

也可以直接运行 Windows 启动脚本 `start.cmd`（它启动已构建的 `server/index.js`）。浏览器打开 `http://127.0.0.1:8765`。开发前端可使用 `npm run dev:web`，Vite 会把 `/api` 代理到本地后端。

首次启动会创建 `DATA_DIR`、加密密钥和状态文件。若只启动后端而没有 `web/dist`，首页会提示先执行 `npm run build`。

## Docker

### 拉取镜像与自动更新

需要 Docker Compose 2.24+。默认配置使用 `ghcr.io/azurekiln2333/azurekiln-gateway-checkin:latest`，同时启动限定本项目 scope、只更新带启用标签应用的 Watchtower；更新器自身不自动更新。

**首次使用拉取版前，先确认该镜像已发布且有读取权限；维护者的真实匿名拉取验证通过后才能按公开镜像使用。** 配置文件已就绪不代表 GHCR 包已公开；发布前可用下述源码构建方式。

Docker 镜像只包含面板服务，不包含浏览器扩展。首次部署需要扩展时，从与运行镜像 revision 匹配的 GitHub 源码归档取得扩展并加载；步骤见[部署文档](docs/deploy.md)。随后按 `browser-extension/README.md` 完成面板 tab 与上游 `/login` tab 的两次明确授权。

```powershell
docker compose pull
docker compose up -d
```

### 从源码构建

在完整源码目录叠加构建配置：

```powershell
docker compose -f docker-compose.yml -f docker-compose.build.yml up -d --build
```

构建版使用 `gateway-checkin:local`，应用的自动更新标签固定关闭，Watchtower 的 `auto-update` profile 默认不启用。从已运行的拉取版切换时先运行 `docker compose stop watchtower`，再执行双文件构建命令。

两种方式都保留 `127.0.0.1:21831` 默认映射、非 root 用户、`gateway-data:/data` 命名卷和 `TZ_DEFAULT=Asia/Shanghai`。可选 `.env` 可设置镜像、端口、更新 scope/间隔、`ADMIN_PASSWORD` 与 `ALLOWED_HOSTS`；对外访问前设置管理密码并配置 HTTPS。不要提交真实密钥，不要改变已有部署的 Compose 项目名或删除数据卷。

停止拉取版使用 `docker compose down`；构建版追加同样的双 `-f` 参数。**不要使用 `down -v`。** 完整配置、限定范围的自动更新、固定版本、备份与恢复见 [Docker 部署文档](docs/deploy.md)。

## 环境变量

| 变量 | 默认值 | 说明 |
| --- | --- | --- |
| `HOST` | `127.0.0.1` | 监听地址；Docker 默认覆盖为 `0.0.0.0`。 |
| `PORT` | `8765` | 监听端口；也支持启动参数 `--port` 或 `--port=PORT`。 |
| `DATA_DIR` | 项目根目录下的 `data/` | `state.json` 和自动生成的 `secret.key` 所在目录。 |
| `ADMIN_PASSWORD` | 空 | 设置后启用面板管理密码和 HttpOnly 会话 Cookie；为空时只接受回环或 `ALLOWED_HOSTS` 中的 Host。 |
| `ALLOWED_HOSTS` | 空 | 逗号分隔的 Host 名称；未设置管理密码时用于额外允许访问的 Host。 |
| `APP_SECRET` | 空 | Base64 编码的 32 字节 AES-256-GCM 密钥；不设置时从 `DATA_DIR/secret.key` 读取或首次启动生成。 |
| `TZ_DEFAULT` | `Asia/Shanghai` | 新数据的默认 IANA 时区。 |
| `RENEW_AHEAD_MINUTES` | `30` | 会话预计到期前多少分钟开始续期。 |
| `RENEW_INTERVAL_MINUTES` | `10` | 后台自动续期扫描间隔。 |

服务还支持 `REQUEST_TIMEOUT_MS`（默认 `20000`）控制上游请求超时。

## 数据和加密

`DATA_DIR/state.json` 保存网关、站点、账号的非秘密元数据、签到状态、历史和计划。秘密字段不会以明文写入：服务使用 AES-256-GCM 加密密码、2FA 密钥、令牌和 Cookie。未提供 `APP_SECRET` 时，首次启动生成 32 字节随机密钥并以受限权限写入 `DATA_DIR/secret.key`；使用 Docker 时请持久化整个 `/data` 卷。丢失密钥会导致已保存的秘密无法解密。

写状态文件采用临时文件加原子替换。API 和活动记录不会返回或记录秘密；上游 HTTPS 保持证书校验，拒绝跟随重定向。

## 文件和接口

- `server/`：Node.js HTTP 服务、状态存储、加密、调度器和两个网关适配器。
- `web/`：Vue 3 源码；Vite 构建到 `web/dist`，由 Node 服务提供首页和静态资源。
- `test/`：Node 内置 `node:test` 测试，使用假上游响应，不向真实账号签到。
- `docs/api.md`：与 `server/index.js`、`server/engine.js` 当前实现对应的本地 API 契约。
- `docs/development.md`：Node/Vue 开发约定和 GitHub Actions CI 说明。

## 验证

构建、测试、分析和打包只在 GitHub-hosted Actions 执行。本机遵守仓库规则，不运行 `npm ci`、构建或测试。CI 在 Ubuntu 和 Windows 上运行 `npm test` 和 `npm run build`，并额外构建 Docker 镜像、检查容器中的 `/api/health`、首页和 `/data` 权限。
