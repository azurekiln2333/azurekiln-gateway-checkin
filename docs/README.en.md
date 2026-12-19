# Gateway Check-in

[简体中文](../README.md) · [繁體中文](README.zh-TW.md) · **English**

A lightweight, self-hosted multi-site and multi-account automatic check-in gateway panel. The backend uses Node.js built-in modules only (zero third-party runtime dependencies), paired with a Vue 3 + Vite web UI. It supports both single-node deployment and multi-node synchronized disaster recovery with no external database required.

---

## Key Features

- **Unified Dual-Gateway Architecture**: Supports **Sub2API** and **New API** gateways under a strict **Gateway → Site → Account** hierarchy, isolating origins, sessions, and secrets per site.
- **Automatic Protocol Detection**: Probes gateway type, check-in route families (Sub2API `legacy` / `v1` / `user` / `redeem`; New API standard check-in / login-as-check-in / PoW / encrypted password login), and public login providers.
- **Flexible Credentials & Automatic Renewal**:
  - **Sub2API**: Email/password + 2FA (Base32 TOTP), rotating Access/Refresh Token auto-renewal, and panel-initiated **Telegram OAuth login** (paste the returned callback URL to exchange for a dedicated, auto-refreshing token pair).
  - **New API**: Username/password (including RSA/AES encrypted login and 2FA) or system access token + user ID, with refresh-cookie auto-renewal where supported.
- **Per-Account Scheduling & Views**: Independent daily schedules with configurable jitter and automatic retries (5 / 15 / 45 min), **Card / List** account view toggle, 30-day check-in calendar, and detailed activity timeline.
- **Multi-Node Sync & Check-in Core Governance**: Every node stores its own independent `state.json` and `secret.key`. Edits on any node replicate immediately across all bound peers via LWW merge and tombstones, with live heartbeats, offline catch-up reconciliation, and an elected **Check-in Core Node** that executes scheduled and manual check-ins while standby nodes stay synchronized as hot backups.
- **Notifications**: Built-in **Webhook**, **Telegram Bot**, and **Bark** channels for failure alerts, attention alerts, and daily scheduled summaries.
- **Panel Authentication & Workspaces**: Supports local password login and **OIDC / SSO** (`admin-only` or `multiuser` isolated workspaces).
- **Lightweight Browser Verification Helper**: Optional unpacked MV3 extension source for **Chrome / Chromium** and **Firefox 128+** with explicit two-step toolbar approvals and no bundled browser engine.

---

## Quick Start (Docker Recommended)

Requires Docker Engine and Docker Compose **2.24+**. The published runtime image is built on slim Alpine + Node.js (~74 MiB unpacked), runs as a non-root user, and requires no external database.

### Option 1: Minimal `deploy` Branch (Recommended)

A dedicated orphan `deploy` branch contains only `docker-compose.yaml` and `.env.example` and automatically stays in sync with `main`:

```bash
git clone -b deploy --single-branch https://github.com/azurekiln2333/azurekiln-gateway-checkin.git gateway-checkin
cd gateway-checkin
cp .env.example .env
# Edit .env as needed (e.g. set ADMIN_PASSWORD and GATEWAY_PORT)
docker compose up -d
```

Open `http://127.0.0.1:21831`. To update to the latest published image:

```bash
docker compose pull && docker compose up -d
```

### Option 2: Full Source Checkout (Pull or Local Build)

Both image pull and local source build live in the single [docker-compose.yaml](../docker-compose.yaml):

- **Pull published image (default)**: run `docker compose up -d`.
- **Build from local source**: comment out the default `GATEWAY_IMAGE` line in [docker-compose.yaml](../docker-compose.yaml), uncomment the 5 local-build lines right below it, and run:

```bash
docker compose up -d --build
```

> Preserve the existing Compose project name and `gateway-data` volume when upgrading. **Never run `docker compose down -v`**, which deletes saved state and encryption keys.

### Option 3: Local Node.js Runtime

Requires Node.js `>= 22.12`:

```bash
npm ci
npm run build
npm start
```

On Windows, you may also launch `start.cmd` after building. Defaults to `http://127.0.0.1:8765`.

---

## Environment Variables

Copy [.env.example](../.env.example) to `.env` to start right away. Optional advanced sections are commented out by default:

| Variable | Default | Description |
| --- | --- | --- |
| `ADMIN_PASSWORD` | empty | Panel admin password. Leave blank for local loopback-only mode; set a strong password before remote exposure. |
| `GATEWAY_BIND_HOST` | `127.0.0.1` | Host bind address. Keep `127.0.0.1` behind a local reverse proxy; use `0.0.0.0` for direct LAN/WAN access. |
| `GATEWAY_PORT` | `21831` | Published host port. |
| `PORT` | `8765` | Internal container/server listening port. |
| `TZ_DEFAULT` | `Asia/Shanghai` | Default IANA timezone for schedules and daily summaries. |
| `GATEWAY_IMAGE` | `ghcr.io/azurekiln2333/azurekiln-gateway-checkin:latest` | Published GHCR image reference (or pin to an immutable digest). |
| `ALLOWED_HOSTS` | empty | Extra allowed hostnames (comma-separated, no scheme/path) when password login is off. |
| `APP_SECRET` | empty | Optional 32-byte base64 encryption key; auto-generated at `DATA_DIR/secret.key` when omitted. |
| `PUBLIC_URL` / `OIDC_*` | disabled | Optional OIDC / SSO panel login settings (see deployment docs). |
| `CLUSTER_*` | disabled | Optional multi-node sync bootstrap settings (also configurable via Settings → Cluster Sync). |

---

## Security & Data Boundaries

- **Encryption at Rest**: Passwords, TOTP secrets, access/refresh tokens, cookies, and notification secrets are sealed with **AES-256-GCM** and written atomically to `DATA_DIR/state.json`. API responses expose boolean `has.*` flags only.
- **Transient One-Shot Inputs**: Telegram OAuth callbacks, Turnstile answers, and manual 2FA codes stay strictly in memory for a single operation and are scrubbed before persistence or logging.
- **Hardened Cluster Sync**: Internal node endpoints are disabled by default. When enabled, every node-to-node request enforces HMAC-SHA256 signing, `X-Cluster-Nonce` replay prevention, AES-256-GCM payload encryption bound to sender AAD, bound-peer allowlisting, redirect rejection, and auth-failure rate limiting.
- **Upstream Transport Safety**: HTTPS certificate verification stays enabled and redirects are refused.

---

## Documentation Index

All supplemental guides and localized READMEs live under `docs/`:

- **Localized READMEs**: [简体中文](../README.md) · [繁體中文](README.zh-TW.md) · **English**
- **Deployment & Operations**: [Docker, Reverse Proxy, OIDC & Backup Guide](deploy.md)
- **API Reference**: [Local HTTP API Contract](api.md)
- **Gateway Protocols**: [Upstream Adapter Contracts & Boundaries](sites.md)
- **Development & CI**: [Architecture, Workflow & GitHub Actions](development.md)
- **Browser Extension**: [Chrome / Firefox MV3 Human Verification Bridge](../browser-extension/README.md)
