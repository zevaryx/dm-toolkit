#!/bin/sh
# Tests install.sh and the package for this computer, with a temporary HOME that
# has a space in it and a PATH without Node and Git. Takes about a minute.
set -eu

usage() {
  cat <<'HELP'
Usage: sh test/install/unix.test.sh [--install-only] DIR NEXT_DIR

DIR and NEXT_DIR are results of scripts/package.ts. NEXT_DIR has a higher
version, for example 99.0.0.

  --install-only   do not start the app
HELP
}

install_only=''
case ${1-} in
  -h | --help)
    usage
    exit
    ;;
  --install-only)
    install_only=1
    shift
    ;;
esac
if [ "$#" != 2 ]; then
  usage >&2
  exit 2
fi
root=$(CDPATH='' cd -- "$(dirname -- "$0")/../.." && pwd)
first=$(CDPATH='' cd -- "$1" && pwd)
next=$(CDPATH='' cd -- "$2" && pwd)

# The real path, since macOS keeps temporary folders behind a link.
work=$(mktemp -d)
work=$(cd -P -- "$work" && pwd -P)
home="$work/home dir"
bin="$work/bin"
next_bin="$work/next"
lib="$home/.local/lib/dm-toolkit"
app="$home/.local/bin/dm-toolkit"
data="$work/my data"
port=38120
site="http://localhost:$port"
pid=''
failures=0
# 1: start the app as the shortcut does.
window=''

cleanup() {
  if [ -n "$pid" ]; then kill "$pid" 2>/dev/null || :; fi
  wait 2>/dev/null || :
  rm -rf -- "${work:?}"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

check() {
  check_name=$1
  shift
  if "$@"; then
    printf 'ok   %s\n' "$check_name"
  else
    printf 'FAIL %s\n' "$check_name"
    failures=$((failures + 1))
  fi
}

show() {
  printf '     --- %s\n' "$1"
  sed 's/^/     | /' "$1"
}

stub() {
  printf '#!/bin/sh\n%s\n' "$2" >"$bin/$1"
  chmod 755 "$bin/$1"
}

# A PATH with only what is listed here. Not every system has every tool.
make_path() {
  mkdir -p -- "$bin" "$next_bin" "$home"
  # If rm on PATH is a wrapper, it hands over to the next rm on PATH.
  ln -s "$(PATH=$(getconf PATH) command -v rm)" "$next_bin/rm"
  for tool in sh awk cat chmod curl date dirname getconf gzip id ln mkdir mktemp mv ps rm rmdir sed \
    sha256sum shasum sw_vers sysctl tar tr uname; do
    found=$(command -v "$tool" || :)
    case $found in
      /*) ln -s "$found" "$bin/$tool" ;;
    esac
  done
  # The app opens the browser with one of these.
  for tool in open xdg-open; do stub "$tool" "printf '%s\n' \"\$1\" >>'$work/opened'"; done
  if [ "$(id -u)" = 0 ]; then
    rm -- "${bin:?}/id"
    stub id 'echo 1000'
  fi
}

# Runs a command as someone with only that PATH and HOME.
as_user() {
  env -i HOME="$home" PATH="$bin:$next_bin" LANG="${LANG:-C}" TMPDIR="$work" "$@"
}

# Installs from folder $1. Further arguments go to install.sh.
install_from() {
  source_dir=$1
  shift
  status=0
  # Read from standard input, as with curl. The number is for check_signals.
  # shellcheck disable=SC2016 # for the inner shell
  as_user DMTK_DOWNLOAD="file://$source_dir" PID_FILE="$work/pid" \
    sh -c 'echo "$$" >"$PID_FILE"; exec sh -s -- "$@"' sh "$@" <"$source_dir/install.sh" >"$work/out" 2>&1 || status=$?
}

status_is() { [ "$status" = "$1" ] || { show "$work/out" && return 1; }; }
says() { grep -qF -- "$1" "$work/out" || { show "$work/out" && return 1; }; }
version_of() { sed -n 's/^  "version": "\(.*\)",$/\1/p' "$1/package.json"; }
installed_is() { [ "$(version_of "$lib/current")" = "$1" ]; }
one_version() { set -- "$lib/versions"/* && [ "$#" = 1 ]; }
no_rubbish() { [ -z "$(find "$lib" "$home/.local/bin" -name 'download.*' -o -name 'current.new' -o -name '.dm-toolkit.*')" ]; }
has() { grep -qF -- "$2" "$1"; }
lacks() { ! has "$@"; }
app_version() {
  if [ -n "$install_only" ]; then
    set -- "$1" "$(as_user "$lib/current/node/bin/node" "$lib/current/check.mjs")"
  else
    set -- "$1" "$(as_user "$app" --version)"
  fi
  [ "$1" = "$2" ]
}

# Makes $1 a folder like NEXT_DIR, with links to its files, except for the
# package and the checksums.
copy_next() {
  mkdir -p -- "$1"
  for file in "$next"/*; do
    case ${file##*/} in
      "$package" | SHA256SUMS) ;;
      *) ln -s "$file" "$1/" ;;
    esac
  done
}

# Waits up to $1 seconds for the rest to succeed.
until_true() {
  tries=$(($1 * 5))
  shift
  while [ "$tries" -gt 0 ]; do
    if "$@"; then return 0; fi
    sleep 0.2
    tries=$((tries - 1))
  done
  return 1
}

make_path
# shellcheck disable=SC2016 # for the inner shell
check 'no Node in the PATH' as_user sh -c '! command -v node'
check 'no Git in the PATH' as_user sh -c '! command -v git'
first_version=$(sed -n "s/^release='\(.*\)'\$/\1/p" "$first/install.sh")
next_version=$(sed -n "s/^release='\(.*\)'\$/\1/p" "$next/install.sh")
check 'the two versions differ' test "$first_version" != "$next_version"
case $(uname -s)-$(uname -m) in
  Darwin-arm64) package=dm-toolkit-darwin-arm64.tar.gz ;;
  Darwin-*) package=dm-toolkit-darwin-x64.tar.gz ;;
  *-aarch64 | *-arm64) package=dm-toolkit-linux-arm64.tar.gz ;;
  *) package=dm-toolkit-linux-x64.tar.gz ;;
esac

# Refusals that come before anything is made.
install_from "$first" --help
check '--help shows usage' says 'Usage:'
check '--help exits 0' status_is 0
install_from "$first" extra
check 'an argument exits 2' status_is 2
mv -- "$bin/id" "$bin/id.kept"
stub id 'echo 0'
install_from "$first"
check 'root exits 4' status_is 4
mv -f -- "$bin/id.kept" "$bin/id"
mv -- "$bin/uname" "$bin/uname.kept"
# shellcheck disable=SC2016 # for the stub
stub uname 'case $1 in -s) echo FreeBSD ;; *) echo riscv64 ;; esac'
install_from "$first"
check 'another system exits 1' status_is 1
check 'another system is named' says 'This computer is not supported (FreeBSD, riscv64).'
mv -f -- "$bin/uname.kept" "$bin/uname"
if [ "$(uname -s)" = Linux ]; then
  mv -- "$bin/getconf" "$bin/getconf.kept"
  stub getconf 'exit 1'
  install_from "$first"
  check 'Linux without glibc is refused' says 'Linux without glibc'
  # shellcheck disable=SC2016 # for the stub
  stub getconf 'case $1 in LONG_BIT) echo 64 ;; *) echo glibc 2.27 ;; esac'
  install_from "$first"
  check 'an old glibc is refused' says 'Linux with glibc 2.27'
  # shellcheck disable=SC2016 # for the stub
  stub getconf 'case $1 in LONG_BIT) echo 32 ;; *) echo glibc 2.36 ;; esac'
  install_from "$first"
  check '32-bit is refused' says 'Linux, 32-bit'
  mv -f -- "$bin/getconf.kept" "$bin/getconf"
fi
mv -- "$bin/tar" "$bin/tar.kept"
install_from "$first"
check 'a missing tool is named' says 'tar is not installed'
mv -- "$bin/tar.kept" "$bin/tar"
mkdir -- "$work/empty"
cp -- "$first/install.sh" "$work/empty/"
install_from "$work/empty"
check 'nothing to download exits 1' status_is 1
check 'nothing to download: says so' says 'The download failed.'
check 'nothing to download: nothing left' test ! -e "$lib"
# Cut in the middle: must not do anything.
head -c 9000 "$first/install.sh" | as_user DMTK_DOWNLOAD="file://$first" sh >"$work/out" 2>&1 || :
check 'a cut script does nothing' test ! -e "$lib"

# First install.
# The clock stands still until the second install, as when both run in one second.
rm -- "${bin:?}/date"
stub date 'echo 1798452000'
install_from "$first"
check 'install exits 0' status_is 0
check 'install: says the version' says "Installing D&D DM Toolkit $first_version for "
if [ "$status" != 0 ]; then
  printf 'The rest needs a working install.\n'
  exit 1
fi
check 'install: names the source' says 'because DMTK_DOWNLOAD is set'
check 'install: says how to start' says "Or run: $app --open"
check 'install: is there' installed_is "$first_version"
check 'install: nothing left over' no_rubbish
check 'the command runs' app_version "$first_version"
if [ "$(uname -s)" = Darwin ]; then
  shortcut="$home/Applications/DM Toolkit.command"
  check 'shortcut can be run' test -x "$shortcut"
  check 'shortcut parses' sh -n "$shortcut"
  check 'shortcut keeps the window after an error' has "$shortcut" 'DMTK_WINDOW=1 '
else
  shortcut="$home/.local/share/applications/dm-toolkit.desktop"
  check 'shortcut quotes the path' has "$shortcut" "Exec=env DMTK_WINDOW=1 \"$app\" --open"
  check 'shortcut opens a terminal' has "$shortcut" 'Terminal=true'
  if command -v desktop-file-validate >/dev/null; then
    check 'shortcut is valid' desktop-file-validate "$shortcut"
  fi
fi
install_from "$first"
rm -- "${bin:?}/date"
ln -s "$(command -v date)" "$bin/date"
check 'same version again exits 0' status_is 0
check 'same version again: says so' says "Installing $first_version again."
check 'same version again: one copy' one_version

# Downloads that must not replace what works.
damaged="$work/damaged files"
copy_next "$damaged"
ln -s "$next/$package" "$damaged/$package"
sed 's/^[0-9a-f]\{8\}/00000000/' "$next/SHA256SUMS" >"$damaged/SHA256SUMS"
install_from "$damaged"
check 'wrong checksum exits 1' status_is 1
check 'wrong checksum: says so' says 'The downloaded file is damaged.'
check 'wrong checksum: nothing changed' says 'Nothing was changed.'
check 'wrong checksum: old version runs' app_version "$first_version"
check 'wrong checksum: nothing left over' no_rubbish

mkdir -- "$work/unpacked"
tar -xzf "$next/$package" -C "$work/unpacked"

# Makes $1 a folder like NEXT_DIR, with the package that is in $work/unpacked.
pack() {
  packed=$1
  copy_next "$packed"
  tar -cf - -C "$work/unpacked" dm-toolkit | gzip -1 >"$packed/$package"
  if command -v sha256sum >/dev/null; then
    sum=$(sha256sum <"$packed/$package")
  else
    sum=$(shasum -a 256 <"$packed/$package")
  fi
  printf '%s  %s\n' "${sum%% *}" "$package" >"$packed/SHA256SUMS"
}

next_check="$work/check.mjs"
cp -- "$work/unpacked/dm-toolkit/check.mjs" "$next_check"
printf 'process.exit(1);\n' >"$work/unpacked/dm-toolkit/check.mjs"
pack "$work/broken"
install_from "$work/broken"
check 'failing check exits 1' status_is 1
check 'failing check: says so' says 'This version does not work on this computer.'
check 'failing check: old version runs' app_version "$first_version"
check 'failing check: old version only' one_version
check 'failing check: nothing left over' no_rubbish

# Something runs from this install.
"$(cd -P -- "$lib/current" && pwd -P)/node/bin/node" -e 'setTimeout(() => {}, 120000)' &
pid=$!
sleep 1
install_from "$next"
check 'running exits 3' status_is 3
check 'running: says what to do' says 'The app is running. Press Ctrl+C in its window'
check 'running: nothing changed' installed_is "$first_version"
kill "$pid"
wait "$pid" 2>/dev/null || :
pid=''

check_update() {
  # As if an earlier install had been killed outright.
  mkdir -- "$lib/download.killed"
  install_from "$next"
  check 'update exits 0' status_is 0
  check 'update: says both versions' says "Updating D&D DM Toolkit from $first_version to $next_version."
  check 'update: is there' app_version "$next_version"
  check 'update: one copy' one_version
  check 'update: nothing left over' no_rubbish
}

# Stops the installer right before and right after it switches versions. The
# version is NEXT_DIR's before and after.
check_signals() {
  mv -- "$bin/ln" "$bin/ln.kept"
  # shellcheck disable=SC2016 # for the stub
  stub ln 'kill -TERM "$(cat "$PID_FILE")"; exec "$0.kept" "$@"'
  install_from "$next"
  check 'stopped before the switch: exits 143' status_is 143
  check 'stopped before the switch: the command runs' app_version "$next_version"
  check 'stopped before the switch: one copy' one_version
  check 'stopped before the switch: nothing left over' no_rubbish
  mv -f -- "$bin/ln.kept" "$bin/ln"

  # This Node sends the signal when it has renamed the link.
  node_dir="$work/unpacked/dm-toolkit/node/bin"
  cp -- "$next_check" "$work/unpacked/dm-toolkit/check.mjs"
  mv -- "$node_dir/node" "$node_dir/node.real"
  cat >"$node_dir/node" <<'NODE'
#!/bin/sh
case "$*" in
  *renameSync*)
    "$0.real" "$@" || exit
    kill -TERM "$(cat "$PID_FILE")"
    ;;
  *) exec "$0.real" "$@" ;;
esac
NODE
  chmod 755 "$node_dir/node"
  pack "$work/signal"
  install_from "$work/signal"
  check 'stopped after the switch: finishes' status_is 0
  check 'stopped after the switch: is the new copy' test -e "$lib/current/node/bin/node.real"
  check 'stopped after the switch: the command runs' app_version "$next_version"
  check 'stopped after the switch: one copy' one_version
  check 'stopped after the switch: nothing left over' no_rubbish
}

if [ -n "$install_only" ]; then
  check_update
  check_signals
  printf '\n%d failure(s). The app was not started.\n' "$failures"
  [ "$failures" = 0 ]
  exit
fi

# The app itself.
answers() { curl -fs -o "$work/session" "$site/api/session" 2>/dev/null; }
running_file() { [ -s "$data/running.json" ]; }
is_gone() { ! kill -0 "$1" 2>/dev/null; }
# All arguments go to the app.
start_app() {
  if answers; then
    printf 'FAIL something else runs on port %s\n' "$port"
    exit 1
  fi
  # Not as_user: in the background, that would give the number of a shell around the app.
  env -i HOME="$home" PATH="$bin:$next_bin" LANG="${LANG:-C}" TMPDIR="$work" DMTK_WINDOW="$window" \
    "$app" --port "$port" "$@" >"$work/app.log" 2>&1 &
  pid=$!
  if ! until_true 60 answers; then
    printf 'FAIL the app did not start\n'
    show "$work/app.log"
    exit 1
  fi
}
stop_app() {
  kill "$pid" 2>/dev/null || :
  until_true 20 is_gone "$pid" || kill -KILL "$pid"
  wait "$pid" 2>/dev/null || :
  pid=''
}
# $1: method, $2: path, $3: file with cookies, the rest goes to curl. The body
# goes to $work/answer.
request() {
  method=$1 address="$site$2" jar=$3
  shift 3
  code=$(curl -s -X "$method" -H "Origin: $site" -b "$jar" -c "$jar" -o "$work/answer" \
    -w '%{http_code}' "$@" "$address") || :
  [ "$code" = 200 ] || { printf '     %s %s: %s\n' "$method" "$address" "$code" && return 1; }
}
# $1: path, $2: file with cookies, $3: the body.
post() { request POST "$1" "$2" -H 'Content-Type: application/json' --data-binary "$3"; }
refuses() { ! "$@" >/dev/null; }
signed_in() { request GET /api/session "$1" && has "$work/answer" '"signedIn":true'; }
signed_out() { request GET /api/session "$1" && has "$work/answer" '"signedIn":false'; }
has_sound() { request GET /api/sounds "$1" && has "$work/answer" '"Test sound"'; }
same_sound() {
  request GET "/api/sounds/$sound/file" "$1" && cmp -s "$work/answer" "$root/assets/sounds/bell.mp3"
}

mine="$work/cookies"
password='a long test password'
start_app --data "$data"
check 'app: writes running.json' until_true 10 running_file
key=$(sed -n 's/.*"key": *"\([^"]*\)".*/\1/p' "$data/running.json" || :)
check 'app: gives a local key' test -n "$key"
check 'sign in with the local key' post /api/join "$mine" "{\"key\":\"$key\",\"remember\":true}"
check 'signed in' signed_in "$mine"
check 'the key works once' refuses post /api/join "$work/other" "{\"key\":\"$key\",\"remember\":true}"
check 'upload a sound' request POST '/api/sounds?name=Test%20sound&group=effect' "$mine" \
  -H 'Content-Type: application/octet-stream' --data-binary "@$root/assets/sounds/bell.mp3"
sound=$(sed -n 's/.*"soundId": *"\([^"]*\)".*/\1/p' "$work/answer")
check 'the sound plays' same_sound "$mine"
check 'set a password' post /api/password "$mine" "{\"current\":null,\"next\":\"$password\"}"
check 'still signed in' signed_in "$mine"

install_from "$next"
check 'app runs: install exits 3' status_is 3
check 'app runs: nothing changed' installed_is "$first_version"
check 'app runs: still answers' signed_in "$mine"
stop_app
check 'app stops: running.json is gone' test ! -e "$data/running.json"

check_update

: >"$work/opened"
start_app --data "$data" --open
check 'after the update: signed in as before' signed_in "$mine"
check 'after the update: new version' has "$work/answer" "\"$next_version\""
check 'after the update: sound in the library' has_sound "$mine"
check 'after the update: sound plays' same_sound "$mine"
check 'after the update: no cookie, not signed in' signed_out "$work/none"
check 'after the update: password works' post /api/join "$work/second" "{\"password\":\"$password\",\"remember\":false}"
check '--open opens the browser' until_true 10 has "$work/opened" "$site/"
status=0
as_user "$app" --port "$port" --data "$data" --open >"$work/out" 2>&1 || status=$?
check 'second start exits 0' status_is 0
check 'second start: says it runs already' says 'already running'
stop_app

status=0
as_user "$app" --data "$data" --reset-password >"$work/out" 2>&1 || status=$?
check 'password reset exits 0' status_is 0
start_app --data "$data"
check 'after the reset: signed out' signed_out "$mine"
stop_app

# The window of the shortcut waits after an error, and only then.
question='Press Enter to close this window.'
status=0
as_user DMTK_WINDOW=1 DMTK_HOME_ADDRESS=wrong "$app" --data "$data" </dev/null >"$work/out" 2>&1 || status=$?
check 'shortcut, error: passes the exit code on' status_is 1
check 'shortcut, error: waits' says "$question"
status=0
as_user DMTK_HOME_ADDRESS=wrong "$app" --data "$data" </dev/null >"$work/out" 2>&1 || status=$?
check 'terminal, error: exits 1' status_is 1
check 'terminal, error: does not wait' lacks "$work/out" "$question"
window=1
start_app --data "$data"
check 'shortcut: writes running.json' until_true 10 running_file
# The app itself, not the script that waits for it.
kill -INT "$(sed -n 's/.*"pid": *\([0-9]*\).*/\1/p' "$data/running.json")"
check 'shortcut, stopped: ends' until_true 20 is_gone "$pid"
status=0
wait "$pid" || status=$?
pid=''
check 'shortcut, stopped: exits 0' status_is 0
check 'shortcut, stopped: does not wait' lacks "$work/app.log" "$question"
window=''

# The usual place, when nothing says otherwise.
if [ "$(uname -s)" = Darwin ]; then
  usual="$home/Library/Application Support/DM Toolkit/data"
else
  usual="$home/.local/share/dm-toolkit/data"
fi
start_app
check 'usual data folder: is used' test -d "$usual"
stop_app
check 'program folder holds no data' test ! -e "$lib/current/data"

check_signals

printf '\n%d failure(s)\n' "$failures"
[ "$failures" = 0 ]
