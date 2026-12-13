# Docker 部署、更新与数据保护

本项目只需要一个 Node.js 应用和持久数据卷，不需要外部数据库。两种部署方式共用 `gateway-data:/data`，保留默认 `127.0.0.1:21831` 和 `TZ_DEFAULT=Asia/Shanghai`。

## 拉取镜像部署

需要 Docker Engine 与 Docker Compose **2.24+**（支持可选 `env_file.required: false`）。在同一个部署目录保存 `docker-compose.yml`；可选创建 `.env`。默认应用镜像是 `ghcr.io/azurekiln2333/azurekiln-gateway-checkin:latest`。

**拉取模式以该镜像已成功发布且部署端有读取权限为前提。** 首次 GHCR 包的可见性由仓库维护者确认；发布工作流中的真实匿名拉取通过后，才可按公开镜像使用。遇到 `manifest unknown` 或 `denied`，先核对发布结果和包权限，不要把配置文件存在当作镜像已可拉取的证据。镜像发布前可使用下述源码构建模式。

```sh
docker compose pull
docker compose up -d
docker compose logs -f gateway-checkin
```

只有 `docker-compose.yml` 时，`docker compose up -d` 会按需拉取并启动应用和 Watchtower；显式 `pull` 可在创建容器前检查镜像可用性。打开 `http://127.0.0.1:21831`。应用以非 root 用户运行，状态与自动生成的加密密钥保存在 `/data`。

### 为拉取版安装人机验证扩展

扩展是在用户现有 Chrome/Chromium 中运行的独立 MV3 源码，不在 Docker 镜像内。使用与运行镜像相同 OCI revision 的 GitHub 源码归档，避免面板与扩展协议版本不匹配。以下 PowerShell 步骤适用于默认容器名；若配置了 `GATEWAY_CONTAINER_NAME`，将 `$container` 改成实际名称：

```powershell
$container = 'gateway-checkin'
$imageId = docker inspect $container --format '{{.Image}}'
if ($LASTEXITCODE -ne 0 -or !$imageId) { throw '无法读取运行容器的镜像 ID。' }
$revision = docker image inspect $imageId --format '{{ index .Config.Labels "org.opencontainers.image.revision" }}'
if ($LASTEXITCODE -ne 0 -or $revision -notmatch '\A[0-9a-f]{40}\z') { throw '镜像未提供有效的源代码 revision。' }
$zip = Join-Path $PWD "gateway-checkin-$revision.zip"
$destination = Join-Path $PWD "gateway-checkin-$revision"
Invoke-WebRequest -Uri "https://github.com/azurekiln2333/azurekiln-gateway-checkin/archive/$revision.zip" -OutFile $zip
Expand-Archive -Path $zip -DestinationPath $destination -Force
$source = Get-ChildItem -LiteralPath $destination -Directory |
  Where-Object { Test-Path (Join-Path $_.FullName 'browser-extension\manifest.json') } |
  Select-Object -First 1
if (!$source) { throw '匹配的源码归档中没有浏览器扩展目录。' }
$extension = Join-Path $source.FullName 'browser-extension'
Write-Output "Chrome 的 Load unpacked 目录：$extension"
Write-Output "扩展说明：$(Join-Path $extension 'README.md')"
```

在 Chrome/Chromium 打开 `chrome://extensions`，启用 Developer mode，再将输出目录用于 **Load unpacked**。然后按该目录的 `README.md`，分别在面板 tab 和上游 `/login` tab 点击扩展并明确批准。若选择 GitHub Release ZIP，只使用其发布信息明确匹配同一 revision 的源码包；不假定已有 tag、Release 或公开 CI artifact。

## 源码构建部署

在完整源码目录运行，不能单独使用 override：

```sh
docker compose -f docker-compose.yml -f docker-compose.build.yml up -d --build
```

默认构建 `gateway-checkin:local`，`pull_policy: build` 使用本目录的 `Dockerfile`。应用更新标签固定为 `false`，Watchtower 带 `auto-update` profile，默认不会启动；不要添加 `--profile auto-update` 或设置 `COMPOSE_PROFILES=auto-update` 来部署构建版。重建与运行时都继续挂载原来的 `gateway-data:/data`，不会切换为新的宿主机绑定目录。

从拉取版切换时，已运行的 Watchtower 不会因增加 profile 自动退出，先停止它，再执行双文件命令：

```sh
docker compose stop watchtower
docker compose -f docker-compose.yml -f docker-compose.build.yml up -d --build
```

只有前端构建阶段安装 npm 开发依赖；最终应用镜像不复制 `node_modules`、Playwright 或浏览器内核。人机验证辅助扩展使用用户已安装的浏览器，不向服务器镜像引入 Chromium/Electron。

## 可选 .env 与覆盖项

Compose 从部署目录的 `.env` 或 shell 读取插值；应用另外通过可选 `env_file` 接收运行配置。没有 `.env` 时仍使用默认值。`.env` 包含部署秘密，限制文件访问权限，不提交仓库、不粘贴到公开日志。不要公开 `docker compose config` 的展开结果。

复制仓库中的 `.env.example` 为部署目录的 `.env`，填写自己的管理密码或下节的 SSO 配置及域名；不要提交 `.env`。也可自行创建，例如：

```dotenv
# 替换占位值后使用；不是可直接使用的生产密码。
ADMIN_PASSWORD=replace-with-your-own-strong-password
ALLOWED_HOSTS=checkin.example.com
GATEWAY_BIND_HOST=127.0.0.1
GATEWAY_PORT=21831
```

### 宝塔 / Nginx 反向代理

同机反代的目标地址填写 `http://127.0.0.1:21831`，发送域名填写浏览器访问的域名，例如 `checkin.example.com`。在已有代理 `location` 中保留外部 Host：

```nginx
proxy_pass http://127.0.0.1:21831;
proxy_set_header Host $http_host;
proxy_set_header X-Real-IP $remote_addr;
proxy_set_header X-Forwarded-Proto $scheme;
```

若配置已有 `proxy_set_header Host`，替换该行，避免重复。保存后重载 Nginx。`ORIGIN_FORBIDDEN` 表示浏览器的 Origin 与后端收到的 Host 不一致；`ALLOWED_HOSTS` 不会跳过这项检查。`ALLOWED_HOSTS` 只填主机名，不带 `https://`、路径或斜杠。对外访问使用 HTTPS，并设置管理密码或完整启用 OIDC。

## OIDC 单点登录与多用户

### 从后台启用 SSO

1. **以管理员身份登录**。新部署先在私有 `.env` 中设置 `ADMIN_PASSWORD`，重建应用容器后用密码登录，无需先设置 `OIDC_ENABLED=true`。已有 OIDC 部署可直接用 SSO 管理员登录。两者默认都进入原有工作区（`legacy`）；若已切换到其他工作区，先切回 `legacy`，再打开“设置 → SSO 设置”。
2. **登记回调地址**。在 OIDC 提供方创建机密客户端，启用授权码流程和 **S256 PKCE**，令牌端点认证使用 `client_secret_basic`。Public URL 填面板的外部 HTTPS 地址。去掉末尾斜杠，再加 `/api/auth/oidc/callback`，把完整地址登记到提供方。例如面板地址为 `https://checkin.azurekiln.cn` 时，回调地址为：

   ```text
   https://checkin.azurekiln.cn/api/auth/oidc/callback
   ```

3. **配置登录和管理员**。Issuer 填提供方发现文档中的 HTTPS `issuer`，不是面板地址。填写 Client ID、Client Secret、Scope 和提供方名称，选择访问模式，按下文配置管理员 Subjects 或角色规则。已有密钥时留空保留原值；修改 Issuer 或 Client ID 必须重填密钥。
4. **保留密码登录，启用 SSO**。勾选“启用 SSO”，点击“保存 SSO”。若仍在登录状态，先退出。从登录页选择对应的提供方，完成 SSO 管理员登录，确认当前工作区为 `legacy`。
5. **可选：只使用 SSO**。用当前配置完成上一步登录后，重新打开“SSO 设置”，单独取消“启用密码登录”并保存。密码登录或旧配置下的 SSO 会话不能关闭密码。修改信任配置后，须先保存，再用新配置重新登录验证。

每次保存至少保留一种登录方式。仅使用 SSO 时，可直接修改提供方名称。要停用 SSO 或修改地址、客户端凭据、Scope、访问模式或管理员规则，先确认服务器已设置 `ADMIN_PASSWORD`，单独启用密码登录并保存。验证密码可以登录后，再修改上述配置。

仅当 `ADMIN_PASSWORD` 为空、环境未启用 OIDC 且数据目录中没有 `sso-settings.json` 时，服务才以本机匿名模式启动。匿名用户、普通用户和不在 `legacy` 的 SSO 管理员无权读写全局配置。只有已登录且 `GET /api/state` 返回 `meta.canManageSso === true` 时才显示入口。详见 [SSO 设置接口](api.md#全局-sso-设置)。

### 通过环境变量初始化

在首次后台保存前，应用读取环境中的 SSO 配置。`OIDC_ENABLED=false` 时保留已配置的密码登录。启用 OIDC 后，已设置 `ADMIN_PASSWORD` 时可选择密码或 SSO 登录；留空时只能通过 SSO 登录。启用的 SSO 配置不完整会阻止启动，不会退回匿名访问。

`PUBLIC_URL` 决定固定回调地址和安全 Cookie，不从反代头推导。`OIDC_ISSUER` 填提供方的地址。将示例中的域名、客户端 ID、密钥与管理员 subject 替换成自己的配置：

```dotenv
PUBLIC_URL=https://checkin.azurekiln.cn
ALLOWED_HOSTS=checkin.azurekiln.cn
OIDC_ENABLED=true
AUTH_MODE=multiuser
OIDC_ISSUER=https://login.example.com
OIDC_CLIENT_ID=replace-with-provider-client-id
OIDC_CLIENT_SECRET='replace-with-provider-client-secret'
OIDC_SCOPE='openid profile email roles'
OIDC_PROVIDER_NAME=AzureKiln
OIDC_ADMIN_SUBJECTS=replace-with-exact-admin-sub
```

### 访问模式与管理员授权

后台“访问模式”对应环境变量 `AUTH_MODE`。`AUTH_MODE=admin-only` 仅允许配置的管理员通过 SSO 登录；`AUTH_MODE=multiuser` 允许普通用户通过 SSO 进入独立工作区。两种模式均支持密码登录。密码管理员只能访问 `legacy` 的工作区数据，但可管理全局 SSO 设置。SSO 管理员可切换和管理所有用户工作区及 `legacy`；普通用户只管理自己的站点、账号、凭证、设置、通知、动态及定时任务。首次 SSO 登录不会接管原有数据。

满足以下任一规则即可获得 SSO 管理员权限。多个值用逗号分隔：

- **管理员 Subjects**（`OIDC_ADMIN_SUBJECTS`）：当前 issuer 下精确的 `sub`。邮箱、昵称和用户名不能代替 `sub`。
- **管理员角色声明 / 管理员角色值**（`OIDC_ADMIN_ROLE_CLAIM` / `OIDC_ADMIN_ROLE_VALUES`）：已验证签名的 ID Token 中的声明名和允许值。仅设置显示资料或 UserInfo 角色不授予权限。

使用 `azurekiln-oauth2` 的管理员角色授权时，按下表填写。授权范围 `roles` 决定签名 ID Token 是否包含 `role` 和 `isAdmin` 声明。

| 位置 | 配置项 | 填写内容 |
| --- | --- | --- |
| AzureKiln OAuth2 客户端 | Scopes | `openid, profile, email, roles`，用逗号分隔或每行一项 |
| 签到面板 → SSO 设置 | Scope | `openid profile email roles`，用空格分隔 |
| 签到面板 → SSO 设置 | 管理员角色声明 | `role` |
| 签到面板 → SSO 设置 | 管理员角色值 | `admin` |

使用环境变量初始化时，对应设置为 `OIDC_SCOPE='openid profile email roles'`、`OIDC_ADMIN_ROLE_CLAIM=role` 和 `OIDC_ADMIN_ROLE_VALUES=admin`。也可只按精确的 `sub` 授权。若提供方不支持 `roles`，仅按 `sub` 授权时可使用 `OIDC_SCOPE='openid profile email'`。`admin-only` 模式至少需要一项有效管理员策略。

### 配置优先级与恢复

后台将全局配置保存到 `DATA_DIR/sso-settings.json`（默认 `data/sso-settings.json`，Compose 容器内为 `/data/sso-settings.json`）。`SecretBox` 使用应用现有密钥加密 Client Secret，后台不回显。文件中的 SSO 设置和密码登录开关优先于环境中的初始化配置；修改 `.env` 中的 `OIDC_*`、`PUBLIC_URL` 或 `AUTH_MODE` 不会覆盖已保存的设置。`ADMIN_PASSWORD`、`AUTH_SESSION_TTL_MS` 和 `AUTH_TRANSACTION_TTL_MS` 仍由环境提供。

只要文件存在，启动时就会加载它，即使环境中没有管理密码且 `OIDC_ENABLED=false`。仅设置 `ADMIN_PASSWORD` 不会重新打开已关闭的密码入口；移除 `ADMIN_PASSWORD` 则会使密码登录不可用。若因此没有可用的登录方式，或文件无法解析、密钥无法解密，服务会停止启动，不会退回匿名模式。

**管理员无法登录时**：

1. 停止应用，备份持久卷和私有 `.env`。将卷内的 `sso-settings.json` 移到安全位置备份，保留原数据、工作区注册表和加密密钥。
2. 在 `.env` 中设置强 `ADMIN_PASSWORD`，设 `OIDC_ENABLED=false`，并移除或更正已失效的 `OIDC_*`、`PUBLIC_URL` 和 `AUTH_MODE` 初始化配置。
3. 使用原 Compose 项目名和数据卷重建应用容器。用密码登录 `legacy`，重新配置并验证 SSO，再决定是否关闭密码入口。

Compose 将环境配置传入应用容器；源码构建 override 继承同一配置。修改 `.env` 后重建应用容器：

```sh
docker compose up -d --force-recreate gateway-checkin
```

源码构建部署继续使用前述两个 `-f` 参数。保留原 `gateway-data:/data`、Compose 项目名和加密密钥；工作区注册表及所有用户数据都保存在该持久卷中。服务重启后恢复各用户已启用的定时任务，无需保持浏览器登录。登录会话保存在服务端内存，重启后重新登录。Client Secret 仅在可信的 HTTPS 后台或私有 `.env` 中填写，不写入公开日志；`.env` 中包含字面 `$` 的值用单引号包裹。

## 环境变量

| 变量 | 默认值 | 用途 |
| --- | --- | --- |
| `GATEWAY_IMAGE` | `ghcr.io/azurekiln2333/azurekiln-gateway-checkin:latest` | 拉取版镜像；可改为已发布的固定 tag 或 digest |
| `GATEWAY_BUILD_IMAGE` | `gateway-checkin:local` | 构建版镜像名 |
| `GATEWAY_CONTAINER_NAME` | `gateway-checkin` | 应用容器名；同一 Docker 主机的实例需不同名称 |
| `GATEWAY_BIND_HOST` | `127.0.0.1` | 宿主机绑定地址 |
| `GATEWAY_PORT` | `21831` | 宿主机端口 |
| `PORT` | `8765` | 容器监听端口；端口映射目标与健康检查同步跟随 |
| `GATEWAY_RESTART` | `unless-stopped` | 应用重启策略 |
| `TZ_DEFAULT` | `Asia/Shanghai` | 新数据默认时区；已有数据仍用面板中保存的时区 |
| `ADMIN_PASSWORD` | 空 | `legacy` 管理密码；留空无法启用密码登录，设置后仍受后台密码开关控制 |
| `ALLOWED_HOSTS` | 空 | 服务端允许的额外 Host，逗号分隔；不能代替登录校验 |
| `APP_SECRET` | 空 | 可选 Base64 编码 32 字节加密密钥；已有部署不要随意更换 |
| `PUBLIC_URL` | 空 | OIDC 面板外部 HTTPS origin，决定固定回调与 Cookie |
| `OIDC_ENABLED` | `false` | 初始化 OIDC 登录开关；后台保存后以 `sso-settings.json` 为准 |
| `AUTH_MODE` | `admin-only` | `admin-only` 只接纳 SSO 管理员；`multiuser` 接纳独立工作区用户 |
| `OIDC_ISSUER` | 空 | 提供方的精确 HTTPS issuer |
| `OIDC_CLIENT_ID` / `OIDC_CLIENT_SECRET` | 空 | 提供方登记的机密客户端凭据 |
| `OIDC_SCOPE` | `openid profile email roles` | 授权范围；角色映射需要提供方签发对应角色声明 |
| `OIDC_PROVIDER_NAME` | `SSO` | 登录按钮显示名称 |
| `OIDC_ADMIN_SUBJECTS` | 空 | 当前 issuer 下的精确管理员 subject，逗号分隔 |
| `OIDC_ADMIN_ROLE_CLAIM` / `OIDC_ADMIN_ROLE_VALUES` | 空 | 明确的已签名 ID Token 管理员声明映射；允许值逗号分隔 |
| `AUTH_SESSION_TTL_MS` | `43200000` | 面板登录会话有效期，毫秒，默认 12 小时 |
| `AUTH_TRANSACTION_TTL_MS` | `600000` | 单次 OIDC 登录事务有效期，毫秒，默认 10 分钟 |
| `GATEWAY_AUTO_UPDATE` | `true` | 拉取版应用是否允许自动更新；构建版固定 `false` |
| `GATEWAY_WATCHTOWER_SCOPE` | `azurekiln-gateway-checkin` | 本应用与其 Watchtower 共用的独立 scope |
| `WATCHTOWER_IMAGE` | `nickfedor/watchtower:1.23.2` | 固定版本的自动更新器 |
| `WATCHTOWER_RESTART` | `unless-stopped` | 更新器重启策略 |
| `WATCHTOWER_POLL_INTERVAL` | `600` | 更新检查间隔，秒 |
| `WATCHTOWER_CLEANUP` | `true` | 更新后清理旧镜像 |
| `DOCKER_SOCKET` | `/var/run/docker.sock` | Docker socket 的宿主机路径 |

容器 `HOST=0.0.0.0`、`DATA_DIR=/data` 由配置固定，避免端口不可达或数据写出持久卷。`RENEW_AHEAD_MINUTES`、`RENEW_INTERVAL_MINUTES`、`REQUEST_TIMEOUT_MS` 可放入 `.env`，保留服务端原有范围与默认值。多实例使用不同的 Compose 项目名、容器名、端口和 `GATEWAY_WATCHTOWER_SCOPE`；升级已有部署时不要改变项目名，否则 Compose 会选择另一套项目数据卷。

## Watchtower 范围与固定版本

`WATCHTOWER_LABEL_ENABLE` 在配置中固定为 `true`；只有应用带启用标签，更新器自身标签固定为 `false`。应用和更新器共用独立 scope，同时限定标签与 scope，避免管理主机上其他项目的容器。不要给无关容器使用本项目相同的 scope 与启用标签。

Watchtower 需要访问 Docker socket，拥有较高主机权限，只在可信主机运行，不公开 Docker API。它会拉取新镜像并重建应用容器；提前备份持久卷。设 `GATEWAY_AUTO_UPDATE=false` 后重建应用可停止其自动更新资格，或用 `docker compose stop watchtower` 停止更新器。手动更新：

```sh
docker compose pull gateway-checkin
docker compose up -d gateway-checkin
```

固定已发布镜像时在 `.env` 设置 `GATEWAY_IMAGE=ghcr.io/azurekiln2333/azurekiln-gateway-checkin@sha256:<实际digest>`，并设 `GATEWAY_AUTO_UPDATE=false`。使用真实发布记录里的 digest，不要照抄占位值。

所参考的维护者正式版本是 [Watchtower v1.23.2](https://github.com/nicholas-fedor/watchtower/releases/tag/v1.23.2)（非预发布，2026-10-22 发布）。[维护者 Docker Hub tag 元数据](https://hub.docker.com/v2/repositories/nickfedor/watchtower/tags/1.23.2)确认该 tag 为 active，并提供 Linux amd64/arm64 等镜像；这不是对 Gateway 镜像发布状态的声明。

## HTTPS 与远程访问

默认绑定回环供本机浏览器或宿主机反向代理访问。远程访问先设置管理密码或完整启用 OIDC，再在可信反向代理上提供 HTTPS 和正确 Host，按环境配置 `ALLOWED_HOSTS`。只有明确需要时才改 `GATEWAY_BIND_HOST`；不要把未配置登录方式的面板、Docker socket 或 `/data` 对外公开。适配器对上游 HTTPS 的证书校验保持开启。

## 升级、备份与停止

已有部署继续在**原目录、原 Compose 项目名**下操作，保留 `gateway-data` 命名卷和 `/data`，不要更换为 `./data` 等空目录。备份时先停止应用，避免读取写到一半的状态；按运行环境的 Docker 卷备份流程完整保存该卷，包括原有 `state.json`、`secret.key`、已保存的 `sso-settings.json`、工作区注册表和全部用户工作区，再备份私有 `.env`。设置了 `APP_SECRET` 时也需安全保存同一密钥。恢复必须同时使用匹配的状态、注册表与密钥。

```sh
docker compose stop gateway-checkin
# 由部署管理员备份本项目的 gateway-data 命名卷和私有 .env。
docker compose up -d
```

构建版使用同样的双 `-f` 参数停止或重启。`docker compose down` 停止并移除服务但保留命名卷；**不要加 `-v`**，它会删除账号状态和加密密钥。自动更新或手动重建均不应删除该卷。
