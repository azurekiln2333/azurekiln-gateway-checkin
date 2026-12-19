# 閘道簽到（Gateway Check-in）

[简体中文](../README.md) · **繁體中文** · [English](README.en.md)

一個輕量、可自託管的多站點多帳號自動簽到閘道面板。後端僅使用 Node.js 內建模組（零第三方執行期依賴），前端採用 Vue 3 + Vite；支援單機部署與多節點資料同步災備，無需外置資料庫。

---

## 核心特性

- **雙閘道統一管理**：完整支援 **Sub2API** 與 **New API** 兩大閘道家族，採用固定的 **閘道 → 站點 → 帳號** 層級，不同站點的位址、工作階段與憑證嚴格隔離。
- **自動協定識別**：自動偵測站點閘道類型、簽到路由族（Sub2API `legacy` / `v1` / `user` / `redeem`；New API 標準簽到 / 登入即簽到 / PoW / 加密密碼登入）與公開登入能力。
- **多樣化憑證與自動續期**：
  - **Sub2API**：支援帳號密碼 + 2FA（Base32 TOTP）、Access / Refresh Token 輪換自動續期，以及面板發起的 **Telegram OAuth 授權換令牌**（授權後貼上回呼網址，服務端直接換取專屬令牌對並支援自動續期）。
  - **New API**：支援使用者名稱密碼（含加密登入與 2FA）及系統存取令牌 + 使用者 ID，支援刷新 Cookie 自動續期。
- **彈性排程與檢視**：每個帳號可獨立設定每日定時簽到、隨機延後與失敗重試（5 / 15 / 45 分鐘）；支援**卡片 / 列表**雙模式切換、30 天簽到日曆與完整歷史時間軸。
- **多機同步與核心機治理**：每個節點各自獨立儲存本地 `state.json` 與加密金鑰 `secret.key`；任一節點更動即時雙向同步至所有已綁定節點，支援線上心跳、斷線重連自動補齊，並可指定一台作為**簽到核心機**統一執行定時與手動簽到，其餘節點作為即時災備。
- **訊息通知**：支援 **Webhook**、**Telegram Bot** 與 **Bark** 渠道，涵蓋失敗提醒、需人工處理提醒與每日定時彙整。
- **面板存取控制**：支援管理密碼登入與 **OIDC / SSO** 登入（`admin-only` 僅管理員模式 / `multiuser` 多使用者獨立工作區模式）。
- **輕量人機驗證輔助擴充套件**：提供無內嵌瀏覽器的輕量 MV3 擴充套件原始碼（支援 **Chrome / Chromium** 與 **Firefox 128+**），透過兩次明確工具列核准完成單次 Turnstile 驗證續接。

---

## 快速開始（推薦使用 Docker）

需要 Docker Engine 與 Docker Compose **2.24+**。預設映像基於精簡 Alpine + Node.js 執行期（約 74 MiB），以非 root 使用者執行，無需外部資料庫。

### 方式一：僅拉取部署設定檔（推薦）

儲存庫維護了僅包含 `docker-compose.yaml` 與 `.env.example` 的獨立 `deploy` 分支，並與 `main` 自動保持同步：

```bash
git clone -b deploy --single-branch https://github.com/azurekiln2333/azurekiln-gateway-checkin.git gateway-checkin
cd gateway-checkin
cp .env.example .env
# 依需求編輯 .env（例如設定 ADMIN_PASSWORD 與 GATEWAY_PORT）
docker compose up -d
```

啟動後開啟 `http://127.0.0.1:21831`。需要更新映像時執行：

```bash
docker compose pull && docker compose up -d
```

### 方式二：完整原始碼目錄（支援本機建置）

拉取官方映像與本機原始碼建置已合併於同一份 [docker-compose.yaml](../docker-compose.yaml)：

- **預設拉取官方映像**：直接執行 `docker compose up -d`。
- **切換本機原始碼建置**：在 [docker-compose.yaml](../docker-compose.yaml) 中註解預設的 `GATEWAY_IMAGE` 行，取消下方本地建置區塊的 5 行註解後執行：

```bash
docker compose up -d --build
```

> 升級或重建時請保留原 Compose 專案名稱與 `gateway-data` 命名卷；**切勿執行 `docker compose down -v`**，以免刪除已儲存的帳號狀態與加密金鑰。

### 方式三：本機 Node.js 直接執行

需要 Node.js `>= 22.12`：

```bash
npm ci
npm run build
npm start
```

Windows 環境亦可於建置完成後直接執行 `start.cmd`。預設監聽 `http://127.0.0.1:8765`。

---

## 常用環境變數

複製 [.env.example](../.env.example) 為 `.env` 即可直接使用，進階選填項目皆預設註解：

| 變數 | 預設值 | 說明 |
| --- | --- | --- |
| `ADMIN_PASSWORD` | 空 | 面板管理密碼；留空時僅允許本機迴環位址存取，對外公開前請務必設定強密碼 |
| `GATEWAY_BIND_HOST` | `127.0.0.1` | 宿主機綁定位址；同機反向代理維持 `127.0.0.1`，直連可改為 `0.0.0.0` |
| `GATEWAY_PORT` | `21831` | 宿主機對外映射連接埠 |
| `PORT` | `8765` | 容器/服務內部監聽連接埠 |
| `TZ_DEFAULT` | `Asia/Shanghai` | 預設 IANA 時區（影響每日定時簽到與通知彙整） |
| `GATEWAY_IMAGE` | `ghcr.io/azurekiln2333/azurekiln-gateway-checkin:latest` | Docker 映像位址，可依需求鎖定特定 tag 或 digest |
| `ALLOWED_HOSTS` | 空 | 無密碼模式下額外允許存取的主機名稱（僅主機名，以逗號分隔） |
| `APP_SECRET` | 空 | 自訂 32 位元組 Base64 加密金鑰；留空會自動產生並持久化至 `DATA_DIR/secret.key` |
| `PUBLIC_URL` / `OIDC_*` | 關閉 | 選填 OIDC / SSO 面板登入設定，詳見部署文件 |
| `CLUSTER_*` | 關閉 | 選填多機同步初始參數，亦可於面板「設定 → 多機同步」線上設定 |

---

## 資料安全與隱私邊界

- **本地靜態加密**：帳號密碼、TOTP 金鑰、Access/Refresh Token、Cookie 及通知渠道金鑰皆以 **AES-256-GCM** 加密後原子寫入 `DATA_DIR/state.json`，一般 API 僅回傳布林存在旗標，不回顯明文。
- **一次性輸入不落碟**：Telegram OAuth 回呼網址、人機驗證結果與一次性 2FA 驗證碼僅存在於單次操作記憶體中，寫入狀態或紀錄前自動遮罩並清除。
- **多機同步防護**：內部同步介面預設關閉；啟用後強制採用 HMAC-SHA256 請求簽章 + `X-Cluster-Nonce` 防重放 + AES-256-GCM（綁定發送端 AAD）端對端加密、已綁定節點白名單、拒絕重新導向與失敗速率限制。
- **上游連線安全**：所有上游 HTTPS 請求皆維持憑證驗證並拒絕自動跟隨重新導向。

---

## 文件導覽

- **多語言 README**：[简体中文](../README.md) · **繁體中文** · [English](README.en.md)
- **部署與維運**：[Docker 部署、反向代理、OIDC 與備份還原](deploy.md)
- **介面契約**：[本地 HTTP API 契約文件](api.md)
- **協定說明**：[上游站點閘道協定與適配邊界](sites.md)
- **開發指南**：[專案結構、開發規範與 CI 流程](development.md)
- **瀏覽器擴充套件**：[Chrome / Firefox 輕量人機驗證擴充套件說明](../browser-extension/README.md)
