# 网关签到

原生 HTML/CSS/JavaScript 前端和 Python 本地服务，支持保存多个账号、查询状态、单账号签到、全部账号一键签到及账号导入导出。供应商在页面选择框中选择 **ChatflowsAI** 或 **New API**。

## 启动

需要 Python 3.10 或以上版本，以及 PATH 中可用的 curl。没有 pip 或 npm 依赖，运行时不需要 Node 或 Vue。

Windows 双击 start.cmd，或在项目目录运行：

~~~powershell
python -B server.py
~~~

浏览器打开 http://127.0.0.1:8765。端口被占用时使用 python -B server.py --port 8766，再打开对应端口。终端按 Ctrl+C 停止服务。

## 账号与签到

1. 选择供应商。在 Token 模式下填写访问 Token，支持纯 Token、Bearer TOKEN 或 Authorization: Bearer TOKEN；在 New API 模式下填写站点/API URL、用户名和密码。
2. 点击「查询状态」读取账号、余额、签到资格、奖励和上游提供的时间信息，再单独签到。接口未提供的时间显示为破折号；New API 的奖励和余额使用其原始额度单位。
3. 填写可选备注后保存账号。保存前验证账号身份；同一供应商、站点和账号 ID 更新原记录，不同站点的相同 ID 分别保存。切换账号或修改凭据会清空旧签到资格。
4. 从已保存账号中切换，或删除当前本地保存记录。保存、删除和导入前会重新读取浏览器存储。
5. 一键签到按顺序处理全部已保存账号，先查询资格，跳过已经签到或不可签到的账号，并逐项展示结果。一个账号失败后继续其他账号；需要人工验证的账号单独标记。

签到成功或服务确认已经签到后刷新状态。请求超时不自动重新提交签到；先查询状态，再决定是否重试。

## Token 续期

Token 模式支持可选的 Refresh Token。官网登录会话中的访问凭据 auth_token 与刷新凭据 refresh_token 是两个独立值：仅填写访问 Token 不能完成续期。填写刷新凭据后可主动续期；状态查询遇到凭据失效时可续期一次并重新查询，不自动重放签到请求。

已核实的官网协议为 POST https://ai.chatflowsai.com/api/v1/auth/refresh，请求体包含 refresh_token，响应同时返回新的 access_token 和 refresh_token。轮换后两种凭据一起更新；验证账号身份后再保存。刷新凭据失效时重新登录官网获取凭据。浏览器中其他标签页正在修改账号时，工具保留最新记录并显示保存结果。

## New API 站点与验证

站点地址接受 HTTPS，也接受本机回环 HTTP 开发站点。可填站点根地址或以 /api 结尾的 API 地址；用户名、密码及每个账号的服务会话按站点隔离。

支持普通 Cookie 会话，以及参考实现中的访问令牌/刷新 Cookie 会话。启用密码加密的站点使用浏览器 Web Crypto 生成上游支持的加密密码。2FA 验证码沿当前登录流程提交，不把尚未完成的挑战视为登录成功。

开启 Turnstile 的站点需要用户完成站点的人机验证，登录与签到分别需要新的验证结果。只提供 Passkey 验证的站点要求在原域名完成验证，本地页面不冒充原域名认证。批量签到遇到这些交互要求会记录结果并继续。

## 导入、导出与本地数据

导出 JSON 使用 format: gateway-checkin-accounts、version: 2 和 accounts 数组，保留供应商、站点、账号 ID、备注和凭据。**文件包含账号凭据**，请保存在自己控制的位置。

导入前选择保留现有账号或替换重复账号；重复按供应商、规范化站点及账号 ID 判断。文件整体校验通过后才写入，拒绝未知版本、无效账号、文件内重复身份、超过 1000 个账号或 2 MiB 的导入文件。验证挑战及服务 Cookie 不导出。

账号保存在当前浏览器、当前地址与端口的 localStorage 中。localhost、127.0.0.1 及不同端口分别拥有独立存储。未保存的凭据仅在当前页面和处理请求的内存中使用。旧版浏览器账号自动迁移至版本 2，原始旧数据保留；清除站点数据会移除保存账号。浏览器存储不可用时，手动 Token 查询与签到继续可用。

## 本地接口

| 接口 | 用途 |
| --- | --- |
| GET /api/checkin/status | 原有 Token 状态查询；Authorization 请求头 |
| POST /api/checkin | 原有 Token 签到；无请求体 |
| POST /api/chatflows/refresh | 独立刷新凭据续期 |
| POST /api/newapi/login | New API 登录及验证 |
| POST /api/newapi/status | New API 登录后查询状态 |
| POST /api/newapi/checkin | New API 签到 |

服务只监听 127.0.0.1，网页通过本地服务访问。保留本机 Host/Origin 限制和上游 HTTPS 证书校验，拒绝上游重定向。凭据不写入命令行参数、文件或访问日志。项目没有内置真实账号或 Token。

## 验证与交付

所有测试、语法检查、构建和打包仅在 GitHub Actions 执行。本机只做源码编辑、Git 操作和文本检查。云端模拟上游、DOM 和浏览器存储，验证账号迁移、导入导出、供应商会话、续期、挑战、批量签到和原有行为，不向真实账号提交签到。Node 仅用于云端前端检查与测试。

源码包包含 Python 模块、public 静态文件、启动脚本和文档。签名政策及产物说明见 [开发说明](docs/development.md)。

