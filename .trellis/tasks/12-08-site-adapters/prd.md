# 真实站点适配与五账号签到验证

## Goal

把现有 Node.js + Vue 3 网关从 ChatflowsAI / 标准 New API 的已知协议扩展到五个真实站点，完成匿名协议研究、协议级自动化测试、站点检测与账号编辑能力，并使用临时目录中的真实账号逐站串行验证登录、状态查询和每日签到。通知任务暂停且不纳入本任务。

## Background

- 代码分为两个固定网关：Sub2API 与 New API；ChatflowsAI、gogo.aiqingxiang.xyz、sub.omniai.cc、xingchiapi.com 属于 Sub2API，agentrouter.org、runanytime.hxi.me 属于 New API。
- 现有 Sub2API 默认 ChatflowsAI：`GET /api/checkin/status` 与 `POST /api/checkin`；现有 New API：`GET/POST /api/user/checkin`。
- 基础 Node/Vue 重写由 `feat/node-vue-rewrite` 提供，Playwright 基础设施由 `origin/feat/e2e-playwright` 提供；基础集成合入 `main` 后，本分支须 rebase 后再开 PR。
- 真实凭据只存在于临时目录的 `live-accounts.json`，只用于本机逐站验证；不得进入仓库、测试、提交、PR、日志、研究产物或回复。

## Requirements

1. 匿名研究五个站点：保存首页、签到页、前端 JS bundle、Sub2API `/api/v1/settings/public` 或 New API `/api/status`，记录签到状态/提交接口路径、方法、请求头、请求体、响应字段、Turnstile、密码登录、令牌有效期和续期方式。原始研究材料放在指定临时目录；无账号、无令牌、无密码。
2. 在指定 live 临时目录写独立 Node 脚本，读取凭据但只输出去敏结果，完成真机只读探查；不把凭据写入文件、日志或仓库。
3. Sub2API 适配器保留 ChatflowsAI 行为，并按站点探测真实签到协议，将检测到的签到信息写入 `site.info`；支持新站点差异和自定义页面/外部签到情况，不能把站点错误归为第三种网关。
4. New API 增加站点级“登录即签到”开关：清空旧会话后重新登录即视为签到，登录前后读取 `/api/user/self` quota 计算奖励，状态以当天成功登录签到为准；`agentrouter.org` 自动识别。其他站点保持标准签到并按研究结果适配。
5. 站点编辑对话框可配置新开关；站点检测结果显示新站点及签到能力。所有新公开字段、请求和行为同步写入 `docs/api.md`，匿名研究结论写入 `docs/sites.md`，不含账号信息。
6. 为每种新增协议增加 `node:test` 假上游覆盖；前端新增开关与检测结果增加 Playwright E2E。测试先以失败测试提交并在 CI 证实失败，再提交实现；本机不运行测试、构建、Playwright、Vite 或依赖安装。
7. 实现后在临时目录用脚本直接导入仓库适配器与引擎，五个站点串行执行登录、状态查询、必要时一次签到、再次查询；每日每账号最多提交一次，已签到不提交。输出只允许去敏。
8. 遇到人机验证、OAuth-only、接口差异等无法自动完成的站点，给出界面明确人工提示，并在 docs/汇报中记录具体原因和证据。
9. 真实站点 HTTPS 证书校验保持开启；秘密只允许加密存储，API 不返回明文秘密；不修改通知任务或其他 worktree。

## Constraints

- 工作目录仅为 `E:/MyNewProjects/Temp/azurekiln-gateway-checkin-sites-20261208`，分支 `feat/site-adapters`；临时材料仅放 `E:/MyNewProjects/Temp/azurekiln-gateway-checkin-*-20261208`。
- GitHub 是唯一远端；代码/工作流改动走 PR，不合并 PR。每个完成的改动使用不超过 72 字符的英文 Conventional Commit 并推送，只提交本任务文件。
- 本机只做源码编辑、Git、文本/元数据/hash 检查和直接运行探查/验证 Node 脚本；构建、测试、分析、安装依赖、Playwright 和打包全部由 GitHub Actions 执行。
- 不能写入真实账号、密码、令牌、Cookie、临时登录挑战或可逆凭据；研究和汇报只保留去敏字段。
- 保持既有 ChatflowsAI 功能和全部已有接口兼容；不新增第三种网关。

## Acceptance Criteria

- [ ] 五站匿名研究材料在指定临时目录，`docs/sites.md` 与真实研究证据一致且不含秘密。
- [ ] 五站真机脚本逐站输出“签到成功”或“今日已签到”；不能完成时给出可复核的具体原因和证据。
- [ ] Sub2API 站点探测/协议适配完成，ChatflowsAI 原有行为不变；New API 登录即签到模式完成并自动识别 agentrouter.org，其他 New API 差异正确处理。
- [ ] 站点信息、账号编辑开关、接口字段和人工提示在 `docs/api.md` 与实现一致。
- [ ] 新协议 node:test 假上游测试和站点对话框 Playwright 测试已提交并在 CI 通过；ChatflowsAI 既有测试通过。
- [ ] 测试、日志、研究、提交历史和 PR 中均无真实凭据；Git 历史全量文本/hash 检查通过。
- [ ] `feat/site-adapters` → `main` PR 已创建；基础集成合入后已 rebase；所有 CI jobs success，并记录 PR 链接、提交 SHA 和 run ID。

## Open Questions

无。需要通过匿名研究解决的技术未知项不改变上述验收条件，研究结果写入临时证据和站点文档后实施。
