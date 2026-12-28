#!/bin/sh
# Builds the image and runs it with compose.yaml on this computer, as a home server would.
#
# Needs Linux, Docker with compose, and curl. While it runs, ports 80, 443, 444, 2019, 13000, 13001,
# 13080 and 13081 must be free. Caddy listens on 127.0.0.1 only here; the app, as always, on all
# addresses. It uses a project, volumes and image tags of its own, and removes only those.
#
#   DMTK_TEST_IMAGE        an image to test instead of building one
#   DMTK_TEST_BUILD_FLAGS  more options for docker build, split at spaces, for example for a proxy
set -eu

root=$(CDPATH='' cd -- "$(dirname -- "$0")/../.." && pwd)
unset COMPOSE_FILE COMPOSE_PROFILES COMPOSE_PROJECT_NAME \
  DMTK_IMAGE DMTK_VERSION DMTK_PUBLIC_NAME DMTK_HOME_ADDRESS

name="dmtktest-$$"
port=13000
public_port=13080
site=dm.dmtk.test
home="http://127.0.0.1:$port"
public="https://$site"
password='docker test password'
work=''
failures=0

say() { printf '\n== %s\n' "$1"; }
die() { printf 'FAIL %s\n' "$1" >&2; exit 1; }
check() {
  what=$1
  shift
  if "$@"; then
    printf 'ok   %s\n' "$what"
  else
    printf 'FAIL %s\n' "$what"
    failures=$((failures + 1))
  fi
}
is() { [ "$1" = "$2" ]; }
has() { grep -qF -- "$2" "$1"; }
lacks() { ! grep -qF -- "$2" "$1"; }

dc() {
  docker compose --project-directory "$work" --env-file "$work/env" -p "$name" \
    -f "$root/compose.yaml" -f "$work/override.json" "$@"
}

cleanup() {
  status=$?
  trap - EXIT INT TERM
  set +e
  if [ -n "$work" ]; then
    if [ -f "$work/override.json" ]; then
      if [ "$status" != 0 ] || [ "$failures" != 0 ]; then
        say 'Logs'
        dc --profile public logs --tail 40
      fi
      dc --profile public down --volumes --remove-orphans --timeout 10
    fi
    docker image rm "$name:a" "$name:b" >/dev/null 2>&1
    rm -rf -- "${work:?}"
  fi
  exit "$status"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

listening() {
  hex=$(printf '%04X' "$1")
  cat /proc/net/tcp /proc/net/tcp6 2>/dev/null |
    awk -v port="$hex" '$4 == "0A" { split($2, a, ":"); if (a[2] == port) found = 1 } END { exit !found }'
}
for p in 80 443 444 2019 "$port" $((port + 1)) "$public_port" $((public_port + 1)); do
  if listening "$p"; then die "Port $p is in use. This test needs it."; fi
done
for v in data caddy-data caddy-config; do
  if docker volume inspect "$name-$v" >/dev/null 2>&1; then die "The volume $name-$v exists already."; fi
done

work=$(mktemp -d)
: >"$work/env"

say 'Image'
if [ -n "${DMTK_TEST_IMAGE:-}" ]; then
  docker tag "$DMTK_TEST_IMAGE" "$name:a" || die "There is no image $DMTK_TEST_IMAGE here."
else
  # shellcheck disable=SC2086
  docker build ${DMTK_TEST_BUILD_FLAGS:-} -t "$name:a" "$root" || die 'The image does not build.'
fi
# The same app under another tag and version label, to stand for an update.
printf 'FROM %s\nLABEL org.opencontainers.image.version="99.0.0"\n' "$name:a" |
  docker build -q -t "$name:b" - >/dev/null || die 'The second image does not build.'

of_image() { docker image inspect -f "$1" "$name:a"; }
check 'the image runs as the user node' is "$(of_image '{{.Config.User}}')" node
check 'that user is 1000' is "$(docker run --rm --network none --entrypoint node "$name:a" -p 'process.getuid()')" 1000
check 'the app starts without a shell' is "$(of_image '{{index .Config.Entrypoint 0}}')" node
check 'the health check needs no shell' is "$(of_image '{{index .Config.Healthcheck.Test 0}}')" CMD
final_stage_only_copies() { ! awk '/^FROM / { run = 0 } /^RUN / { run = 1 } END { exit !run }' "$root/Dockerfile"; }
check 'the last stage of the Dockerfile has no RUN' final_stage_only_copies

say 'Compose file'
printf 'DMTK_IMAGE=%s\nDMTK_VERSION=a\n' "$name" >"$work/env"
plain_compose() { docker compose --project-directory "$work" --env-file "$1" -f "$root/compose.yaml" config -q; }
check 'it is valid without any setting' plain_compose /dev/null
check 'it is valid with env.example' plain_compose "$root/env.example"
# The same Caddyfile, with a certificate of Caddy's own, only on this computer, and the test's ports.
DMTK_PUBLIC_NAME=$site docker compose --project-directory "$work" --env-file "$work/env" \
  -f "$root/compose.yaml" --profile public config --format json |
  docker run --rm -i --network none --entrypoint node "$name:a" -e '
    const [name, port, publicPort] = process.argv.slice(1);
    const { content } = JSON.parse(require("fs").readFileSync(0, "utf8")).configs.caddyfile;
    const test = content.replace("admin off", "admin off\n\tlocal_certs\n\tskip_install_trust\n\tdefault_bind 127.0.0.1")
      .replace(":3080", ":" + publicPort).replace(":3081", ":" + (Number(publicPort) + 1));
    console.log(JSON.stringify({
      services: { app: { command: ["--port", port] } },
      volumes: Object.fromEntries(["data", "caddy-data", "caddy-config"].map((v) => [v, { name: name + "-" + v }])),
      configs: { caddyfile: { content: test } },
    }));
  ' "$name" "$port" "$public_port" >"$work/override.tmp"
mv "$work/override.tmp" "$work/override.json"
dc --profile public config >"$work/config" || die 'The compose file with the test settings is not valid.'
# Without this, the test would use, and remove, the volumes of a real installation.
if grep -qE 'name: dm-toolkit-' "$work/config"; then
  rm -- "$work/override.json"
  die 'The volumes of the test have the names of the real ones.'
fi
check 'admin off stays in the Caddyfile' has "$work/override.json" 'admin off'

req() { # jar, then curl options. Prints the status; the body is in $work/body.
  jar=$1
  shift
  curl -q -sS --max-time 30 --noproxy "127.0.0.1,$site${lan:+,$lan}" -b "$jar" -c "$jar" \
    -o "$work/body" -D "$work/head" -w '%{http_code}' "$@" || true
}
post() { # jar, origin, path, JSON
  req "$1" -H "Origin: $2" -H 'Content-Type: application/json' --data "$4" "$2$3"
}
join_code() {
  dc logs --no-log-prefix app 2>&1 | sed -n 's/.*Join code: \([0-9][0-9]*\) \([0-9][0-9]*\).*/\1\2/p' | tail -n 1
}
signed_in() { [ "$(req "$1" "$home/api/session")" = 200 ] && has "$work/body" '"signedIn":true'; }
upload() { # jar, origin, name of the map
  req "$1" -H "Origin: $2" -H 'Content-Type: image/png' --data-binary "@$work/map.png" "$2/api/maps?name=$3"
}
# Connects as the DM inside the container, prints the view, and can make a backup.
dm() {
  cookie=$(awk '$6 == "dmtk" { print $6 "=" $7 }' "$work/dm.jar")
  dc exec -T -e "COOKIE=$cookie" app node -e '
    const [port, command] = process.argv.slice(1);
    const ws = new WebSocket("ws://127.0.0.1:" + port + "/ws?role=dm&client=dockertest",
      { headers: { Cookie: process.env.COOKIE, Origin: "http://127.0.0.1:" + port } });
    const end = (code, text) => { process.stdout.write(text + "\n", () => process.exit(code)); };
    setTimeout(() => end(1, "no answer"), 10000);
    ws.onclose = (event) => end(1, "closed " + event.code);
    ws.onmessage = ({ data }) => {
      const message = JSON.parse(data);
      if (message.t === "view" && !command) end(0, JSON.stringify(message.view));
      else if (message.t === "view" && !ws.sent) ws.send(JSON.stringify({ t: "cmd", id: 1, cmd: { name: command } }), ws.sent = true);
      else if (message.t === "result") end(message.result.ok ? 0 : 1, JSON.stringify(message.result));
    };
  ' "$port" "$1"
}
has_map() { dm '' >"$work/view" && has "$work/view" "\"name\":\"$1\""; }
lacks_map() { dm '' >"$work/view" && lacks "$work/view" "\"name\":\"$1\""; }
start() { dc up -d --wait --wait-timeout 90 || die 'It does not start and become healthy.'; }
of_app() { docker inspect -f "$1" "$(dc ps -q app)"; }

say 'Start'
start
check 'without the profile there is no Caddy' is "$(dc ps -aq caddy)" ''
check 'the app is healthy' is "$(of_app '{{.State.Health.Status}}')" healthy
check 'the root file system is read-only' is "$(of_app '{{.HostConfig.ReadonlyRootfs}}')" true
check 'all capabilities are dropped' is "$(of_app '{{.HostConfig.CapDrop}}')" '[ALL]'
check 'it uses the host network' is "$(of_app '{{.HostConfig.NetworkMode}}')" host
read_only_holds() { ! dc exec -T app node -e 'require("fs").writeFileSync("/app/x", "")' >/dev/null 2>&1; }
check 'the program folder cannot be written' read_only_holds

say 'Sign in and change something'
docker run --rm --network none --entrypoint cat "$name:a" /app/assets/maps/cave.png >"$work/map.png"
code=$(join_code)
check 'the join code is in the logs' test "${#code}" = 6
check 'sign in as DM with the code' is "$(post "$work/dm.jar" "$home" /api/join "{\"code\":\"$code\",\"remember\":true}")" 200
check 'upload a map' is "$(upload "$work/dm.jar" "$home" BeforeBackup)" 200
check 'set a password' is "$(post "$work/dm.jar" "$home" /api/password "{\"current\":null,\"next\":\"$password\"}")" 200
check 'make a backup' dm backup.make
check 'upload another map' is "$(upload "$work/dm.jar" "$home" AfterBackup)" 200

kept() { # when
  check "$1: the old cookie still works" signed_in "$work/dm.jar"
  check "$1: the first map is there" has_map BeforeBackup
  check "$1: the second map is there" has_map AfterBackup
  check "$1: the password works" is "$(post "$work/other.jar" "$home" /api/join "{\"password\":\"$password\",\"remember\":true}")" 200
}

say 'Update to another image'
old=$(dc ps -q app)
printf 'DMTK_IMAGE=%s\nDMTK_VERSION=b\n' "$name" >"$work/env"
start
check 'the container was replaced' test "$(dc ps -q app)" != "$old"
check 'it runs the new image' is "$(of_app '{{.Config.Image}} {{index .Config.Labels "org.opencontainers.image.version"}}')" "$name:b 99.0.0"
kept 'after the update'

say 'Down and up'
dc down
start
kept 'after down and up'

say 'Restore'
refused_while_running() { ! dc run --rm app --restore latest >"$work/out" 2>&1; }
check 'a restore is refused while the app runs' refused_while_running
dc stop app
check '--restore latest' dc run --rm app --restore latest
start
check 'after the restore: the first map is there' has_map BeforeBackup
check 'after the restore: the second map is gone' lacks_map AfterBackup
check 'after the restore: the old cookie still works' signed_in "$work/dm.jar"

say 'Reset the password'
dc stop app
check '--reset-password' dc run --rm app --reset-password
start
signed_out() { ! signed_in "$work/dm.jar"; }
check 'the old cookie no longer works' signed_out
code=$(join_code)
check 'the join code works again' is "$(post "$work/dm.jar" "$home" /api/join "{\"code\":\"$code\",\"remember\":true}")" 200
check 'the maps are kept' has_map BeforeBackup

say 'Public profile without a name'
printf 'DMTK_IMAGE=%s\nDMTK_VERSION=b\nCOMPOSE_PROFILES=public\n' "$name" >"$work/env"
no_name_fails() { ! dc run --rm --no-deps -T caddy >"$work/out" 2>&1; }
check 'Caddy does not start' no_name_fails
check 'and says what to do' has "$work/out" 'DMTK_PUBLIC_NAME=dm.example.org'

say 'Public profile'
printf 'DMTK_IMAGE=%s\nDMTK_VERSION=b\nCOMPOSE_PROFILES=public\nDMTK_PUBLIC_NAME=%s\n' "$name" "$site" >"$work/env"
start
caddy_root() {
  tries=0
  until dc exec -T caddy cat /data/caddy/pki/authorities/local/root.crt >"$1" 2>/dev/null; do
    tries=$((tries + 1))
    [ "$tries" -lt 30 ] || die 'Caddy made no certificate.'
    sleep 1
  done
}
caddy_root "$work/root.crt"
# Caddy trusts only itself here, so curl gets its root and finds the name on this computer.
over_https() { # jar, then curl options
  jar=$1
  shift
  req "$jar" --cacert "$work/root.crt" --resolve "$site:443:127.0.0.1" --resolve "$site:444:127.0.0.1" "$@"
}
tries=0
until [ "$(over_https "$work/public.jar" "$public/api/session")" = 200 ]; do
  tries=$((tries + 1))
  [ "$tries" -lt 30 ] || die "Nothing answers at $public."
  sleep 1
done
check 'the app asks for the first password' has "$work/body" '"way":"setup"'
of_caddy() { docker inspect -f "$1" "$(dc ps -q caddy)"; }
check 'Caddy started, and did not restart' is "$(of_caddy '{{.State.Running}} {{.RestartCount}}')" 'true 0'
check 'Caddy has only NET_BIND_SERVICE' is "$(of_caddy '{{.HostConfig.CapDrop}} {{.HostConfig.CapAdd}}' | sed 's/CAP_//')" '[ALL] [NET_BIND_SERVICE]'
check 'Caddy cannot gain privileges' is "$(of_caddy '{{.HostConfig.SecurityOpt}}')" '[no-new-privileges:true]'

post_https() { # jar, path, JSON, then more curl options
  jar=$1
  path=$2
  json=$3
  shift 3
  over_https "$jar" -H "Origin: $public" -H 'Content-Type: application/json' --data "$json" "$@" "$public$path"
}
key=$(dc logs --no-log-prefix app 2>&1 | sed -n "s|^$public/#setup=\([A-Za-z0-9_-]*\).*|\1|p" | tail -n 1)
check 'the setup link is in the logs' test -n "$key"
check 'set the password through the link' is "$(post_https "$work/public.jar" /api/setup "{\"key\":\"$key\",\"next\":\"$password\"}")" 200
check 'the cookie is for HTTPS only' has "$work/public.jar" '__Host-dmtk'
check 'sign in with the password' is "$(post_https "$work/second.jar" /api/join "{\"password\":\"$password\",\"remember\":true}")" 200
check 'the second sign-in works' is "$(over_https "$work/second.jar" "$public/api/session")" 200
check 'as a public one' has "$work/body" '"isPublic":true'
check 'and is signed in' has "$work/body" '"signedIn":true'
check 'upload a map over HTTPS' is "$(over_https "$work/second.jar" -H "Origin: $public" -H 'Content-Type: image/png' \
  --data-binary "@$work/map.png" "$public/api/maps?name=OverHttps")" 200
check 'HTTPS is to be remembered' grep -qi '^strict-transport-security:' "$work/head"
for page in table play; do
  check "/$page is refused" is "$(over_https "$work/second.jar" "$public/$page")" 404
  check "/$page says why" has "$work/body" 'This works only at home'
done
check 'the YouTube port answers /player' is "$(over_https "$work/second.jar" "$public:444/player")" 200
check 'port 80 sends on to HTTPS' is "$(req "$work/none.jar" --resolve "$site:80:127.0.0.1" "http://$site/")" 308

admin_closed() { ! listening 2019; }
check 'the admin port of Caddy is closed' admin_closed
lan=''
for address in $(hostname -I 2>/dev/null); do
  case $address in
    127.* | *:*) ;;
    *) lan=$address; break ;;
  esac
done
if [ -n "$lan" ]; then
  # So that "no answer" below means something.
  check "the home port answers at $lan" is "$(req "$work/none.jar" "http://$lan:$port/api/session")" 200
  check "port $public_port does not" is "$(req "$work/none.jar" "http://$lan:$public_port/api/session" 2>/dev/null)" 000
  check "nor the port after it" is "$(req "$work/none.jar" "http://$lan:$((public_port + 1))/player" 2>/dev/null)" 000
else
  die 'This computer has no network address, so the public ports cannot be tried from one.'
fi

# Each try claims another address. Caddy must replace that with the real one.
for i in 1 2 3 4 5; do
  status=$(post_https "$work/guess$i.jar" /api/join '{"password":"not the password","remember":false}' \
    -H "X-Forwarded-For: 203.0.113.$i")
  if [ "$i" = 5 ]; then want=429; else want=401; fi
  check "wrong try $i with a forged address" is "$status" "$want"
done
check 'the lock holds for another forged address' is "$(post_https "$work/guess6.jar" /api/join \
  "{\"password\":\"$password\",\"remember\":false}" -H 'X-Forwarded-For: 198.51.100.7')" 429
dc logs --no-log-prefix app >"$work/log" 2>&1
check 'the app saw the real address' has "$work/log" 'Wrong password from 127.0.0.1.'
check 'and no forged one' lacks "$work/log" '203.0.113.'

say 'Public, after down and up'
dc down
start
caddy_root "$work/root.again"
check 'the certificates are kept' cmp -s "$work/root.crt" "$work/root.again"
tries=0
until [ "$(over_https "$work/public.jar" "$public/api/session")" = 200 ]; do
  tries=$((tries + 1))
  [ "$tries" -lt 30 ] || die "Nothing answers at $public."
  sleep 1
done
check 'the public sign-in still works' has "$work/body" '"signedIn":true'

say 'Result'
if [ "$failures" != 0 ]; then
  printf '%s checks failed.\n' "$failures"
  exit 1
fi
echo 'All checks passed.'
