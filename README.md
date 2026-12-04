# ChatflowsAI 本地签到工具

一个原生 HTML/CSS/JavaScript 前端和 Python 后端，提供多账号保存与切换、查询签到状态、手动签到、签到后刷新状态。

## 启动

需要 Python 3.10 或以上版本，以及 PATH 中可用的 `curl`。本项目没有 pip 或 npm 依赖。

Windows 双击 `start.cmd`，或在项目目录运行：

```powershell
python -B server.py
```

浏览器打开 `http://127.0.0.1:8765`，粘贴官网请求头中的 Token，点击「查询状态」，再点击「立即签到」。支持直接粘贴 Token、`Bearer TOKEN` 或 `Authorization: Bearer TOKEN`。

端口被占用时运行 `python -B server.py --port 8766`，然后访问对应端口。终端按 Ctrl+C 停止服务。

## 保存多个账号

1. 在「已保存账号」中选择「新增账号」，填写 Token 和可选的账号备注，点击「保存账号」。工具先查询官网确认账号身份，再保存。
2. 在下拉列表选择已保存账号，点击「查询状态」后签到。切换账号会清空上一个账号的状态。
3. Token 到期后填写新 Token，再点击「保存账号」；同一账号 ID 会更新原记录。填写其他账号的 Token 会保存为另一个账号。
4. 点击「删除保存」移除当前账号的本地记录。

账号和 Token 保存在当前浏览器当前站点的 `localStorage` 中，刷新页面、关闭后重开浏览器或重启服务后仍可选择。请继续使用相同的浏览器、地址和端口：`localhost`、`127.0.0.1` 及不同端口各有独立存储。清除站点数据会移除已保存账号。Token 按原文保存在浏览器站点数据中。

## 接口

| 本地接口 | 官网接口 | 用途 |
| --- | --- | --- |
| `GET /api/checkin/status` | `https://ai.chatflowsai.com/api/checkin/status` | 查询签到状态 |
| `POST /api/checkin` | `https://ai.chatflowsai.com/api/checkin` | 提交签到，无请求体 |

两者均使用 `Authorization: Bearer TOKEN`。账号由 Token 确定，无需填写 `user_id`，无需复制 `Host`、`Connection`、`Sec-Fetch-*` 等浏览器请求头。后端保留官网响应的 HTTP 状态和 JSON 内容。

前端展示账号、余额、本轮周期、奖励、签到时间和下次重置时间；奖励、时间和可签到状态均以接口返回值为准。401 提示更新 Token；409 显示本轮已签到并刷新状态；签到请求超时后先查询状态，再决定是否重试。

未点击「保存账号」的 Token 只保留在当前页面和处理请求时的内存中，刷新后需要重新填写。已保存的 Token 在浏览器中持久保留。后端通过 curl 标准输入传递凭证，不写入命令行参数、文件或访问日志。项目没有内置账号或 Token。

服务仅监听 `127.0.0.1`，固定转发到官网上述两个接口。前端与后端同源；访问网页必须通过 Python 服务。后端使用系统 curl 处理 HTTPS，保留证书校验，不跟随上游重定向，不自动重试签到请求。

## 文件

- `server.py`：本地 HTTP 服务、静态文件、上游接口转发。
- `public/index.html`、`public/styles.css`、`public/app.js`：前端。
- `start.cmd`：Windows 启动入口。
- `tests/test_server.py`：本地 HTTP 接口和上游失败场景测试。
- `tests/test_frontend.cjs`：前端查询、签到、防止重复提交和错误状态测试。

## 验证

```powershell
python -B -m unittest discover -s tests -v
node --check public/app.js
node --test tests/test_frontend.cjs
```

自动化测试通过模拟上游响应验证查询、签到、重复签到、失效 Token、超时和本地访问限制，不向真实账号提交签到。Node 仅用于 JavaScript 语法检查和前端测试，运行工具不需要 Node。
