#!/bin/zsh
# Runs Ticket Pilot as an always-on macOS service instead of `next dev` in a terminal.
#
# Why: blocked tickets (customer reauth, external waits), Codex / merge / deploy polling and the Jira sync all live in
# the server process. `next dev` dies with the terminal, a code reload or the laptop going to sleep, and every wait
# stops with it. As a LaunchAgent the server starts at login, restarts if it crashes, and `caffeinate -i` keeps the
# Mac from idling to sleep while it runs (the lid must stay open, or the Mac on power with an external display).
#
#   scripts/launchd.sh install     build, then install and start the service (http://localhost:3100)
#   scripts/launchd.sh restart     rebuild after a code change and restart the service
#   scripts/launchd.sh uninstall   stop and remove the service
#   scripts/launchd.sh status      is it running? (logs: data/server.log)
#
# Stop any `npm run dev` on port 3100 first. Ticket Pilot keeps its pause switch: a paused pilot stays paused.
set -euo pipefail

LABEL="${TICKET_PILOT_LABEL:-io.ticket-pilot}"
DIR="$(cd "$(dirname "$0")/.." && pwd)"
PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"
NPM="$(command -v npm)"
NODE_DIR="$(dirname "$(command -v node)")"
DOMAIN="gui/$(id -u)"

write_plist() {
  mkdir -p "$HOME/Library/LaunchAgents"
  cat > "$PLIST" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>$LABEL</string>
  <key>WorkingDirectory</key><string>$DIR</string>
  <key>ProgramArguments</key>
  <array>
    <string>/usr/bin/caffeinate</string><string>-i</string>
    <string>$NPM</string><string>run</string><string>serve</string>
  </array>
  <key>EnvironmentVariables</key>
  <dict>
    <key>PATH</key><string>$NODE_DIR:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin</string>
    <key>NODE_ENV</key><string>production</string>
  </dict>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>ThrottleInterval</key><integer>30</integer>
  <key>StandardOutPath</key><string>$DIR/data/server.log</string>
  <key>StandardErrorPath</key><string>$DIR/data/server.log</string>
</dict>
</plist>
PLIST
}

case "${1:-status}" in
  install)
    (cd "$DIR" && "$NPM" run build)
    write_plist
    launchctl bootout "$DOMAIN/$LABEL" 2>/dev/null || true
    launchctl bootstrap "$DOMAIN" "$PLIST"
    echo "Installed and started: http://localhost:3100 (logs: $DIR/data/server.log)"
    ;;
  restart)
    (cd "$DIR" && "$NPM" run build)
    launchctl kickstart -k "$DOMAIN/$LABEL"
    echo "Rebuilt and restarted"
    ;;
  uninstall)
    launchctl bootout "$DOMAIN/$LABEL" 2>/dev/null || true
    rm -f "$PLIST"
    echo "Removed"
    ;;
  status)
    launchctl print "$DOMAIN/$LABEL" 2>/dev/null | grep -E "state =|pid =|last exit" || echo "Not installed"
    ;;
  *)
    echo "usage: $0 install|restart|uninstall|status" >&2
    exit 2
    ;;
esac
