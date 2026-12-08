#!/usr/bin/env bash
# GitHub-hosted source/config validation only; never print expanded credentials.
set -euo pipefail
unset COMPOSE_FILE COMPOSE_PROFILES GATEWAY_IMAGE GATEWAY_BUILD_IMAGE GATEWAY_CONTAINER_NAME GATEWAY_RESTART GATEWAY_BIND_HOST GATEWAY_PORT GATEWAY_AUTO_UPDATE GATEWAY_WATCHTOWER_SCOPE WATCHTOWER_IMAGE WATCHTOWER_RESTART WATCHTOWER_POLL_INTERVAL WATCHTOWER_CLEANUP DOCKER_SOCKET PORT TZ_DEFAULT ADMIN_PASSWORD ALLOWED_HOSTS APP_SECRET
pull="$RUNNER_TEMP/gateway-compose-pull.json"
build="$RUNNER_TEMP/gateway-compose-build.json"
docker compose --env-file /dev/null -p gateway-compose-ci -f docker-compose.yml config --format json > "$pull"
docker compose --env-file /dev/null -p gateway-compose-ci -f docker-compose.yml -f docker-compose.build.yml config --format json > "$build"
jq -e '
  .services["gateway-checkin"] as $app | .services.watchtower as $wt |
  $app.image == "ghcr.io/azurekiln2333/azurekiln-gateway-checkin:latest" and
  ($app | has("build") | not) and $app.container_name == "gateway-checkin" and
  $app.restart == "unless-stopped" and
  $app.environment.HOST == "0.0.0.0" and $app.environment.PORT == "8765" and
  $app.environment.DATA_DIR == "/data" and $app.environment.TZ_DEFAULT == "Asia/Shanghai" and
  $app.ports[0].host_ip == "127.0.0.1" and $app.ports[0].published == "8765" and $app.ports[0].target == 8765 and
  any($app.volumes[]; .type == "volume" and .source == "gateway-data" and .target == "/data") and
  (.volumes | has("gateway-data")) and
  $app.labels["com.centurylinklabs.watchtower.enable"] == "true" and
  $app.labels["com.centurylinklabs.watchtower.scope"] == "azurekiln-gateway-checkin" and
  $wt.image == "nickfedor/watchtower:1.23.2" and
  $wt.environment.WATCHTOWER_LABEL_ENABLE == "true" and
  $wt.environment.WATCHTOWER_SCOPE == "azurekiln-gateway-checkin" and
  $wt.environment.WATCHTOWER_POLL_INTERVAL == "600" and
  $wt.labels["com.centurylinklabs.watchtower.enable"] == "false" and
  $wt.labels["com.centurylinklabs.watchtower.scope"] == $wt.environment.WATCHTOWER_SCOPE and
  (($wt.profiles // []) | length == 0) and
  ([.services[] | select(.labels["com.centurylinklabs.watchtower.enable"] == "true")] | length == 1)
' "$pull" > /dev/null
jq -e --arg root "$GITHUB_WORKSPACE" '
  .services["gateway-checkin"] as $app | .services.watchtower as $wt |
  $app.image == "gateway-checkin:local" and $app.pull_policy == "build" and
  $app.build.context == $root and $app.build.dockerfile == "Dockerfile" and
  $app.labels["com.centurylinklabs.watchtower.enable"] == "false" and
  (($app.profiles // []) | length == 0) and $wt.profiles == ["auto-update"] and
  $wt.environment.WATCHTOWER_LABEL_ENABLE == "true" and
  $wt.labels["com.centurylinklabs.watchtower.enable"] == "false" and
  $app.environment.DATA_DIR == "/data" and
  any($app.volumes[]; .type == "volume" and .source == "gateway-data" and .target == "/data") and
  $app.ports[0].host_ip == "127.0.0.1" and $app.ports[0].published == "8765" and $app.ports[0].target == 8765
' "$build" > /dev/null
GATEWAY_PORT=18765 PORT=18766 GATEWAY_WATCHTOWER_SCOPE=synthetic-ci-scope WATCHTOWER_POLL_INTERVAL=123 \
  docker compose --env-file /dev/null -p gateway-compose-ci -f docker-compose.yml config --format json \
  | jq -e '
    .services["gateway-checkin"] as $app | .services.watchtower as $wt |
    $app.ports[0].published == "18765" and $app.ports[0].target == 18766 and
    $app.environment.PORT == "18766" and
    $app.labels["com.centurylinklabs.watchtower.scope"] == "synthetic-ci-scope" and
    $wt.labels["com.centurylinklabs.watchtower.scope"] == "synthetic-ci-scope" and
    $wt.environment.WATCHTOWER_SCOPE == "synthetic-ci-scope" and
    $wt.environment.WATCHTOWER_POLL_INTERVAL == "123" and
    $wt.environment.WATCHTOWER_LABEL_ENABLE == "true"
  ' > /dev/null
printf 'Compose pull/build contracts and scoped synthetic overrides passed\n'
