#!/usr/bin/env bash
# Makes a Raspberry Pi show the table page full screen when it is switched on.
# Safe to run again. Spec: "Raspberry Pi kiosk" in docs/design/phase-1.md.
set -euo pipefail

readonly begin_mark='# >>> dm-toolkit kiosk >>>'
readonly end_mark='# <<< dm-toolkit kiosk <<<'
readonly autostart="${HOME:?}/.config/labwc/autostart"
readonly launcher="${HOME:?}/.local/bin/dm-toolkit-kiosk"
readonly system_line='[ -r /etc/xdg/labwc/autostart ] && sh /etc/xdg/labwc/autostart'
tmp=''

usage() {
  cat <<'HELP'
Usage: pi/setup-kiosk.sh ADDRESS
       pi/setup-kiosk.sh --undo
       pi/setup-kiosk.sh --help

Makes this Raspberry Pi open ADDRESS full screen each time it is switched on.
ADDRESS is the table display address shown by the app, for example:

  pi/setup-kiosk.sh http://192.168.1.20:3000/table

Run it as your normal user (without sudo). You may be asked for your password.
If the address changes, run it again with the new one.

  --undo   stop opening the page at startup
  --help   show this text (also -h)
HELP
}

die() {
  printf 'Error: %s\n' "$1" >&2
  exit "${2:-1}"
}

cleanup() {
  if [[ -n $tmp ]]; then rm -f -- "${tmp:?}"; fi
}

make_tmp() {
  tmp=$(mktemp "$@") ||
    die "cannot create a temporary file. Check that the disk is not full, then run this again."
}

check_address() {
  local LC_ALL=C
  local pattern='^https?://[A-Za-z0-9.-]+(:[0-9]{1,5})?/table$'
  [[ $1 =~ $pattern ]] ||
    die "that is not a table display address. Copy the address the app shows for the table, for example: pi/setup-kiosk.sh http://192.168.1.20:3000/table" 2
}

# Prints the command line of this user's running labwc. Uses the process list
# because an SSH login has none of the desktop session's variables.
labwc_command() {
  pgrep -a -x -u "$(id -u)" labwc
}

check_requirements() {
  command -v chromium >/dev/null || command -v chromium-browser >/dev/null ||
    die "the Chromium browser is not installed. Run: sudo apt install chromium   then run this script again." 3
  command -v curl >/dev/null ||
    die "curl is not installed. Run: sudo apt install curl   then run this script again." 3
  command -v raspi-config >/dev/null ||
    die "raspi-config was not found. Run this script on the Raspberry Pi itself, with Raspberry Pi OS Desktop." 3
  command -v sudo >/dev/null ||
    die "sudo was not found. Run this script on Raspberry Pi OS Desktop, as the user you set up on the Pi." 3
  command -v flock >/dev/null ||
    die "flock is not installed. Run: sudo apt install util-linux   then run this script again." 3
  command -v pgrep >/dev/null ||
    die "pgrep is not installed. Run: sudo apt install procps   then run this script again." 3
  labwc_command >/dev/null ||
    die "the desktop (labwc) is not running for this user. Switch on the Pi with a screen attached, log in to the desktop as this user, then run this again. If it still fails: run sudo raspi-config, choose Advanced Options, then Wayland, then labwc, and restart." 3
}

# True if labwc runs the system autostart file as well as the user's one.
labwc_merges() {
  local line
  line=$(labwc_command) || return 1
  [[ " $line " == *' -m '* || " $line " == *' --merge-config '* ]]
}

# Puts the autostart file, without our block, into $tmp.
read_autostart() {
  [[ -e $autostart ]] || return 0
  awk -v b="$begin_mark" -v e="$end_mark" '
    $0 == b { if (skip) bad = 1; skip = 1; next }
    $0 == e { if (!skip) bad = 1; skip = 0; next }
    !skip
    END { exit (bad || skip) }
  ' "$autostart" >"$tmp" ||
    die "cannot use $autostart. Open it with: nano $autostart   delete the lines that start with '# >>> dm-toolkit' or '# <<< dm-toolkit' and the lines between them, then run this again."
}

write_launcher() {
  mkdir -p -- "${launcher%/*}"
  make_tmp "$launcher.XXXXXX"
  {
    printf '#!/usr/bin/env bash\n# Written by setup-kiosk.sh. Run that again instead of editing this.\n'
    printf 'url=%q\n' "$1"
    cat <<'LAUNCHER'
set -u
dir="$HOME/.config/dm-toolkit-kiosk"
profile="$dir/chromium"
log="$dir/kiosk.log"
mkdir -p -- "$profile"

note() { printf '%s %s\n' "$(date '+%F %T')" "$1" >>"$log"; }

# Runs a command so that a signal is acted on at once, not after it ends.
# It does not get fd 9, so it cannot keep the lock after this launcher.
run() {
  "$@" 9>&- &
  wait "$!"
}

stop() {
  local pids
  pids=$(jobs -p)
  # Unquoted to split the list of process ids.
  [[ -z $pids ]] || kill $pids 2>/dev/null
  wait
  exit 0
}

# The newest launcher wins: an earlier one may belong to a desktop that has
# gone, where its browser cannot be seen.
take_over() {
  local old args signal=TERM
  exec 9>>"$dir/lock"
  while ! flock -n 9; do
    old=''
    read -r old 2>/dev/null <"$dir/pid"
    args=()
    if [[ $old =~ ^[0-9]+$ ]]; then
      mapfile -d '' -t args 2>/dev/null <"/proc/$old/cmdline"
    fi
    # The number could be stale and belong to another program by now.
    if [[ ${args[1]-} == "$0" ]]; then
      kill -s "$signal" "$old" 2>/dev/null
    fi
    flock -w 5 9 && break
    signal=KILL
  done
  printf '%s\n' "$$" >"$dir/pid"
}

# A launcher that was killed outright leaves its Chromium running, and a new
# one would only hand it the address, opening another tab each time.
stop_old_browser() {
  local pattern pids signal=TERM
  pattern=$(printf '%s' "$profile" | sed 's/[][\.*^$()+?{}|]/\\&/g')
  pattern="^([^ ]*bash )?[^ ]*chrom[^ ]* (.* )?--user-data-dir=$pattern( |\$)"
  while pids=$(pgrep -u "$(id -u)" -f -- "$pattern"); do
    # Unquoted to split the list of process ids.
    kill -s "$signal" $pids 2>/dev/null
    run sleep 2
    signal=KILL
  done
}

trap stop HUP INT TERM
take_over
: >"$log"
stop_old_browser

wait_for_server() {
  local status waiting=''
  while true; do
    status=0
    run curl --silent --fail --max-time 5 --output /dev/null "$url" || status=$?
    # 60 is an untrusted certificate: the server is there, and Chromium
    # shows its own warning, which beats a screen that never changes.
    if ((status == 0 || status == 60)); then return; fi
    if [[ -z $waiting ]]; then
      note "waiting for $url (curl error $status)"
      waiting=1
    fi
    run sleep 2
  done
}

delay=2
while true; do
  wait_for_server
  browser=$(command -v chromium || command -v chromium-browser) || {
    note 'Chromium is not installed. Run: sudo apt install chromium'
    exit 1
  }
  # A power cut leaves the profile marked as crashed, which makes Chromium
  # offer to restore pages.
  prefs="$profile/Default/Preferences"
  if [[ -f $prefs ]]; then
    sed -i -e 's/"exit_type":"[^"]*"/"exit_type":"Normal"/' \
      -e 's/"exited_cleanly":false/"exited_cleanly":true/' "$prefs"
  fi
  started=$SECONDS
  status=0
  run "$browser" --kiosk --noerrdialogs --disable-infobars --no-first-run \
    --start-maximized --password-store=basic --hide-crash-restore-bubble \
    --autoplay-policy=no-user-gesture-required \
    --user-data-dir="$profile" "$url" >/dev/null 2>&1 || status=$?
  # Back off while Chromium keeps closing at once, so it cannot spin.
  if ((SECONDS - started >= 30)); then
    delay=2
  elif ((delay < 60)); then
    delay=$((delay * 2))
  fi
  note "Chromium closed (code $status), starting again in $delay seconds"
  run sleep "$delay"
done
LAUNCHER
  } >"$tmp"
  chmod 755 "$tmp"
  # Renaming leaves a launcher that is already running with its old file.
  mv -f -- "$tmp" "$launcher"
  tmp=''
}

# Without merging, a user file replaces the system one, which would remove the
# taskbar and desktop. So our block runs the system file too, unless the user's
# file already had commands of its own. Expects read_autostart to have run.
needs_system_line() {
  ! labwc_merges || return 1
  # An earlier run added it: keep it.
  if [[ -e $autostart ]] && grep -qxF -- "$system_line" "$autostart"; then
    return 0
  fi
  ! grep -q '^[[:space:]]*[^#[:space:]]' "$tmp"
}

write_autostart() {
  local add_system=$1
  mkdir -p -- "${autostart%/*}"
  make_tmp
  read_autostart
  {
    printf '%s\n' "$begin_mark"
    # $HOME is expanded by the shell that runs autostart.
    # shellcheck disable=SC2016
    printf '%s\n' '"$HOME/.local/bin/dm-toolkit-kiosk" &'
    if [[ -n $add_system ]]; then
      printf '%s\n' "$system_line"
    fi
    printf '%s\n' "$end_mark"
  } >>"$tmp"
  # cat, not mv: keeps the file's permissions, and a symlink stays a symlink.
  cat -- "$tmp" >"$autostart"
  rm -f -- "${tmp:?}"
  tmp=''
}

configure_pi() {
  local help="Check your password and run this script again. You can also run sudo raspi-config and set it by hand:"
  sudo raspi-config nonint do_boot_behaviour B4 ||
    die "could not turn on automatic login. $help System Options, then Boot / Auto Login."
  sudo raspi-config nonint do_blanking 1 ||
    die "could not turn off screen blanking. $help Display Options, then Screen Blanking."
}

print_system_undo() {
  cat <<'UNDO'
To ask for a password at startup again:  sudo raspi-config nonint do_boot_behaviour B3
To let the screen blank again:           sudo raspi-config nonint do_blanking 0
UNDO
}

undo() {
  if [[ -e $autostart ]]; then
    make_tmp
    read_autostart
    if [[ -s $tmp ]]; then
      cat -- "$tmp" >"$autostart"
    else
      # An empty user file would still replace the system one.
      rm -f -- "${autostart:?}"
    fi
  fi
  rm -f -- "${launcher:?}"
  printf 'The page will no longer open at startup. Restart the Pi:  sudo reboot\n'
  print_system_undo
}

main() {
  trap cleanup EXIT
  case ${1-} in
    -h | --help)
      usage
      return
      ;;
  esac
  if (($# != 1)); then
    usage >&2
    die "give exactly one address (or --undo)." 2
  fi
  [[ $(id -u) != 0 ]] ||
    die "do not run this as root or with sudo. Run it again as your normal user: pi/setup-kiosk.sh ADDRESS" 4
  if [[ $1 == --undo ]]; then
    undo
    return
  fi
  check_address "$1"
  check_requirements

  # Refuse a damaged autostart file before changing anything, and look at it
  # before raspi-config can add lines of its own.
  local add_system=''
  make_tmp
  read_autostart
  if needs_system_line; then add_system=1; fi
  rm -f -- "${tmp:?}"

  # raspi-config first: a failure leaves no kiosk files behind, and any change
  # it makes to the autostart file is kept by the edit below.
  configure_pi
  write_launcher "$1"
  write_autostart "$add_system"

  printf '\nDone. This Pi will open %s when it is switched on.\nRestart it now:  sudo reboot\n\n' "$1"
  printf 'To undo:  pi/setup-kiosk.sh --undo\n'
  print_system_undo
}

main "$@"
