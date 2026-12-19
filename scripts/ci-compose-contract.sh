#!/usr/bin/env bash
# GitHub-hosted source/config validation only; never print expanded credentials.
set -euo pipefail
unset COMPOSE_FILE COMPOSE_PROFILES GATEWAY_IMAGE GATEWAY_BUILD_IMAGE GATEWAY_CONTAINER_NAME GATEWAY_RESTART GATEWAY_BIND_HOST GATEWAY_PORT PORT TZ_DEFAULT ADMIN_PASSWORD ALLOWED_HOSTS APP_SECRET
pull="$RUNNER_TEMP/gateway-compose-pull.json"
custom="$RUNNER_TEMP/gateway-compose-custom.json"
build_yaml="$RUNNER_TEMP/docker-compose.build-check.yaml"
build="$RUNNER_TEMP/gateway-compose-build.json"

printf 'Compose contract: single-file default pull mode (no Watchtower)\n'
test ! -e docker-compose.yml
test ! -e docker-compose.build.yml
test ! -e docker-compose.build.yaml
docker compose --env-file /dev/null -p gateway-compose-ci -f docker-compose.yaml config --format json > "$pull"
jq -e '
  (.services | keys) == ["gateway-checkin"] and
  .services["gateway-checkin"] as $app |
  $app.image == "ghcr.io/azurekiln2333/azurekiln-gateway-checkin:latest" and
  ($app | has("build") | not) and $app.container_name == "gateway-checkin" and
  $app.restart == "unless-stopped" and
  $app.environment.HOST == "0.0.0.0" and $app.environment.PORT == "8765" and
  $app.environment.DATA_DIR == "/data" and $app.environment.TZ_DEFAULT == "Asia/Shanghai" and
  $app.ports[0].host_ip == "127.0.0.1" and $app.ports[0].published == "21831" and $app.ports[0].target == 8765 and
  any($app.volumes[]; .type == "volume" and .source == "gateway-data" and .target == "/data") and
  (.volumes | has("gateway-data")) and
  (($app.labels // {}) | keys | length == 0)
' "$pull" > /dev/null

printf 'Compose contract: custom overrides\n'
GATEWAY_IMAGE=ghcr.io/example/synthetic:fixed GATEWAY_BIND_HOST=127.0.0.2 GATEWAY_PORT=18765 PORT=8766 GATEWAY_RESTART=on-failure ADMIN_PASSWORD=synthetic-ci-password ALLOWED_HOSTS=synthetic-ci.example docker compose --env-file /dev/null -p gateway-compose-ci -f docker-compose.yaml config --format json > "$custom"
jq -e '
  (.services | keys) == ["gateway-checkin"] and
  .services["gateway-checkin"] as $app |
  $app.image == "ghcr.io/example/synthetic:fixed" and $app.restart == "on-failure" and
  $app.ports[0].host_ip == "127.0.0.2" and $app.ports[0].published == "18765" and $app.ports[0].target == 8766 and
  $app.environment.PORT == "8766" and $app.environment.DATA_DIR == "/data" and
  $app.environment.ADMIN_PASSWORD == "synthetic-ci-password" and $app.environment.ALLOWED_HOSTS == "synthetic-ci.example"
' "$custom" > /dev/null

printf 'Compose contract: uncommented inline local-build block\n'
sed -E \
  -e 's/^    image: \$\{GATEWAY_IMAGE:-/# image: ${GATEWAY_IMAGE:-/' \
  -e 's/^    # (image: \$\{GATEWAY_BUILD_IMAGE:-|pull_policy: build|build:|  context: \.|  dockerfile: Dockerfile)/    \1/' \
  docker-compose.yaml > "$build_yaml"
docker compose --env-file /dev/null --project-directory "$GITHUB_WORKSPACE" -p gateway-compose-ci -f "$build_yaml" config --format json > "$build"
jq -e --arg root "$GITHUB_WORKSPACE" '
  (.services | keys) == ["gateway-checkin"] and
  .services["gateway-checkin"] as $app |
  $app.image == "gateway-checkin:local" and $app.pull_policy == "build" and
  $app.build.context == $root and $app.build.dockerfile == "Dockerfile" and
  $app.environment.DATA_DIR == "/data" and $app.environment.TZ_DEFAULT == "Asia/Shanghai" and
  any($app.volumes[]; .type == "volume" and .source == "gateway-data" and .target == "/data") and
  $app.ports[0].host_ip == "127.0.0.1" and $app.ports[0].published == "21831" and $app.ports[0].target == 8765
' "$build" > /dev/null

printf 'Single-file Compose pull, override, and inline build contracts passed\n'
