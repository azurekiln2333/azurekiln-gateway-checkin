> Historical preflight. Superseded on 2026-12-09: PR #7 merged as d6fa166 after all applicable checks passed; PR #6 then merged as d2b9d25 after PR 48123149646 and push 48123142695 passed. Main d6fa166 already published an anonymously pullable image. The records below retain their original fixed-source evidence, not current blockers.

# Read-only Docker and package delivery inspection

## Result and authority

**The shipped application adds only server source and a small built Vue UI to the Node Alpine runtime; it does not carry Playwright, Chromium or build node_modules. Exact final image bytes are not printed by the current hosted Docker job.** The coordinator can obtain that number with a one-line image inspection in the existing GitHub-hosted job, without another build, image pull or architecture change. No workflow/product change is applied by p4 here.

User explicitly requested read-only delivery/size inspection while p3 owns workflow changes for extension E2E. Sole output is this existing notification research note; do not push repetitive records-only commits or edit parity/workflow files. No local Docker build/pull/run, tests/install/analyzers or artifact download occurred.

Source pins:

- Notification approved product/test `2cb74377022a6969d6ba0569b196a77ecd977580` (N); sole closeout `912eaad4930716655b77ce78b31c9404fea69166` (NR), product identical.
- User-pinned parity `c20c865976dd737fcb41dac4fd9d911833eb173b` (P), read through `git show`, not a moving checkout. p3 successors/extension E2E are intentionally not preapproved.
- N/NR and P Dockerfile, .dockerignore, ci.yml, package.json/lock and Vite config blobs are **identical** at these pins: Docker `e83d986ba299bb612713c4ba30ebad48ed47d8b0`, ignore `90af6445e8db3dcf861165defd1f3537a0defdff`, workflow `079ada328a8065fe9757823f8f9b954b38a29b1a`, package `620d19b81f74eccb08122343b401348332f98c38`, lock `8c7db39d17b69384cd5a98c12189740547013227`, Vite `521ff7783552809c754f6c7c8c29454a9a921854`.

## 1. Actual runtime image contents

Anchors are NR/P files, which have matching delivery blobs.

- `Dockerfile:4-10`: first build stage is `node:24.22.3-alpine3.23`, installs build devDependencies and compiles Vue from web source. It does not run `playwright install` in Docker.
- `Dockerfile:13-21`: a separate fresh Node Alpine final stage copies only `package.json`, `server/` and `/app/web/dist` from build. It does **not** copy the first stage's filesystem, npm cache, `node_modules`, web source, tests, e2e traces or browser binaries.
- `Dockerfile:22-28`: creates writable `/data`, switches to the existing `node` user, exposes 8765, Node-fetch healthcheck and `node server/index.js` command. No production certificate/private key/password in public CI; HTTPS verification unchanged.
- `package.json:15-20` lists only devDependencies (Playwright/Vite/Vue/plugin); there is no dependencies section. The package metadata appearing in the runtime does not install those dependencies. Node's base image itself still contains whatever npm/yarn/runtime files its upstream image provides; do not claim the whole image is a custom bare Node binary.
- `.dockerignore:1-15` excludes node_modules, prebuilt web/dist, data, Git/Trellis/platform records, docs/tests, Markdown, cmd and compose from build context. It does not explicitly exclude e2e/browser-extension, but runtime's explicit COPY instructions still exclude them; context bytes are not final runtime image contents. Do not change ignore rules for this task.

The lightweight extension is browser code, not a bundled browser engine. P currently contains only `browser-extension/{protocol,widget}.js` referenced by tests; no manifest/toolbar bridge/full extension delivery exists at P. This is a **fixed-source scope observation**, not a new finding against p3's ongoing authorized implementation. Later final packaging needs its own check after actual extension files exist; no local product build can stand in for that.

## 2. Actual release package versus container delivery

`.github/workflows/ci.yml:145-181` produces a **runnable source + built UI ZIP**, not a saved Docker image:

- Package waits for verify, Docker and browser jobs (`:147`), installs/builds on the hosted runner (`:164-165`).
- `git archive` allowlist at `:169` includes `server package.json package-lock.json vite.config.js web Dockerfile docker-compose.yml .dockerignore start.cmd README.md docs`; built web/dist is then copied separately (`:170`). It excludes tests, e2e reports, Git/Trellis, node_modules and browser downloads by this allowlist.
- `BUILD_INFO.txt` and SHA256SUMS are generated in the hosted staging area; upload fails if there is no file. Tagged publication downloads only inside its hosted job (`:183-202`), not on the developer machine.
- Current Docker job builds/tag-tests and removes a container; it neither pushes a registry image nor uploads `docker save` output. `docker-compose.yml:3-4` builds locally at deployment and names `gateway-checkin:local`. Therefore CI package ZIP size, build context transfer, base layer pulls and final image `.Size` answer different questions.

P's separate `browser-extension/` path is **not** in that package allowlist. Since P has no complete extension yet, do not change workflow as a speculative p4 fix; flag to p3/coordinator to include the actual extension distribution/documentation in its owner-approved package work and verify it inside hosted packaging. Do not put browser binaries into product/Docker to satisfy extension E2E.

## 3. Hosted size evidence actually available

Read the **complete** N PR Docker job log through:

```text
gh run view 48048431558 --job 147416010725 --log --repo azurekiln2333/azurekiln-gateway-checkin
```

The job succeeds and logs image `sha256:1b7bc6b6fc14fe109a7a5e8e556c63c32af3047b3715ddce4bf8b6f6be54dbcf` (PR synthetic merge `4b6776c303010ec64e47773341558f538672673f`). NR PR Docker job **147419861621** / run **48049582331** also succeeds; its image ID is `sha256:c1e556f52d5e8241a0b8522577583b88da339880063ece7c7bb072b53318dc09`.

Existing logged numbers at N:

| Logged item | Number | What it means / does not mean |
| --- | --- | --- |
| Build context | **292.37 kB** | Transferred source context, not image bytes |
| Upstream Node image layer download | **57.28 MB** | One compressed registry layer, not the final image |
| Other base layer downloads | **3.85 MB**, **1.26 MB**, **441 B** | Additional compressed base layers; do not sum rounded layer pulls as exact installed size |
| Dockerfile frontend helper layer | **15.19 MB** | BuildKit frontend image, **not** part of final Node application runtime |
| Built UI HTML | **0.51 kB**, gzip **0.33 kB** | Frontend asset only |
| Built UI CSS | **19.69 kB**, gzip **5.01 kB** | Frontend asset only |
| Built UI JS | **130.53 kB**, gzip **47.20 kB** | Frontend asset only |
| Final application image `.Size` | **not logged** | Cannot derive exact bytes from the numbers above |

NR again logs 292.37 kB context; its whole workflow is success, 197/197 per OS and 24/24 browser. Build/smoke success proves runnable image/non-root/writable data, not a specific image byte count. These are synthetic branch heads, not final parity+notifications image measurements.

## 4. Precise minimum hosted print proposal for the workflow owner

**Do not execute locally. This is a proposed GitHub-hosted workflow edit only.** In the existing `docker` job immediately after `.github/workflows/ci.yml:94-95` build, change that one `run:` into a two-line block, preserving its current command:

```yaml
      - name: Build image
        run: |
          docker build --pull -t gateway-checkin:ci .
          docker image inspect gateway-checkin:ci --format 'image={{.Id}} size_bytes={{.Size}} os={{.Os}} arch={{.Architecture}}'
```

This uses the already-built image and starts no container/network build/pull. `.Size` is the Docker image's uncompressed content size in bytes (including inherited runtime layers), **not** compressed registry download size or incremental host disk usage with layer sharing. Retain that exact metric label when answering the user. For human-readable output, optional hosted-only next lines:

```bash
bytes=$(docker image inspect gateway-checkin:ci --format '{{.Size}}')
awk -v b="$bytes" 'BEGIN {printf "image_size_bytes=%s image_size_MiB=%.2f\n", b, b/1048576}'
```

No new job, dependency, repeated build, runtime package or uploaded image is needed. p3/coordinator owns any authorized workflow change and its full PR CI, particularly while adding extension E2E. Recheck the actual final main Dockerfile/workflow/package allowlist and exact main run before giving a final integrated image size or extension deliverable claim.

## 5. Coordinator handoff

Sent the exact no-local-build recommendation to **wA6:p9** while preflight was running. Keep this research note local to the owned task until the next substantive authorized commit/record batch; do not push another records-only CI cycle for these observations. Next step is coordinator-notified #7 synchronization with immutable new pins, not an unapproved delivery rewrite.
