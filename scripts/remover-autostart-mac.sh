#!/usr/bin/env bash
set -e

PLIST="$HOME/Library/LaunchAgents/com.atendeai.local.plist"
if [ -f "$PLIST" ]; then
  launchctl unload "$PLIST" 2>/dev/null || true
  rm -f "$PLIST"
  echo "✅ Inicialização automática removida ($PLIST)."
else
  echo "ℹ️ Nenhuma inicialização automática encontrada em $PLIST."
fi
