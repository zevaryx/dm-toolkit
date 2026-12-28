#!/bin/sh
# Starts the app with its own Node. All arguments go to the app.
set -eu

# The real path, because install.sh looks for it to see if the app is running.
# The subshell keeps the current folder, which a relative --data counts from.
here=$(CDPATH='' cd -P -- "$(dirname -- "$0")" && pwd -P)

data=${DMTK_DATA:-}
if [ -z "$data" ]; then
  if [ "$(uname -s)" = Darwin ]; then
    data="${HOME:?}/Library/Application Support/DM Toolkit/data"
  else
    # Only a full path counts, as the XDG rules say.
    case ${XDG_DATA_HOME:-} in
      /*) data="$XDG_DATA_HOME/dm-toolkit/data" ;;
      *) data="${HOME:?}/.local/share/dm-toolkit/data" ;;
    esac
  fi
fi

# ~/.local/bin/dm-toolkit sets this to its own name.
DMTK_COMMAND=${DMTK_COMMAND:-"\"$here/launch.sh\""}
export DMTK_COMMAND

set -- "$here/node/bin/node" --disable-warning=ExperimentalWarning \
  "$here/src/server/main.ts" --data "$data" "$@"
if [ -z "${DMTK_WINDOW:-}" ]; then exec "$@"; fi

# Started from a shortcut, which sets DMTK_WINDOW: the window closes when this
# ends, so leave time to read an error.
unset DMTK_WINDOW
# Ctrl+C goes to the app and to this script. The app stops by itself, and this
# has to be there afterwards. ":" and not "", which the app would inherit.
trap : INT
status=0
"$@" || status=$?
trap - INT
case $status in
  # A normal stop, or closed or stopped by a signal before the app was ready.
  0 | 129 | 130 | 143) ;;
  *)
    printf '\nPress Enter to close this window.'
    read -r _ || :
    ;;
esac
exit "$status"
