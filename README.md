# 网关签到（Gateway Check-in）

**简体中文** · [繁體中文](docs/README.zh-TW.md) · [English](docs/README.en.md)

一个轻量、可自托管的多站点多账号自动签到网关面板。后端仅使用 Node.js 内置模块（零第三方运行时依赖），前端使用 Vue 3 + Vite；支持单机部署与多节点数据同步灾备，无需外置数据库。

---

## 核心特性

- **双网关统一管理**：完整支持 **Sub2API** 与 **New API** 两大网关家族，采用固定的 **网关 → 站点 → 账号** 层级，不同站点的地址、会话与凭据严格隔离。
- **自动协议识别**：支持自动检测站点网关类型、签到路由族（Sub2API `legacy` / `v1` / `user` / `redeem`；New API 标准签到 / 登录即签到 / PoW / 加密密码登录）与公开登录能力。
- **多样化凭证与自动续期**：
  - **Sub2API**：支持账号密码 + 2FA（Base32 TOTP）、Access / Refresh Token 轮换自动续期，以及面板发起的 **Telegram OAuth 授权换令牌**（仅需授权并粘贴回调地址，服务端直接换取专属令牌对并支持自动续期）。
  - **New API**：支持用户名密码（含加密登录与 2FA）及系统访问令牌 + 用户 ID，支持刷新 Cookie 自动续期。
- **灵活排程与视图**：每个账号可独立配置每日定时签到、随机延后与失败重试（5 / 15 / 45 分钟）；支持**卡片 / 列表**双视图切换、30 天签到日历与完整操作时间线。
- **多机同步与核心机治理**：每个节点各自独立保存本地 `state.json` 与加密密钥 `secret.key`；任意节点改动即时双向同步到所有绑定节点，支持在线心跳、断线重连自动补齐，并可指定一台作为**签到核心机**统一发起定时与手动签到，其余节点作为实时灾备。
- **消息通知**：支持 **Webhook**、**Telegram Bot** 与 **Bark** 渠道，支持签到失败提醒、需人工处理提醒及每日定时汇总。
- **面板访问控制**：支持管理密码登录与 **OIDC / SSO** 登录（`admin-only` 仅管理员模式 / `multiuser` 多用户独立工作区模式）。
- **轻量人机验证辅助扩展**：提供无内嵌浏览器的轻量 MV3 扩展源码（支持 **Chrome / Chromium** 与 **Firefox 128+**），通过两次显式工具栏批准完成单次 Turnstile 验证续接。

---

## 快速开始（Docker 推荐）

需要 Docker Engine 与 Docker Compose **2.24+**。默认镜像基于精简 Alpine + Node.js 运行时（约 74 MiB），非 root 用户运行，无需外部数据库。

### 方式一：仅拉取部署文件（推荐，最省事）

仓库维护了只包含 `docker-compose.yaml` 与 `.env.example` 的独立 `deploy` 分支，并与 `main` 自动保持同步：

```bash
git clone -b deploy --single-branch https://github.com/azurekiln2333/azurekiln-gateway-checkin.git gateway-checkin
cd gateway-checkin
cp .env.example .env
# 按需编辑 .env（例如设置 ADMIN_PASSWORD 和 GATEWAY_PORT）
docker compose up -d
```

启动后访问 `http://127.0.0.1:21831`。需要更新镜像时运行：

```bash
docker compose pull && docker compose up -d
```

### 方式二：完整源码目录（支持本地构建）

拉取官方镜像与本地源码构建已合并在同一个 [docker-compose.yaml](docker-compose.yaml) 中：

- **默认拉取官方镜像**：直接运行 `docker compose up -d`。
- **切换本地源码构建**：在 [docker-compose.yaml](docker-compose.yaml) 中注释默认的 `GATEWAY_IMAGE` 行，取消下方「方式二：本地源码构建」的 5 行注释后运行：

```bash
docker compose up -d --build
```

> 升级或重建时请保留原有 Compose 项目名与 `gateway-data` 命名卷；**切勿执行 `docker compose down -v`**，以免清除已保存的账号状态与加密密钥。

### 方式三：本机 Node.js 直接运行

要求 Node.js `>= 22.12`：

```bash
npm ci
npm run build
npm start
```

Windows 环境也可在构建完成后直接运行 `start.cmd`。默认监听 `http://127.0.0.1:8765`。

---

## 常用环境变量

复制 [.env.example](.env.example) 为 `.env` 即可直接使用，未启用的高级项均已默认注释：

| 变量 | 默认值 | 说明 |
| --- | --- | --- |
| `ADMIN_PASSWORD` | 空 | 面板管理密码；留空时仅允许本机回环地址访问，公网暴露前请设置强密码 |
| `GATEWAY_BIND_HOST` | `127.0.0.1` | 宿主机监听地址；同机反向代理保持 `127.0.0.1`，直连可改 `0.0.0.0` |
| `GATEWAY_PORT` | `21831` | 宿主机对外映射端口 |
| `PORT` | `8765` | 容器/服务内部监听端口 |
| `TZ_DEFAULT` | `Asia/Shanghai` | 默认 IANA 时区（影响每日定时签到与通知汇总） |
| `GATEWAY_IMAGE` | `ghcr.io/azurekiln2333/azurekiln-gateway-checkin:latest` | Docker 镜像地址，可按需固定为特定 tag 或 digest |
| `ALLOWED_HOSTS` | 空 | 无密码模式下额外允许访问的主机名（仅主机名，逗号分隔） |
| `APP_SECRET` | 空 | 自定义 32 字节 Base64 加密密钥；留空会自动生成并持久化到 `DATA_DIR/secret.key` |
| `PUBLIC_URL` / `OIDC_*` | 关闭 | 可选 OIDC / SSO 面板登录配置，详见部署文档 |
| `CLUSTER_*` | 关闭 | 可选多机同步初始参数，也可在面板「设置 → 多机同步」在线配置 |

---

## 数据安全与隐私边界

- **本地静态加密**：账号密码、TOTP 密钥、Access/Refresh Token、Cookie 及通知渠道密钥均使用 **AES-256-GCM** 加密后原子写入 `DATA_DIR/state.json`，普通接口仅返回布尔存在标志，不回显明文。
- **一次性输入不落盘**：Telegram OAuth 回调地址、人机验证答案和一次性 2FA 验证码仅在单次操作内存中生效，写入状态或日志前自动脱敏并销毁。
- **多机同步加固**：内部同步接口默认关闭；启用后强制使用 HMAC-SHA256 请求签名 + `X-Cluster-Nonce` 防重放 + AES-256-GCM（绑定发送方 AAD）端到端加密、已绑定节点白名单、拒绝重定向与认证失败限流。
- **上游通信安全**：所有上游 HTTPS 请求保持证书校验，拒绝跟随重定向。

---

## 文档导航

所有扩展文档与多语言说明均归类在 `docs/` 目录：

- **多语言 README**：[简体中文](README.md) · [繁體中文](docs/README.zh-TW.md) · [English](docs/README.en.md)
- **部署与运维**：[Docker 部署、反代、OIDC 与备份恢复](docs/deploy.md)
- **接口契约**：[本地 HTTP API 契约文档](docs/api.md)
- **协议说明**：[上游站点网关协议与适配边界](docs/sites.md)
- **开发指南**：[项目结构、开发规范与 CI 流水线](docs/development.md)
- **浏览器扩展**：[Chrome / Firefox 轻量人机验证扩展说明](browser-extension/README.md)
