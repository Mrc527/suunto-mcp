#!/usr/bin/env bash
# Pull deploys of the MCP for Suunto service, for a server that GitHub cannot reach over SSH.
#
# The CI/CD pipeline publishes each push to main as <repository>:latest. A systemd timer runs
# "pull-deploy.sh check" in this folder every minute: when :latest has a new digest, it installs
# the deploy files from that image (the same ones the SSH deploy copies) and runs
#   deploy.sh deploy <repository>@sha256:<digest> <revision>
# with nothing on stdin, so .env keeps all its values except the SUUNTO_MCP_IMAGE line. The
# repository is the one of the image in .env; the registry login is this user's own (docker login).
#
# As the user that owns this folder (for example: sudo -iu deploy, then cd suunto-mcp):
#   ./pull-deploy.sh check      deploy <repository>:latest if it is new (what the timer runs)
#   ./pull-deploy.sh rollback   deploy.sh rollback, then keep the timer from deploying the version
#                               that ran before until a newer one is published
# As root:
#   ./pull-deploy.sh install-timer   install and start the timer for this folder
#   ./pull-deploy.sh remove-timer    stop and remove it
#
# Only an image that never ran here is deployed, so a rollback or a deploy by hand (./deploy.sh
# deploy <image>@sha256:<digest>) stays until a newer image is published. A deploy that fails is
# not tried again: its digest goes to .deploy/pull-skip, which the next successful deploy of a
# newer image clears (delete the file to try that digest again). The output of each deploy goes to
# .deploy/deploy.log and the journal (journalctl -u suunto-mcp-pull-deploy).

set -euo pipefail
umask 077

SERVICE=suunto-mcp
IMAGE_VAR=SUUNTO_MCP_IMAGE
STATE_DIR=.deploy
SKIP=$STATE_DIR/pull-skip
LOG_FILE=$STATE_DIR/deploy.log
HISTORY=$STATE_DIR/history
UNIT=$SERVICE-pull-deploy
UNIT_DIR=${SYSTEMD_UNIT_DIR:-/etc/systemd/system}
# What .github/scripts/ssh-deploy.sh copies, and this script.
FILES=(compose.yml deploy.sh .env.example pull-deploy.sh)
IMAGE_RE='^[a-z0-9][a-z0-9._:/-]*@sha256:[0-9a-f]{64}$'
WORK=""

# shellcheck disable=SC2329 # run by the EXIT trap
cleanup() {
  if [ -n "$WORK" ]; then rm -rf "$WORK"; fi
}
trap cleanup EXIT

log() { printf '[pull-deploy] %s\n' "$*"; }
# Also in deploy.log, next to the output of deploy.sh.
note() {
  log "$*"
  printf '[pull-deploy] %s %s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$*" >>"$LOG_FILE"
}
die() {
  printf '[pull-deploy] error: %s\n' "$*" >&2
  exit 1
}

usage() {
  cat <<'EOF'
Usage: pull-deploy.sh <command>

  check           deploy <repository>:latest if it is new (run by the timer every minute)
  rollback        switch back to the previous version and stop deploying the current one
  install-timer   (as root) install and start the systemd timer for this folder
  remove-timer    (as root) stop and remove it
EOF
}

# Value of KEY in .env (same rules as env_get in deploy.sh).
env_get() {
  local line
  line=$(grep -E "^$1=" .env | tail -n 1) || true
  line=${line#*=}
  line=${line%$'\r'}
  line=${line%\"}
  line=${line#\"}
  line=${line%\'}
  line=${line#\'}
  printf '%s' "$line"
}

preflight() {
  [ -O . ] || die "run this as the user that owns $PWD (for example: sudo -iu deploy), not as $(id -un)"
  command -v docker >/dev/null 2>&1 || die "docker is not installed on this server"
  command -v flock >/dev/null 2>&1 || die "flock is missing (package util-linux)"
  [ -f .env ] || die "$PWD/.env does not exist. Set the server up first (see 'One-time setup' in README.md)."
  mkdir -p "$STATE_DIR"
}

# The repository of the image in .env, without tag and digest.
current_repository() {
  local current=$1 repo last
  [[ $current =~ $IMAGE_RE ]] ||
    die "$IMAGE_VAR in .env is not an image pinned by digest. Deploy once by hand: ./deploy.sh deploy ghcr.io/<owner>/$SERVICE@sha256:<digest>"
  repo=${current%@*}
  last=${repo##*/}
  if [[ $last == *:* ]]; then repo=${repo%:*}; fi
  printf '%s' "$repo"
}

skip_has() { [ -f "$SKIP" ] && grep -qxF -- "$1" "$SKIP"; }
skip_add() { skip_has "$1" || printf '%s\n' "$1" >>"$SKIP"; }
# Whether deploy.sh recorded the digest as deployed here: a later image was then chosen on purpose.
deployed_before() {
  [ -f "$HISTORY" ] && awk -F '\t' -v d="$1" '$4 == "deployed" && substr($2, length($2) - length(d) + 1) == d { f = 1 } END { exit !f }' "$HISTORY"
}

# Replace a file by renaming a complete copy over it: a script that is running keeps reading the
# old file.
install_file() {
  local src=$1 dest=$2 tmp mode=644
  if [ -x "$src" ]; then mode=755; fi
  tmp=$(mktemp "$dest.XXXXXX")
  cat "$src" >"$tmp"
  chmod "$mode" "$tmp"
  mv -f "$tmp" "$dest"
}

# Copy the deploy files out of IMAGE into $WORK/server. Returns 2 when the image lacks them, 1 on
# another error (Docker itself), which the next check tries again.
extract_files() {
  local image=$1 cid f out rc=0
  cid=$(docker create "$image") || return 1
  out=$(docker cp "$cid:/app/deploy/server" "$WORK/" 2>&1) || rc=1
  # -v: the image declares a volume, which docker create made for this container.
  docker rm -v "$cid" >/dev/null 2>&1 || true
  if [ "$rc" -ne 0 ]; then
    if grep -qiE 'could not find|no such file' <<<"$out"; then return 2; fi
    printf '%s\n' "$out" >&2
    return 1
  fi
  for f in "${FILES[@]}"; do [ -f "$WORK/server/$f" ] || return 2; done
}

cmd_check() {
  local current repo out digest image revision f rc
  preflight
  # A check or a rollback is already running: the next minute's check sees what it did.
  exec 8>"$STATE_DIR/pull.lock"
  flock -n 8 || return 0
  current=$(env_get "$IMAGE_VAR")
  repo=$(current_repository "$current")
  out=$(docker pull "$repo:latest" 2>&1) || die "cannot pull $repo:latest: $(tail -n 1 <<<"$out")"
  digest=$(sed -n 's/^Digest: \(sha256:[0-9a-f]\{64\}\)$/\1/p' <<<"$out" | tail -n 1)
  [ -n "$digest" ] || die "docker pull did not report the digest of $repo:latest"
  image=$repo@$digest
  if [ "$image" = "$current" ] || skip_has "$digest" || deployed_before "$digest"; then return 0; fi

  note "new image on the registry: $image"
  WORK=$(mktemp -d)
  rc=0
  extract_files "$image" || rc=$?
  if [ "$rc" -eq 2 ]; then
    skip_add "$digest"
    die "the image $image has no complete /app/deploy/server folder, so it is not deployed (an image built before pull deploys?). Its digest is in $SKIP."
  fi
  [ "$rc" -eq 0 ] || die "cannot copy the deploy files out of $image; the next check tries again"
  for f in "${FILES[@]}"; do install_file "$WORK/server/$f" "$f"; done
  revision=$(docker image inspect --format '{{index .Config.Labels "org.opencontainers.image.revision"}}' "$image" 2>/dev/null) || revision=""
  [[ $revision =~ ^[A-Za-z0-9._-]{1,80}$ ]] || revision=pull
  if bash ./deploy.sh deploy "$image" "$revision" </dev/null; then
    rm -f "$SKIP"
    return 0
  fi
  skip_add "$digest"
  note "the deploy of $image failed (see above and $LOG_FILE). It is not tried again until a newer image is published; to try it again now, delete $SKIP."
  exit 1
}

cmd_rollback() {
  local current
  preflight
  exec 8>"$STATE_DIR/pull.lock"
  flock -w 900 8 || die "a check or a deploy is still running; try again later"
  current=$(env_get "$IMAGE_VAR")
  bash ./deploy.sh rollback </dev/null
  if [[ $current =~ $IMAGE_RE ]]; then
    skip_add "${current##*@}"
    note "rolled back: the timer does not deploy $current again, only a newer image. To go forward to it now: ./deploy.sh deploy $current"
  fi
}

cmd_install_timer() {
  local dir owner bash_path tmp
  [ "$(id -u)" -eq 0 ] || die "install-timer needs root: sudo ./pull-deploy.sh install-timer"
  command -v systemctl >/dev/null 2>&1 || die "this server has no systemd"
  dir=$(pwd -P)
  # systemd gives % and spaces in unit files a meaning of their own.
  [[ $dir =~ ^/[A-Za-z0-9._/-]+$ ]] || die "the folder $dir has characters a systemd unit cannot hold; use a path of letters, digits and . _ / -"
  owner=$(stat -c %U .)
  [ "$owner" != root ] || die "$dir belongs to root. It must belong to the user that runs the deploys (for example: chown -R deploy: $dir)"
  [ -f compose.yml ] && [ -f deploy.sh ] && [ -f .env ] || die "$dir must hold compose.yml, deploy.sh and .env of a deployed service"
  bash_path=$(command -v bash)

  tmp=$(mktemp "$UNIT_DIR/.$UNIT.XXXXXX")
  cat >"$tmp" <<EOF
# Written by $dir/pull-deploy.sh install-timer.
[Unit]
Description=Deploy new images of $SERVICE in $dir
Wants=network-online.target
After=network-online.target docker.service

[Service]
Type=oneshot
User=$owner
WorkingDirectory=$dir
ExecStart=$bash_path $dir/pull-deploy.sh check
# A deploy waits for the health check, and for the switch back when that fails.
TimeoutStartSec=30min
EOF
  chmod 644 "$tmp"
  mv -f "$tmp" "$UNIT_DIR/$UNIT.service"

  tmp=$(mktemp "$UNIT_DIR/.$UNIT.XXXXXX")
  cat >"$tmp" <<EOF
# Written by $dir/pull-deploy.sh install-timer.
[Unit]
Description=Check the registry for new images of $SERVICE every minute

[Timer]
OnCalendar=minutely
AccuracySec=5s

[Install]
WantedBy=timers.target
EOF
  chmod 644 "$tmp"
  mv -f "$tmp" "$UNIT_DIR/$UNIT.timer"

  systemctl daemon-reload
  systemctl enable --now "$UNIT.timer"
  log "the timer $UNIT.timer runs 'pull-deploy.sh check' as $owner in $dir every minute"
  log "follow it with: journalctl -u $UNIT.service -f"
}

cmd_remove_timer() {
  local state waited=""
  [ "$(id -u)" -eq 0 ] || die "remove-timer needs root: sudo ./pull-deploy.sh remove-timer"
  systemctl disable --now "$UNIT.timer" 2>/dev/null || true
  # Stopping a running deploy would leave the service half switched: let it finish. A running
  # oneshot service is "activating", which systemctl is-active does not count as active.
  while :; do
    state=$(systemctl show -p ActiveState --value "$UNIT.service" 2>/dev/null) || state=""
    case $state in
      activating | active | deactivating | reloading) ;;
      *) break ;;
    esac
    if [ -z "$waited" ]; then log "waiting for the running check or deploy to finish"; fi
    waited=1
    sleep 5
  done
  rm -f "$UNIT_DIR/$UNIT.timer" "$UNIT_DIR/$UNIT.service"
  systemctl daemon-reload
  systemctl reset-failed "$UNIT.service" "$UNIT.timer" 2>/dev/null || true
  log "removed $UNIT.timer: this server no longer deploys new images by itself"
}

main() {
  cd "$(dirname "${BASH_SOURCE[0]}")"
  local cmd=${1:-help}
  case $cmd in
    check) cmd_check ;;
    rollback) cmd_rollback ;;
    install-timer) cmd_install_timer ;;
    remove-timer) cmd_remove_timer ;;
    help | -h | --help) usage ;;
    *)
      usage >&2
      exit 2
      ;;
  esac
}

# Keep this on one line, as in deploy.sh: a check replaces this file while it runs.
main "$@"; exit $?
