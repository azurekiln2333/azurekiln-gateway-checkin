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

复制仓库中的 `.env.example` 为部署目录的 `.env`，填写自己的管理密码和域名；不要提交 `.env`。也可自行创建，例如：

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

若配置已有 `proxy_set_header Host`，替换该行，避免重复。保存后重载 Nginx。`ORIGIN_FORBIDDEN` 表示浏览器的 Origin 与后端收到的 Host 不一致；`ALLOWED_HOSTS` 不会跳过这项检查。使用 HTTPS 对外访问，并设置管理密码。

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
| `ADMIN_PASSWORD` | 空 | 面板管理密码；对外提供服务前必须设置 |
| `ALLOWED_HOSTS` | 空 | 服务端允许的额外 Host，逗号分隔；不能代替管理密码 |
| `APP_SECRET` | 空 | 可选 Base64 编码 32 字节加密密钥；已有部署不要随意更换 |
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

默认绑定回环供本机浏览器或宿主机反向代理访问。远程访问先设置 `ADMIN_PASSWORD`，再在可信反向代理上提供 HTTPS 和正确 Host，按环境配置 `ALLOWED_HOSTS`。只有明确需要时才改 `GATEWAY_BIND_HOST`；不要把未设管理密码的面板、Docker socket 或 `/data` 对外公开。适配器对上游 HTTPS 的证书校验保持开启。

## 升级、备份与停止

已有部署继续在**原目录、原 Compose 项目名**下操作，保留 `gateway-data` 命名卷和 `/data`，不要更换为 `./data` 等空目录。备份时先停止应用，避免读取写到一半的状态；按运行环境的 Docker 卷备份流程完整保存该卷内的 `state.json` 与 `secret.key`，以及私有 `.env`。设置了 `APP_SECRET` 时也需安全保存同一密钥。恢复必须同时使用匹配的状态和密钥。

```sh
docker compose stop gateway-checkin
# 由部署管理员备份本项目的 gateway-data 命名卷和私有 .env。
docker compose up -d
```

构建版使用同样的双 `-f` 参数停止或重启。`docker compose down` 停止并移除服务但保留命名卷；**不要加 `-v`**，它会删除账号状态和加密密钥。自动更新或手动重建均不应删除该卷。
