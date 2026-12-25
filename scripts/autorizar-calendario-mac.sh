#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
SWIFT_SRC="$PROJECT_DIR/scripts/macos-calendar-eventkit.swift"
CACHE_DIR="$PROJECT_DIR/.cache"
CLI_BIN="$CACHE_DIR/macos-calendar-eventkit"

APP_DIR="$HOME/Library/Application Support/AtendeAI/AtendeAICalendarHelper.app"
APP_CONTENTS="$APP_DIR/Contents"
APP_MACOS="$APP_CONTENTS/MacOS"
APP_EXEC="$APP_MACOS/AtendeAICalendarHelper"
APP_PLIST="$APP_CONTENTS/Info.plist"
BUNDLE_ID="com.atendeai.calendar-helper"

if [[ "$(uname -s)" != "Darwin" ]]; then
  echo "Este script só funciona no macOS."
  exit 1
fi

if ! command -v swiftc >/dev/null 2>&1; then
  echo "Erro: swiftc não encontrado. Instale as ferramentas de linha de comando com: xcode-select --install"
  exit 1
fi

mkdir -p "$CACHE_DIR" "$APP_MACOS"

cat > "$APP_PLIST" <<'PLIST'
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleDevelopmentRegion</key>
  <string>pt_BR</string>
  <key>CFBundleExecutable</key>
  <string>AtendeAICalendarHelper</string>
  <key>CFBundleIdentifier</key>
  <string>com.atendeai.calendar-helper</string>
  <key>CFBundleInfoDictionaryVersion</key>
  <string>6.0</string>
  <key>CFBundleName</key>
  <string>AtendeAI Calendar Helper</string>
  <key>CFBundleDisplayName</key>
  <string>AtendeAI Calendar Helper</string>
  <key>CFBundlePackageType</key>
  <string>APPL</string>
  <key>CFBundleShortVersionString</key>
  <string>1.0</string>
  <key>CFBundleVersion</key>
  <string>1</string>
  <key>LSMinimumSystemVersion</key>
  <string>12.0</string>
  <key>LSUIElement</key>
  <true/>
  <key>NSCalendarsFullAccessUsageDescription</key>
  <string>O AtendeAI precisa de Acesso Total aos seus Calendários (iCloud/iOS/Mac) para consultar compromissos e enviar lembretes no seu WhatsApp.</string>
  <key>NSCalendarsUsageDescription</key>
  <string>O AtendeAI precisa ler seus Calendários (iCloud/iOS/Mac) para consultar compromissos e enviar lembretes no seu WhatsApp.</string>
</dict>
</plist>
PLIST

if [[ ! -f "$APP_EXEC" || "$SWIFT_SRC" -nt "$APP_EXEC" ]]; then
  echo "Compilando app auxiliar independente AtendeAI Calendar Helper..."
  swiftc -O "$SWIFT_SRC" -o "$APP_EXEC"
  codesign --force --sign - --identifier "$BUNDLE_ID" "$APP_DIR"
fi

if [[ ! -f "$CLI_BIN" || "$SWIFT_SRC" -nt "$CLI_BIN" ]]; then
  swiftc -O "$SWIFT_SRC" -o "$CLI_BIN"
fi

TMP_AUTH="$(mktemp "${TMPDIR:-/tmp}/atendeai-cal-auth.XXXXXX.json")"
TMP_RANGE="$(mktemp "${TMPDIR:-/tmp}/atendeai-cal-range.XXXXXX.json")"
trap 'rm -f "$TMP_AUTH" "$TMP_RANGE"' EXIT

echo "Solicitando permissão permanente de Acesso Total para 'AtendeAI Calendar Helper'..."
open -W -g -n -a "$APP_DIR" --args --request-access --out "$TMP_AUTH"
AUTH_JSON="$(cat "$TMP_AUTH" 2>/dev/null || echo '{"ok":false,"status":"error"}')"
echo "$AUTH_JSON"

CUR_YEAR="$(date +%Y)"
NEXT_YEAR="$((CUR_YEAR + 1))"

if echo "$AUTH_JSON" | grep -q '"status":"authorized"'; then
  echo ""
  echo "Permissão permanente confirmada! Testando leitura de ${CUR_YEAR}-01-01 até ${NEXT_YEAR}-12-31..."
  open -W -g -n -a "$APP_DIR" --args --range "${CUR_YEAR}-01-01" "${NEXT_YEAR}-12-31" --limit 20 --out "$TMP_RANGE"
  python3 - "$TMP_RANGE" <<'PY'
import json, sys
with open(sys.argv[1], "r", encoding="utf-8") as f:
  data = json.load(f)
print(f"Calendários encontrados ({data.get('calendarCount', 0)}): " + ", ".join(data.get("calendars", [])))
events = data.get("events", [])
print(f"Primeiros eventos exibidos: {len(events)}")
for ev in events[:20]:
  when = "Dia inteiro" if ev.get("allDay") else (ev.get("startTimeLocal") or "--:--")
  print(f"  - {ev.get('startDateLocal')} {when} | {ev.get('title')} [{ev.get('calendarName')}]")
PY
  echo ""
  echo "Pronto! Agora a permissão pertence diretamente ao 'AtendeAI Calendar Helper' e funciona sempre (Terminal, Antigravity ou segundo plano)."
else
  echo ""
  echo "Permissão ainda não concedida para 'AtendeAI Calendar Helper'."
  echo "Abra: Ajustes do Sistema -> Privacidade e Segurança -> Calendários"
  echo "e marque 'Acesso Total' para 'AtendeAI Calendar Helper'."
  echo "Alternativa imediata: cole o link iCloud (webcal:// ou https:// .ics) em Agenda -> Meus Avisos & Calendários."
  exit 2
fi
