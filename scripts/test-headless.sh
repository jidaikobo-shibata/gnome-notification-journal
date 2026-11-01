#!/bin/bash
set -eu
project=$(cd "$(dirname "$0")/.." && pwd)
sandbox=$(mktemp -d /tmp/notification-journal-test.XXXXXX)
export HOME="$sandbox/home"
export XDG_CONFIG_HOME="$sandbox/config"
export XDG_DATA_HOME="$sandbox/data"
export XDG_CACHE_HOME="$sandbox/cache"
export XDG_STATE_HOME="$sandbox/state"
export XDG_RUNTIME_DIR="$sandbox/runtime"
mkdir -p "$HOME" "$XDG_CONFIG_HOME" "$XDG_CACHE_HOME" \
  "$XDG_STATE_HOME" "$XDG_RUNTIME_DIR" "$XDG_DATA_HOME/gnome-shell/extensions"
chmod 700 "$XDG_RUNTIME_DIR"
extensions="$XDG_DATA_HOME/gnome-shell/extensions"
ln -s "$project" "$extensions/gnome-notification-journal@jidaikobo.shibata"
mkdir "$extensions/journal-test@local"
cp "$project/tests/driver.js" "$extensions/journal-test@local/extension.js"
cat > "$extensions/journal-test@local/metadata.json" <<'JSON'
{"uuid":"journal-test@local","name":"Journal test","description":"Isolated test driver","shell-version":["50"],"session-modes":["user","unlock-dialog"]}
JSON
mkdir -p "$XDG_DATA_HOME/applications"
cat > "$XDG_DATA_HOME/applications/journal-navigation-test.desktop" <<DESKTOP
[Desktop Entry]
Type=Application
Name=Journal navigation test
Exec=/usr/bin/touch $sandbox/state/app-opened
DESKTOP
unset DISPLAY WAYLAND_DISPLAY DBUS_SESSION_BUS_ADDRESS SESSION_MANAGER
export LIBGL_ALWAYS_SOFTWARE=1
printf 'Test artifacts: %s\n' "$sandbox"
dbus-run-session -- bash -eu -c '
 gsettings set org.gnome.desktop.interface enable-animations false
 gsettings set org.gnome.mutter dynamic-workspaces false
 gsettings set org.gnome.desktop.wm.preferences num-workspaces 2
 gsettings set org.gnome.shell disable-user-extensions false
 gsettings set org.gnome.shell enabled-extensions \
   "[\"gnome-notification-journal@jidaikobo.shibata\",\"journal-test@local\"]"
 gnome-shell --headless --wayland --no-x11 --virtual-monitor 1280x720 \
   >"$XDG_STATE_HOME/shell.log" 2>&1 &
 shell_pid=$!
 trap "kill $shell_pid 2>/dev/null || true" EXIT
 for i in $(seq 1 35); do
   test ! -f "$XDG_STATE_HOME/result" || break
   kill -0 "$shell_pid"
   sleep 1
 done
 cat "$XDG_STATE_HOME/result"
 grep -q "^PASS:" "$XDG_STATE_HOME/result"
 export WAYLAND_DISPLAY=wayland-0
 gdbus call --session --dest org.gnome.Shell.Extensions \
   --object-path /org/gnome/Shell/Extensions \
   --method org.gnome.Shell.Extensions.OpenExtensionPrefs \
   gnome-notification-journal@jidaikobo.shibata "" "{\"modal\": <false>}" \
   >"$XDG_STATE_HOME/prefs.log" 2>&1 &
 prefs_pid=$!
 for i in $(seq 1 25); do
   test ! -f "$XDG_STATE_HOME/focus-result" || break
   sleep 1
 done
 cat "$XDG_STATE_HOME/focus-result"
 grep -q "^PASS:" "$XDG_STATE_HOME/focus-result"
 gjs -m "$1/tests/prefs-smoke.js" "$1"
 cat "$XDG_STATE_HOME/prefs.log"
 gnome-extensions disable gnome-notification-journal@jidaikobo.shibata
 sleep 1
 if grep -E "JS ERROR|TypeError|ReferenceError|Notification Journal:" \
   "$XDG_STATE_HOME/shell.log" "$XDG_STATE_HOME/prefs.log"; then exit 1; fi
 python3 - <<PY
import json, os, stat
path = os.environ["XDG_DATA_HOME"] + "/notification-journal/history.json"
with open(path) as stream:
    entries = json.load(stream)["entries"]
assert any(e["title"] == "visible" for e in entries)
assert any(e["suppressed"] for e in entries)
assert stat.S_IMODE(os.stat(path).st_mode) == 0o600
print("PASS: persisted history and private file permissions")
PY
' bash "$project"
