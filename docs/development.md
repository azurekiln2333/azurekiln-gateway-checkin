# 开发和交付

## 技术栈

项目当前是 Node.js 后端 + Vue 3 前端：

- `server/` 使用 Node.js 内置 `http`、`fetch`、文件系统和加密模块，不依赖运行时 npm 包。
- `web/` 是 Vue 3 单页应用，Vite 配置根目录为 `web/`，构建结果为 `web/dist`；Node 服务提供构建后的页面和 `/api/*`。
- `test/` 使用 Node 内置 `node:test` 和 `node:assert/strict`。上游请求通过假 `fetch` 和 Node 内置 `Response`、`Headers` 模拟，测试不访问真实账号。
- 持久化是 `DATA_DIR/state.json`；密码、TOTP、Access Token、Refresh Token 和 Cookie 使用 `server/crypto.js` 的 AES-256-GCM 字段加密。

数据层级只有 **网关 → 站点 → 账号**。网关只有 Sub2API 和 New API；站点通过 `site.gateway` 归属一个网关，账号通过 `account.siteId` 归属一个站点。

## 本地限制

所有构建、测试、分析、依赖安装和打包只在 GitHub-hosted Actions 执行。本机只做源码编辑、Git 操作、文本和元数据检查，以及通过 `gh` 查看 CI 日志；不要在本机运行 `npm ci`、`npm test`、`npm run build`、Vite、Docker 构建或打包。

## Gateway CI

工作流文件是 `.github/workflows/ci.yml`，触发条件是：

- 推送到 `main`、`feat/**`、`fix/**`、`ci/**` 或 `v*` 标签；
- 面向 `main` 的 Pull Request；
- 手动 `workflow_dispatch`。

Job 顺序和职责：

1. **cloud-guard — Require GitHub-hosted execution**
   - 在 `ubuntu-24.04` 上确认 `GITHUB_ACTIONS=true`、`CI=true`、`RUNNER_ENVIRONMENT=github-hosted`，并确认存在 run ID 和 commit SHA。
2. **verify — Test and build on ubuntu-24.04 / windows-2025**
   - 两个矩阵 runner 分别执行 `npm ci --no-audit --no-fund`。
   - 用 `node --check` 检查 `server/*.js` 和 `server/gateways/*.js`。
   - 执行 `npm test`；测试命令是 `node --test test/*.test.js`，在 Windows 上由 Node 处理 glob。
   - 执行 `npm run build`，确认 Vite 产物位于 `web/dist`。
   - Ubuntu 额外启动 `server/index.js`，请求 `/api/health`、首页和 `/api/state`，验证服务能提供构建页面。
3. **docker — Build and smoke-test container image**
   - 基于 `Dockerfile` 构建镜像：构建阶段安装开发依赖并执行 Vite 构建，运行阶段只复制 `server/`、`web/dist` 和 `package.json`。
   - 容器以非 root `node` 用户运行，`/data` 可写并作为卷使用。
   - 请求容器的 `/api/health` 和首页，并检查容器内用户不是 root 且能写 `/data`。
4. **package — Package runnable release**
   - 依赖 `verify` 和 `docker` 成功。
   - 在云端构建前端后，把服务端、构建后的 UI、Docker 文件、文档和启动文件归档成 ZIP，生成 `BUILD_INFO.txt` 和 SHA-256 校验文件并上传 Artifact。
5. **release — Publish tagged release**
   - 只在 `v*` 标签触发，依赖 `package`，从当前 run 下载已验证的源代码包并创建 GitHub Release。

查看状态：

```powershell
gh run list --repo azurekiln2333/azurekiln-gateway-checkin
gh run view <run-id> --repo azurekiln2333/azurekiln-gateway-checkin
gh run view <run-id> --repo azurekiln2333/azurekiln-gateway-checkin --log-failed
```

修复 CI 失败时，先完整读取失败 run 的 `--log-failed` 输出，再在允许范围内修改源码或工作流，提交并推送后重新跟踪新 run。代码和工作流变更必须通过 PR；不要把真实账号、密码、令牌、运行时数据或构建产物提交到仓库。

## Docker 和数据

正式运行推荐：

```powershell
docker compose up -d --build
```

应用容器默认监听 `0.0.0.0:8765`，将宿主机的本地 `127.0.0.1:21831` 映射到容器。`/data` 由非 root 用户写入；不要把 `data/`、`secret.key` 或 `state.json` 加入 Git。HTTPS 上游证书校验保持开启，适配器拒绝跟随重定向。

## 签名和发布

本项目发布源代码和 Docker 配置，不需要原生证书签名。公共 CI 不包含生产证书、私钥或签名密码；未来原生签名属于私有 `qflistudio-release` 流程。
