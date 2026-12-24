#!/usr/bin/env bash
# Tests pi/setup-kiosk.sh with stubbed Pi tools and a temporary HOME.
set -euo pipefail

root=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../.." && pwd)
script="$root/pi/setup-kiosk.sh"
work=$(mktemp -d)
trap 'rm -rf -- "${work:?}"' EXIT
bash_bin=$(command -v bash)
url='http://192.168.1.20:3000/table'
failures=0

check() {
  local name=$1
  shift
  if "$@"; then
    printf 'ok   %s\n' "$name"
  else
    printf 'FAIL %s\n' "$name"
    failures=$((failures + 1))
  fi
}

stub() {
  printf '#!%s\n%s\n' "$bash_bin" "$2" >"$bin/$1"
  chmod +x "$bin/$1"
}

# A fresh HOME (with a space) and a PATH holding only what is listed here.
fresh() {
  local tool
  rm -rf -- "${work:?}/case"
  home="$work/case/home dir"
  bin="$work/case/bin"
  calls="$work/case/calls"
  next_bin="$work/case/next"
  mkdir -p -- "$home" "$bin" "$next_bin"
  # If rm on PATH is a wrapper, it hands over to the next rm on PATH.
  ln -s "$(PATH=$(getconf PATH) command -v rm)" "$next_bin/rm"
  : >"$calls"
  for tool in env bash awk cat chmod date grep mkdir mktemp mv rm sed; do
    ln -s "$(command -v "$tool")" "$bin/$tool"
  done
  stub id 'echo 1000'
  stub pgrep 'echo "812 /usr/bin/labwc -m"'
  stub sudo '"$@"'
  stub raspi-config 'echo "raspi-config $*" >>"$CALLS"'
  stub chromium 'exit 0'
  stub curl 'exit 0'
  autostart="$home/.config/labwc/autostart"
  launcher="$home/.local/bin/dm-toolkit-kiosk"
}

run() {
  status=0
  env -i HOME="$home" PATH="$bin:$next_bin" CALLS="$calls" "$bash_bin" "$script" "$@" >"$work/out" 2>&1 || status=$?
}

status_is() { [[ $status == "$1" ]]; }
says() { grep -qF -- "$1" "$work/out"; }
untouched() { [[ ! -e $autostart && ! -e $launcher && ! -s $calls ]]; }
has() { grep -qF -- "$2" "$1"; }
lacks() { ! grep -qF -- "$2" "$1"; }
count() { [[ $(grep -cF -- "$2" "$1") == "$3" ]]; }

fresh
for flag in -h --help; do
  run "$flag"
  check "$flag shows usage" says 'Usage:'
  check "$flag exits 0" status_is 0
done
run
check 'no argument fails' status_is 2
run "$url" extra
check 'two arguments fail' status_is 2

# These are literal strings that must never be expanded.
# shellcheck disable=SC2016
bad=('' 'ftp://host/table' 'http://host' 'http://host/table/' 'http://host/' 'host:3000/table'
  'http://$(touch pwned)/table' 'http://`id`/table' 'http://ho st/table' ' http://host/table'
  'http://host/table ' "http://ho'st/table" 'http://ho"st/table' 'http://host;reboot/table'
  'http://host:123456/table' 'http://user@host/table' 'http://host/table?x=1'
  $'http://host/table\nreboot' 'http://[::1]/table' 'http://hóst/table' '--kiosk')
for address in "${bad[@]}"; do
  run "$address"
  check "rejects $(printf '%q' "$address")" status_is 2
done
check 'bad addresses change nothing' untouched

fresh
stub id 'echo 0'
run "$url"
check 'root is refused' status_is 4
check 'root: nothing changed' untouched

for tool in chromium curl raspi-config sudo pgrep; do
  fresh
  rm -- "${bin:?}/${tool:?}"
  run "$url"
  check "missing $tool exits 3" status_is 3
  check "missing $tool: nothing changed" untouched
done
fresh
stub pgrep 'exit 1'
run "$url"
check 'no labwc session exits 3' status_is 3
check 'no labwc: says what to do' says 'log in to the desktop'

fresh
mv -- "$bin/chromium" "$bin/chromium-browser"
run "$url"
check 'chromium-browser is accepted' status_is 0

fresh
stub raspi-config 'exit 1'
run "$url"
check 'raspi-config failure exits 1' status_is 1
check 'raspi-config failure: no autostart' test ! -e "$autostart"

fresh
mkdir -p -- "${autostart%/*}"
printf 'my-program &\n# mine' >"$autostart" # no final newline
run "$url"
run 'http://laptop.local:3001/table'
check 'second run succeeds' status_is 0
check 'one block after two runs' count "$autostart" '>>> dm-toolkit' 1
check 'one launcher line' count "$autostart" 'dm-toolkit-kiosk" &' 1
check 'existing command kept' count "$autostart" 'my-program &' 1
check 'existing comment kept' count "$autostart" '# mine' 1
check 'merging labwc: system file not added' lacks "$autostart" '/etc/xdg'
check 'new address in launcher' has "$launcher" 'url=http://laptop.local:3001/table'
check 'launcher executable' test -x "$launcher"
check 'launcher parses' bash -n "$launcher"
check 'autostart parses as sh' sh -n "$autostart"
check 'autologin set' has "$calls" 'nonint do_boot_behaviour B4'
check 'blanking off' has "$calls" 'nonint do_blanking 1'
check 'undo steps printed' says '--undo'
for flag in --no-sandbox --disable-web-security --ignore-certificate-errors --remote-debugging; do
  check "launcher lacks $flag" lacks "$launcher" "$flag"
done
run --undo
check 'undo succeeds' status_is 0
check 'undo removes block' lacks "$autostart" 'dm-toolkit'
check 'undo keeps command' has "$autostart" 'my-program &'
check 'undo removes launcher' test ! -e "$launcher"

fresh
stub pgrep 'echo "812 /usr/bin/labwc"'
run "$url"
run "$url"
check 'not merging: system file run once' count "$autostart" 'sh /etc/xdg/labwc/autostart' 1
check 'not merging: parses as sh' sh -n "$autostart"
run --undo
check 'undo removes a file that was only ours' test ! -e "$autostart"

fresh
stub pgrep 'echo "812 /usr/bin/labwc"'
stub raspi-config 'mkdir -p "$HOME/.config/labwc"; echo "idle-tool &" >>"$HOME/.config/labwc/autostart"'
run "$url"
run "$url"
check 'raspi-config edits: system file still run once' count "$autostart" 'sh /etc/xdg/labwc/autostart' 1
check 'raspi-config edits: kept' has "$autostart" 'idle-tool &'

fresh
stub pgrep 'echo "812 /usr/bin/labwc"'
mkdir -p -- "${autostart%/*}"
echo 'own-panel &' >"$autostart"
run "$url"
check 'not merging, own file: system file not added' lacks "$autostart" '/etc/xdg'

fresh
mkdir -p -- "${autostart%/*}"
printf '# >>> dm-toolkit kiosk >>>\nkeep-me &\n' >"$autostart"
run "$url"
check 'damaged block is refused' status_is 1
check 'damaged block: file kept' has "$autostart" 'keep-me &'
check 'damaged block: nothing run' test ! -s "$calls"

# Launcher: the stubbed sleep records each delay and stops the launcher.
fresh
run "$url"
stub curl 'echo curl >>"$CALLS"; (( $(grep -c ^curl "$CALLS") > 2 ))'
stub chromium 'echo "chromium $*" >>"$CALLS"; exit 1'
stub sleep 'echo "sleep $1" >>"$CALLS"; if (( $(grep -c ^sleep "$CALLS") >= 10 )); then kill "$PPID"; fi'
prefs="$home/.config/dm-toolkit-kiosk/chromium/Default/Preferences"
mkdir -p -- "${prefs%/*}"
echo '{"profile":{"exit_type":"Crashed","exited_cleanly":false}}' >"$prefs"
# The braces also hide the shell's "Terminated" notice.
{ env -i HOME="$home" PATH="$bin:$next_bin" CALLS="$calls" "$launcher" >/dev/null || true; } 2>/dev/null
check 'waits for the server before starting' test "$(sed -n '/^chromium/q;p' "$calls" | grep -c '^curl')" = 3
check 'restarts after exit' test "$(grep -c '^chromium' "$calls")" -ge 3
check 'backs off up to 60 s' test "$(grep '^sleep' "$calls" | sed 1,2d | tr '\n' ' ')" = \
  'sleep 4 sleep 8 sleep 16 sleep 32 sleep 64 sleep 64 sleep 64 sleep 64 '
check 'kiosk flag and address passed' grep -q "^chromium --kiosk .*--user-data-dir=$home/.config/dm-toolkit-kiosk/chromium $url\$" "$calls"
check 'crash mark cleared' has "$prefs" '"exit_type":"Normal","exited_cleanly":true'
check 'log explains the wait' has "$home/.config/dm-toolkit-kiosk/kiosk.log" 'waiting for'

printf '\n%d failure(s)\n' "$failures"
((failures == 0))
