#!/bin/sh
# Installs or updates D&D DM Toolkit on macOS and Linux, for one user:
#   curl -fsSL https://github.com/zevaryx/dm-toolkit/releases/latest/download/install.sh | sh
# The new version is put beside the old one and tried there. Then one rename
# switches to it. Spec: section 9 of docs/design/phase-7.md.
# Exit codes: 1 failed, 2 wrong use, 3 the app is running, 4 run as root.
#
# Everything is in functions that the last line calls, so a cut download does
# nothing.
set -eu

default_base='https://github.com/zevaryx/dm-toolkit/releases/latest/download'
# scripts/package.ts writes the version here.
release=''
work=''
fresh=''

usage() {
  cat <<'HELP'
Usage: install.sh [--help]

Installs or updates D&D DM Toolkit for your user account. Run it as your normal
user, without sudo. Your maps, sounds and campaigns are kept.

  DMTK_DOWNLOAD=ADDRESS  download from another place, also file:///some/folder
HELP
}

# True if current leads to folder $1.
is_current() {
  current_path=$(cd -P -- "$lib/current" 2>/dev/null && pwd -P) || return 1
  [ "$current_path" = "$(cd -P -- "$1" 2>/dev/null && pwd -P)" ]
}

# True once the new version is the one that starts. Looks at the link itself, as
# this script can be stopped at any point.
has_switched() {
  [ -n "$fresh" ] && is_current "$fresh"
}

# $1: message, $2: exit code.
die() {
  if has_switched; then
    printf '%s\nThe new version is installed. Run the command again to finish.\n' "$1" >&2
  else
    printf '%s\nNothing was changed.\n' "$1" >&2
  fi
  exit "${2:-1}"
}

cannot_write() {
  die "Could not write to $1. Free some space or check the folder's permissions."
}

# A command that fails here must not change the exit code, hence each "|| :".
cleanup() {
  if [ -n "$work" ]; then rm -rf -- "${work:?}" || :; fi
  if ! has_switched; then
    if [ -n "$fresh" ]; then
      rm -rf -- "${fresh:?}" || :
      rm -f -- "${lib:?}/current.new" || :
    fi
    # Only if they are empty, after a first install that failed.
    if [ -n "${lib:-}" ]; then rmdir -- "$lib/versions" "$lib" 2>/dev/null || :; fi
  fi
}

# $1: system, $2: processor.
unsupported() {
  die "This computer is not supported ($1, $2).
The app runs on macOS 13.5 or newer and on Linux with glibc 2.28 or newer, on 64-bit Intel, AMD and ARM processors.
For Windows there is dm-toolkit-setup.exe."
}

# True if version $1 is at least $2. Both are like 13.5.
at_least() {
  awk -v have="$1" -v need="$2" 'BEGIN {
    split(have, h, "."); split(need, n, ".")
    exit !(h[1] + 0 > n[1] + 0 || (h[1] + 0 == n[1] + 0 && h[2] + 0 >= n[2] + 0))
  }'
}

# Sets target and system_name.
find_system() {
  processor=$(uname -m)
  system=$(uname -s)
  case $system in
    Darwin)
      # A shell that runs under Rosetta says x86_64 on Apple silicon.
      if [ "$(sysctl -n sysctl.proc_translated 2>/dev/null || :)" = 1 ]; then processor=arm64; fi
      release_number=$(sw_vers -productVersion 2>/dev/null || :)
      if [ -n "$release_number" ] && ! at_least "$release_number" 13.5; then
        unsupported "macOS $release_number" "$processor"
      fi
      case $processor in
        arm64) target=darwin-arm64 system_name='macOS (Apple silicon)' ;;
        x86_64) target=darwin-x64 system_name='macOS (Intel)' ;;
        *) unsupported macOS "$processor" ;;
      esac
      ;;
    Linux)
      # Prints "glibc 2.36", and fails or prints nothing with another C library.
      glibc=$(getconf GNU_LIBC_VERSION 2>/dev/null || :)
      case $glibc in
        'glibc '*)
          if ! at_least "${glibc#glibc }" 2.28; then unsupported "Linux with $glibc" "$processor"; fi
          ;;
        *) unsupported 'Linux without glibc' "$processor" ;;
      esac
      # A 32-bit system can have a 64-bit kernel, as on some Raspberry Pis.
      if [ "$(getconf LONG_BIT 2>/dev/null || :)" = 32 ]; then unsupported 'Linux, 32-bit' "$processor"; fi
      case $processor in
        x86_64 | amd64) target=linux-x64 system_name='Linux (x64)' ;;
        aarch64 | arm64) target=linux-arm64 system_name='Linux (ARM)' ;;
        *) unsupported Linux "$processor" ;;
      esac
      ;;
    *) unsupported "$system" "$processor" ;;
  esac
}

check_requirements() {
  for tool in awk curl gzip mktemp sed tar; do
    command -v "$tool" >/dev/null ||
      die "$tool is not installed. Install it, then run the command again."
  done
  command -v sha256sum >/dev/null || command -v shasum >/dev/null ||
    die 'sha256sum is not installed. Install it, then run the command again.'
}

set_places() {
  case ${HOME:-} in
    /*) ;;
    *) die 'HOME is not set to a folder.' ;;
  esac
  lib="$HOME/.local/lib/dm-toolkit"
  command_file="$HOME/.local/bin/dm-toolkit"
  if [ "$system" = Darwin ]; then
    data="$HOME/Library/Application Support/DM Toolkit/data"
    shortcut="$HOME/Applications/DM Toolkit.command"
  else
    # Only a full path counts, as the XDG rules say. launch.sh does the same.
    case ${XDG_DATA_HOME:-} in
      /*) share=$XDG_DATA_HOME ;;
      *) share="$HOME/.local/share" ;;
    esac
    data="$share/dm-toolkit/data"
    shortcut="$share/applications/dm-toolkit.desktop"
  fi
}

# Keeps printable ASCII only, without the question mark. ps may write other
# characters in its own way, depending on the language settings.
plain() {
  LC_ALL=C tr -cd '\n\040-\076\100-\176'
}

# True if a program runs from this install's own Node. The database lock still
# keeps two copies apart if this misses one.
app_runs() {
  [ -d "$lib/versions" ] || return 1
  command -v ps >/dev/null || return 1
  # launch.sh uses the real path too.
  node_start=$(cd -P -- "$lib/versions" && pwd -P | plain) || return 1
  # -ww: without it, macOS cuts lines at the width of the window.
  ps -A -ww -o args= 2>/dev/null | plain | (
    while IFS= read -r line; do
      case $line in
        "$node_start"/*/node/bin/node | "$node_start"/*/node/bin/node' '*) exit 0 ;;
      esac
    done
    exit 1
  )
}

stop_if_running() {
  if app_runs; then die 'The app is running. Press Ctrl+C in its window, then run this again.' 3; fi
}

# Prints the version of the package in folder $1.
read_version() {
  sed -n 's/^ *"version": *"\([0-9A-Za-z.-]*\)".*/\1/p' "$1/package.json" 2>/dev/null | sed 1q
}

# Says what is going to happen. $1: the new version.
headline() {
  if [ -z "$old_version" ]; then
    printf 'Installing D&D DM Toolkit %s for %s.\n' "$1" "$system_name"
  elif [ "$old_version" = "$1" ]; then
    printf 'Installing %s again. Your data is kept.\n' "$1"
  else
    printf 'Updating D&D DM Toolkit from %s to %s. Your data is kept.\n' "$old_version" "$1"
  fi
}

make_folders() {
  for folder in "$lib/versions" "${command_file%/*}" "${shortcut%/*}"; do
    mkdir -p -- "$folder" 2>/dev/null || cannot_write "$folder"
    [ -w "$folder" ] || cannot_write "$folder"
  done
  work=$(mktemp -d "$lib/download.XXXXXX") || cannot_write "$lib"
}

# $1: file name, any further arguments go to curl.
download() {
  name=$1
  shift
  status=0
  # A redirect may only lead to https, wherever the first address points.
  curl -fSL --proto '=https,http,file' --proto-redir '=https' --retry 3 \
    --connect-timeout 30 --speed-limit 1 --speed-time 60 \
    "$@" -o "$work/$name" -- "$base/$name" || status=$?
  case $status in
    0) ;;
    23) cannot_write "$work" ;;
    *) die 'The download failed. Check your internet connection and run the command again.' ;;
  esac
}

hash_of() {
  if command -v sha256sum >/dev/null; then
    sha256sum <"$1"
  else
    shasum -a 256 <"$1"
  fi | awk '{ print $1 }'
}

check_download() {
  expected=$(awk -v name="$1" '$2 == name { print $1 }' "$work/SHA256SUMS")
  actual=$(hash_of "$work/$1")
  if [ "${#actual}" != 64 ] || [ "$actual" != "$expected" ]; then
    die 'The downloaded file is damaged. Run the command again.'
  fi
}

# Runs the package's own Node. Standard input could be this script.
new_node() {
  "$fresh/node/bin/node" --disable-warning=ExperimentalWarning "$@" </dev/null
}

# Writes standard input to file $1, in one step. $2: mode.
write_file() {
  tmp=$(mktemp "${1%/*}/.dm-toolkit.XXXXXX") || cannot_write "${1%/*}"
  if ! { cat >"$tmp" && chmod "$2" "$tmp" && mv -f -- "$tmp" "$1"; }; then
    rm -f -- "${tmp:?}"
    cannot_write "$1"
  fi
}

# Prints $1 so that a shell reads it as one word. The substitution takes away the
# line end that sed adds on macOS.
shell_quoted() {
  printf "'%s'" "$(printf '%s' "$1" | sed "s/'/'\\\\''/g")"
}

# Prints $1 as one word of an Exec line. A desktop file has two layers of
# escapes: one for all values, and one for quoted words.
desktop_quoted() {
  printf '"%s"' "$(printf '%s' "$1" | sed -e 's/[\\"`$]/\\&/g' -e 's/\\/\\\\/g' -e 's/%/%%/g')"
}

write_launchers() {
  {
    printf '#!/bin/sh\n# Starts D&D DM Toolkit. Written by install.sh, which replaces it.\n'
    printf 'self=%s\n' "$(shell_quoted "$command_file")"
    printf 'launch=%s\n' "$(shell_quoted "$lib/current/launch.sh")"
    cat <<'LAUNCHER'
# What messages tell people to type.
if [ "$(command -v dm-toolkit)" = "$self" ]; then
  DMTK_COMMAND=dm-toolkit
else
  DMTK_COMMAND="\"$self\""
fi
export DMTK_COMMAND
exec "$launch" "$@"
LAUNCHER
  } | write_file "$command_file" 755

  if [ "$system" = Darwin ]; then
    printf '#!/bin/sh\n# Written by install.sh, which replaces it.\nDMTK_WINDOW=1 exec %s --open\n' \
      "$(shell_quoted "$command_file")" | write_file "$shortcut" 755
  else
    {
      printf '[Desktop Entry]\nType=Application\nName=DM Toolkit\n'
      printf 'Comment=Battle maps, sounds and fights for your D&D game\n'
      printf 'Exec=env DMTK_WINDOW=1 %s --open\n' "$(desktop_quoted "$command_file")"
      printf 'Icon=%s\n' "$(printf '%s' "$lib/current/assets/tokens/dragon.svg" | sed 's/\\/\\\\/g')"
      printf 'Terminal=true\nCategories=Game;\n'
    } | write_file "$shortcut" 644
  fi
}

remove_old_versions() {
  for folder in "$lib/versions"/*; do
    if [ "$folder" = "$fresh" ] || is_current "$folder"; then continue; fi
    # Data next to the program is not normal, but never throw it away.
    [ ! -e "$folder/data" ] || continue
    rm -rf -- "${folder:?}" || printf 'Could not remove the old version in %s.\n' "$folder" >&2
  done
  # Left behind if an earlier install was killed outright.
  for folder in "$lib"/download.*; do
    if [ -d "$folder" ] && [ "$folder" != "$work" ]; then rm -rf -- "${folder:?}"; fi
  done
}

stop_on_signals() {
  trap 'exit 129' HUP
  trap 'exit 130' INT
  trap 'exit 143' TERM
}

main() {
  case ${1-} in
    -h | --help)
      usage
      return
      ;;
  esac
  if [ "$#" != 0 ]; then
    usage >&2
    die 'This takes no arguments.' 2
  fi
  [ "$(id -u)" != 0 ] ||
    die 'Do not run this as root or with sudo. Run it again as your normal user.' 4
  trap cleanup EXIT
  stop_on_signals

  find_system
  check_requirements
  set_places
  stop_if_running

  base=${DMTK_DOWNLOAD:-"$default_base"}
  base=${base%/}
  if [ "$base" != "$default_base" ]; then
    printf 'Downloading from %s, because DMTK_DOWNLOAD is set.\n' "$base"
  fi
  # curl takes no spaces in an address.
  base=$(printf '%s' "$base" | sed 's/ /%20/g')

  old_version=''
  if [ -e "$lib/current" ]; then
    old_version=$(read_version "$lib/current")
    old_version=${old_version:-unknown}
  fi
  if [ -n "$release" ]; then headline "$release"; fi
  make_folders

  printf 'Downloading…\n'
  package="dm-toolkit-$target.tar.gz"
  download SHA256SUMS -s
  if [ -t 2 ]; then download "$package" --progress-bar; else download "$package" -s; fi

  printf 'Checking the download…\n'
  check_download "$package"

  tar -xzf "$work/$package" -C "$work" || cannot_write "$lib"
  version=$(read_version "$work/dm-toolkit")
  [ -n "$version" ] || die 'The downloaded file is damaged. Run the command again.'
  # The package decides, whatever version this script came with.
  if [ "$version" != "$release" ]; then headline "$version"; fi
  printf 'Installing…\n'
  goal="$lib/versions/$version-$(date +%s)-$$"
  # mv would put it inside a folder that is there already.
  [ ! -e "$goal" ] || die 'Another install is running. Wait a moment, then run the command again.'
  fresh=$goal
  mv -- "$work/dm-toolkit" "$fresh" || cannot_write "$lib/versions"
  new_node "$fresh/check.mjs" >/dev/null || die 'This version does not work on this computer.'

  stop_if_running
  rm -f -- "${lib:?}/current.new"
  ln -s "versions/${fresh##*/}" "$lib/current.new" || cannot_write "$lib"
  # From here until the launchers fit the new version, nothing may stop this.
  trap '' HUP INT TERM
  # Node, because mv would move the link into the folder that current links to.
  new_node -e 'fs.renameSync(process.argv[1], process.argv[2])' -- "$lib/current.new" "$lib/current" ||
    cannot_write "$lib/current"
  write_launchers
  stop_on_signals
  remove_old_versions

  if [ "$system" = Darwin ]; then
    printf '\nDone. To start, open "DM Toolkit" in the Applications folder of your home folder.\n'
  else
    printf '\nDone. To start, open "DM Toolkit" from your applications menu.\n'
  fi
  printf 'Or run: %s --open\n' "$command_file"
  printf 'Your data is kept in: %s\n' "$data"
  printf 'To update, run this command again.\n'
}

main "$@"
