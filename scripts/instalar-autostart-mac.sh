#!/usr/bin/env bash
set -e

DIR="$( cd "$( dirname "${BASH_SOURCE[0]}" )/.." && pwd )"
PLIST="$HOME/Library/LaunchAgents/com.atendeai.local.plist"
mkdir -p "$HOME/Library/LaunchAgents" "$DIR/logs"

cat > "$PLIST" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>com.atendeai.local</string>
  <key>ProgramArguments</key>
  <array>
    <string>/bin/bash</string>
    <string>-lc</string>
    <string>export PATH="/opt/homebrew/bin:/usr/local/bin:\$PATH"; cd "$DIR" &amp;&amp; ./iniciar.sh --headless</string>
  </array>
  <key>WorkingDirectory</key>
  <string>$DIR</string>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <false/>
  <key>StandardOutPath</key>
  <string>$DIR/logs/autostart.stdout.log</string>
  <key>StandardErrorPath</key>
  <string>$DIR/logs/autostart.stderr.log</string>
</dict>
</plist>
EOF

launchctl unload "$PLIST" 2>/dev/null || true
launchctl load "$PLIST"

echo "✅ Inicialização automática instalada em: $PLIST"
echo "   Sempre que o Mac ligar, o AtendeAI subirá sozinho em modo 24/7."
echo "   Para remover depois: ./scripts/remover-autostart-mac.sh"
