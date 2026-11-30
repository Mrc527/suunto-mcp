#!/usr/bin/env bash
# Runner side of the deploy, used by .github/workflows/ci.yml.
#
#   ssh-deploy.sh setup                          write the SSH key, pinned host key and config,
#                                                then check that the server answers
#   ssh-deploy.sh deploy <image>@<digest> <rev>  copy deploy/server to the server and run
#                                                deploy.sh there
#   ssh-deploy.sh rollback                       run "deploy.sh rollback" on the server
#   ssh-deploy.sh check-url <https://host>       wait until the public URL serves this app
#   ssh-deploy.sh wait-revision <https://host> <rev> [build]
#                                                pull mode (DEPLOY_MODE=pull): wait until the
#                                                server deployed the image of this build by itself
#
# Settings come from environment variables:
#   DEPLOY_SSH_KEY, DEPLOY_KNOWN_HOSTS   (secrets) private key and output of ssh-keyscan
#   DEPLOY_HOST, DEPLOY_USER, DEPLOY_PORT, DEPLOY_PATH
#   REGISTRY_USER, REGISTRY_TOKEN        short-lived login the server uses to pull the image
#   SUUNTO_CLIENT_ID, SUUNTO_CLIENT_SECRET, SUUNTO_SUBSCRIPTION_KEY
#                                        (optional secrets) the Suunto app keys; deploy.sh writes
#                                        them to .env on the server. All three or none.
#   SETUP_DOMAIN, SETUP_ADMIN_EMAIL, SETUP_ADMIN_PASSWORD
#                                        (optional) first deploy only: deploy.sh creates .env
#                                        with them when the server has none yet
#   SUUNTO_CALLS_PER_MINUTE, SUUNTO_CALLS_PER_USER_PER_DAY, SUUNTO_CALLS_PER_USER_PER_WEEK
#                                        (optional) call limits; deploy.sh writes them to .env
set -euo pipefail

IMAGE_RE='^[a-z0-9][a-z0-9._:/-]*@sha256:[0-9a-f]{64}$'

# One-line error annotation in the GitHub log, then stop.
fail() {
  local msg=${1//$'\n'/ }
  echo "::error title=Deploy::$msg"
  exit 1
}

ssh_target() { ssh -F "${DEPLOY_SSH_CONFIG:?run setup first}" deploy-target "$@"; }

remote_dir() {
  local dir=${DEPLOY_PATH:-suunto-mcp}
  dir=${dir#\~/}
  [[ $dir =~ ^[A-Za-z0-9._/-]+$ ]] || fail "DEPLOY_PATH may only contain letters, digits and . _ / - (got: $dir)"
  printf '%s' "$dir"
}

# Output from the server is not trusted: stop GitHub from reading workflow commands in it.
run_untrusted() {
  local token rc=0
  token=$(od -An -N16 -tx1 /dev/urandom | tr -d ' \n')
  echo "::stop-commands::$token"
  "$@" || rc=$?
  # Start on a new line in case the server output did not end with one.
  printf '\n::%s::\n' "$token"
  return "$rc"
}

summary() {
  if [ -n "${GITHUB_STEP_SUMMARY:-}" ]; then printf '%s\n' "$@" >>"$GITHUB_STEP_SUMMARY"; fi
}

# The Suunto app keys from the optional GitHub secrets. Spaces and line breaks around a value
# (easy to paste by mistake) are removed. All three or none: the service does not start with only
# some of them. The values are secrets, so no message ever shows them.
SUUNTO_KEYS_SET=0
check_suunto_keys() {
  local name value
  for name in SUUNTO_CLIENT_ID SUUNTO_CLIENT_SECRET SUUNTO_SUBSCRIPTION_KEY; do
    value=${!name:-}
    value=${value#"${value%%[![:space:]]*}"}
    value=${value%"${value##*[![:space:]]}"}
    case $value in
      *[[:space:]]* | *"'"*) fail "The secret $name contains a space, a line break or a ' character. Save it again without them." ;;
    esac
    if [ "${#value}" -gt 512 ]; then fail "The secret $name is longer than 512 characters."; fi
    printf -v "$name" '%s' "$value"
    if [ -n "$value" ]; then SUUNTO_KEYS_SET=$((SUUNTO_KEYS_SET + 1)); fi
  done
  if [ "$SUUNTO_KEYS_SET" -ne 0 ] && [ "$SUUNTO_KEYS_SET" -ne 3 ]; then
    fail "Only some of the Suunto secrets are set. Set all three (SUUNTO_CLIENT_ID, SUUNTO_CLIENT_SECRET, SUUNTO_SUBSCRIPTION_KEY), or none and keep the keys in .env on the server."
  fi
}

# Read "public url: https://..." from the server log and expose it as the step output "url".
export_url() {
  local url
  url=$(sed -n 's#^\[deploy\] public url: \(https://[A-Za-z0-9.-]*\(:[0-9]*\)\{0,1\}\)$#\1#p' "$1" | tail -n 1)
  if [ -n "$url" ]; then
    if [ -n "${GITHUB_OUTPUT:-}" ]; then echo "url=$url" >>"$GITHUB_OUTPUT"; fi
    summary "- Public URL: $url (MCP endpoint: $url/mcp)"
  else
    echo "::warning title=Deploy::The server did not report its public URL, so the public check is skipped."
  fi
}

cmd_setup() {
  local host=${DEPLOY_HOST:-} user=${DEPLOY_USER:-} port=${DEPLOY_PORT:-22} dir lookup out="" attempt
  [ -n "${DEPLOY_SSH_KEY:-}" ] || fail "The secret DEPLOY_SSH_KEY is not set. See 'Deploy with GitHub Actions' in README.md."
  [ -n "${DEPLOY_KNOWN_HOSTS:-}" ] || fail "The secret DEPLOY_KNOWN_HOSTS is not set. See 'Deploy with GitHub Actions' in README.md."
  [[ $host =~ ^[A-Za-z0-9.-]+$ ]] || fail "DEPLOY_HOST is not a valid host name: '$host'"
  [[ $user =~ ^[A-Za-z0-9._][A-Za-z0-9._-]*$ ]] || fail "DEPLOY_USER is not a valid user name: '$user'"
  [[ $port =~ ^[0-9]{1,5}$ ]] || fail "DEPLOY_PORT is not a port number: '$port'"

  dir="${RUNNER_TEMP:?}/deploy-ssh"
  rm -rf "$dir"
  mkdir -m 700 "$dir"
  (
    umask 077
    printf '%s\n' "$DEPLOY_SSH_KEY" | tr -d '\r' >"$dir/id_deploy"
    printf '%s\n' "$DEPLOY_KNOWN_HOSTS" | tr -d '\r' >"$dir/known_hosts"
  )
  ssh-keygen -y -P '' -f "$dir/id_deploy" >/dev/null 2>&1 ||
    fail "DEPLOY_SSH_KEY is not a valid private key, or it has a passphrase (use a key without one)."
  lookup=$host
  if [ "$port" != 22 ]; then lookup="[$host]:$port"; fi
  ssh-keygen -F "$lookup" -f "$dir/known_hosts" >/dev/null 2>&1 ||
    fail "DEPLOY_KNOWN_HOSTS has no host key for $lookup. Save the output of: ssh-keyscan -p $port $host (and check its fingerprint)."

  cat >"$dir/config" <<EOF
Host deploy-target
  HostName $host
  Port $port
  User $user
  IdentityFile "$dir/id_deploy"
  IdentitiesOnly yes
  IdentityAgent none
  UserKnownHostsFile "$dir/known_hosts"
  GlobalKnownHostsFile /dev/null
  StrictHostKeyChecking yes
  UpdateHostKeys no
  CheckHostIP no
  BatchMode yes
  ConnectTimeout 20
  ServerAliveInterval 15
  ServerAliveCountMax 8
  LogLevel ERROR
EOF
  chmod 600 "$dir/config"
  export DEPLOY_SSH_CONFIG="$dir/config"
  if [ -n "${GITHUB_ENV:-}" ]; then echo "DEPLOY_SSH_CONFIG=$DEPLOY_SSH_CONFIG" >>"$GITHUB_ENV"; fi

  for attempt in 1 2 3; do
    if out=$(ssh_target 'echo connected' 2>&1 </dev/null); then
      echo "SSH connection to $user@$host:$port works."
      return 0
    fi
    echo "SSH attempt $attempt failed: ${out//$'\n'/ }"
    case $out in
      *"Host key verification failed"* | *"Permission denied"* | *"REMOTE HOST IDENTIFICATION HAS CHANGED"*) break ;;
    esac
    sleep $((attempt * 10))
  done
  case $out in
    *"Host key verification failed"* | *"IDENTIFICATION HAS CHANGED"*)
      fail "The server's host key does not match DEPLOY_KNOWN_HOSTS. If you changed the server, update the secret with fresh ssh-keyscan output." ;;
    *"Permission denied"*)
      fail "The server refused the key. Add the public key of DEPLOY_SSH_KEY to ~$user/.ssh/authorized_keys on $host." ;;
    *) fail "Cannot connect to $user@$host:$port: $out" ;;
  esac
}

cmd_deploy() {
  local image=${1:-} revision=${2:-} dir log rc=0
  [[ $image =~ $IMAGE_RE ]] || fail "Invalid image reference: '$image'"
  [[ $revision =~ ^[A-Za-z0-9._-]{1,80}$ ]] || fail "Invalid revision: '$revision'"
  dir=$(remote_dir)
  check_suunto_keys
  if [ "$SUUNTO_KEYS_SET" -eq 3 ]; then
    echo "The Suunto app keys from the GitHub secrets go to the server's .env."
  else
    echo "No Suunto secrets in GitHub: the server keeps the Suunto app keys of its .env."
  fi

  echo "Copying deploy/server to $DEPLOY_HOST:$dir"
  tar -C deploy/server -cf - compose.yml deploy.sh .env.example pull-deploy.sh |
    run_untrusted ssh_target "mkdir -p -- '$dir' && tar -xf - -C '$dir'" ||
    fail "Could not copy the deploy files to the server."

  echo "Running deploy.sh on the server"
  log=$(mktemp)
  # Secrets travel on stdin, never on a command line: registry login, then the Suunto app keys.
  for limit in "${SUUNTO_CALLS_PER_MINUTE:-}" "${SUUNTO_CALLS_PER_USER_PER_DAY:-}" "${SUUNTO_CALLS_PER_USER_PER_WEEK:-}"; do
    [[ -z $limit || $limit =~ ^[0-9]{1,7}$ ]] || fail "A SUUNTO_CALLS_* variable is not a whole number of 0 or more: '$limit'"
  done
  printf '%s\n%s\n%s\n%s\n%s\n%s\n%s\n%s\n%s\n%s\n%s\n' "${REGISTRY_USER:-}" "${REGISTRY_TOKEN:-}" \
    "${SUUNTO_CLIENT_ID:-}" "${SUUNTO_CLIENT_SECRET:-}" "${SUUNTO_SUBSCRIPTION_KEY:-}" \
    "${SETUP_DOMAIN:-}" "${SETUP_ADMIN_EMAIL:-}" "${SETUP_ADMIN_PASSWORD:-}" \
    "${SUUNTO_CALLS_PER_MINUTE:-}" "${SUUNTO_CALLS_PER_USER_PER_DAY:-}" "${SUUNTO_CALLS_PER_USER_PER_WEEK:-}" |
    run_untrusted ssh_target "cd -- '$dir' && bash ./deploy.sh deploy '$image' '$revision'" 2>&1 | tee "$log" || rc=$?
  summary "### Deploy to $DEPLOY_HOST" "- Image: \`$image\`" "- Revision: \`$revision\`"
  if [ "$SUUNTO_KEYS_SET" -eq 3 ]; then
    summary "- Suunto app keys: from the GitHub secrets"
  else
    summary "- Suunto app keys: kept in the server's .env"
  fi
  export_url "$log"
  rm -f "$log"
  if [ "$rc" -eq 255 ]; then
    summary "- Result: **unknown**, the SSH connection was lost"
    fail "Lost the SSH connection during the deploy. The server finishes the deploy on its own: check './deploy.sh status' and .deploy/deploy.log there, or run the workflow again."
  fi
  if [ "$rc" -ne 0 ]; then
    summary "- Result: **failed** (see the job log; the server keeps or restores the previous version)"
    fail "The deploy failed on the server (exit code $rc). See the log above."
  fi
  summary "- Result: deployed and healthy"
}

cmd_rollback() {
  local dir log rc=0
  dir=$(remote_dir)
  log=$(mktemp)
  printf '%s\n%s\n' "${REGISTRY_USER:-}" "${REGISTRY_TOKEN:-}" |
    run_untrusted ssh_target "cd -- '$dir' && bash ./deploy.sh rollback" 2>&1 | tee "$log" || rc=$?
  summary "### Rollback on $DEPLOY_HOST"
  export_url "$log"
  rm -f "$log"
  [ "$rc" -ne 255 ] || fail "Lost the SSH connection during the rollback. The server finishes it on its own: check './deploy.sh status' there."
  [ "$rc" -eq 0 ] || fail "The rollback failed on the server (exit code $rc). See the log above."
  summary "- Result: the previous version is running"
}

cmd_check_url() {
  local url=${1%/} body="" meta issuer attempt
  [[ $url =~ ^https://[A-Za-z0-9.-]+(:[0-9]+)?$ ]] || fail "Not a public https URL: '$url'"
  for attempt in $(seq 1 12); do
    body=$(curl -fsS --max-time 10 "$url/healthz" 2>&1) || true
    # The answer comes from the internet: print it on one short line only.
    body=${body//$'\n'/ }
    body=${body:0:300}
    if jq -e '.status == "ok"' >/dev/null 2>&1 <<<"$body"; then
      meta=$(curl -fsS --max-time 10 "$url/.well-known/oauth-authorization-server") ||
        fail "$url/healthz works but the OAuth metadata does not. Check the reverse proxy."
      issuer=$(jq -r '.issuer // empty' <<<"$meta")
      [ "${issuer%/}" = "$url" ] ||
        fail "$url answers with OAuth issuer '$issuer'. The reverse proxy may forward this host name to another service."
      echo "$url is up: $body"
      summary "- Public check: $url/healthz answers"
      return 0
    fi
    echo "Attempt $attempt: $url/healthz is not answering yet ($body)"
    sleep 5
  done
  fail "The service runs on the server, but $url/healthz does not answer from the internet. Check DNS, the firewall and the reverse proxy for this host name."
}

# Pull mode: the server checks the registry every minute and deploys :latest itself. Wait until
# its /healthz reports this commit and this build (a re-run builds the same commit again), and
# keeps reporting it: deploy.sh switches back when the new version fails after it started. Only
# values that look like a revision or a build are ever printed.
cmd_wait_revision() {
  local url=${1%/} want=${2:-} build=${3:-} stable=${PULL_STABLE_SECONDS:-60} poll=${PULL_POLL_SECONDS:-15}
  local deadline hard body rev got first=""
  [[ $url =~ ^https://[A-Za-z0-9.-]+(:[0-9]+)?$ ]] || fail "Not a public https URL: '$url'"
  [[ $want =~ ^[0-9a-f]{40}$ ]] || fail "Not a commit SHA: '$want'"
  [[ -z $build || $build =~ ^[0-9]+\.[0-9]+$ ]] || fail "Not a build id: '$build'"
  deadline=$((SECONDS + ${PULL_WAIT_SECONDS:-600}))
  hard=$((deadline + stable))
  echo "Waiting until $url/healthz reports revision $want${build:+ and build $build} (the server checks the registry every minute)."
  while :; do
    body=$(curl -fsS --max-time 10 "$url/healthz" 2>/dev/null) || body=""
    rev=$(jq -r 'if type == "object" then (.revision // "") else "" end' <<<"$body" 2>/dev/null) || rev=""
    got=$(jq -r 'if type == "object" then (.build // "") else "" end' <<<"$body" 2>/dev/null) || got=""
    [[ $rev =~ ^[0-9a-f]{40}$ ]] || rev=""
    [[ $got =~ ^[0-9]+\.[0-9]+$ ]] || got=""
    if [ "$rev" = "$want" ] && { [ -z "$build" ] || [ "$got" = "$build" ]; }; then
      if [ -z "$first" ]; then
        first=$SECONDS
        # Room for the whole check, also when the first match comes after the deadline.
        if [ $((first + stable + poll + 10)) -gt "$hard" ]; then hard=$((first + stable + poll + 10)); fi
        echo "$url runs revision $want. Checking that it keeps running it for ${stable}s."
      fi
      if [ $((SECONDS - first)) -ge "$stable" ]; then
        echo "$url runs revision $want."
        if [ -n "${GITHUB_OUTPUT:-}" ]; then echo "url=$url" >>"$GITHUB_OUTPUT"; fi
        summary "### Deploy (pull mode)" "- Revision: \`$want\`" "- Result: the server deployed it" "- Public URL: $url (MCP endpoint: $url/mcp)"
        return 0
      fi
    elif [ -n "$first" ] && [ -n "$rev" ]; then
      summary "### Deploy (pull mode)" "- Revision: \`$want\`" "- Result: **failed**, the server went back to the previous version"
      fail "$url ran revision $want, then revision $rev${got:+ (build $got)}: the new version failed on the server after it started, and the server went back to the previous one. It does not try this image again until a newer one is published. On the server: 'journalctl -u suunto-mcp-pull-deploy.service' and .deploy/deploy.log in the service folder."
    elif [ -z "$first" ]; then
      echo "Not yet: $url/healthz reports revision ${rev:-(none)}${got:+, build $got}."
      [ "$SECONDS" -lt "$deadline" ] || break
    fi
    [ "$SECONDS" -lt "$hard" ] || break
    sleep "$poll"
  done
  summary "### Deploy (pull mode)" "- Revision: \`$want\`" "- Result: **not deployed** within the time limit"
  fail "$url does not run revision $want${build:+ (build $build)}. On the server, in the service folder (as the deploy user): 'systemctl status suunto-mcp-pull-deploy.timer', 'journalctl -u suunto-mcp-pull-deploy.service', .deploy/deploy.log and './deploy.sh status'. A deploy that failed there is not tried again until a newer image is published (.deploy/pull-skip)."
}

cmd=${1:-}
if [ $# -gt 0 ]; then shift; fi
case $cmd in
  setup) cmd_setup ;;
  deploy) cmd_deploy "$@" ;;
  rollback) cmd_rollback ;;
  check-url) cmd_check_url "$@" ;;
  wait-revision) cmd_wait_revision "$@" ;;
  *)
    echo "usage: ssh-deploy.sh setup | deploy <image>@<digest> <revision> | rollback | check-url <url> | wait-revision <url> <revision> [build]" >&2
    exit 2
    ;;
esac
