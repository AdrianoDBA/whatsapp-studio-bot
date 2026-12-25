#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
SWIFT_SRC="$PROJECT_DIR/scripts/macos-calendar-eventkit.swift"
CACHE_DIR="$PROJECT_DIR/.cache"
BIN_PATH="$CACHE_DIR/macos-calendar-eventkit"

if [[ "$(uname -s)" != "Darwin" ]]; then
  echo "Este script só funciona no macOS."
  exit 1
fi

mkdir -p "$CACHE_DIR"

if ! command -v swiftc >/dev/null 2>&1; then
  echo "Erro: swiftc não encontrado. Instale as ferramentas de linha de comando com: xcode-select --install"
  exit 1
fi

if [[ ! -f "$BIN_PATH" || "$SWIFT_SRC" -nt "$BIN_PATH" ]]; then
  echo "Compilando helper nativo do EventKit..."
  swiftc -O "$SWIFT_SRC" -o "$BIN_PATH"
fi

echo "Solicitando permissão oficial do macOS para acessar seus Calendários (iCloud/iOS/Mac)..."
AUTH_JSON="$("$BIN_PATH" --request-access)"
echo "$AUTH_JSON"

CUR_YEAR="$(date +%Y)"
NEXT_YEAR="$((CUR_YEAR + 1))"

if echo "$AUTH_JSON" | grep -q '"status":"authorized"'; then
  echo ""
  echo "Permissão confirmada! Testando leitura de ${CUR_YEAR}-01-01 até ${NEXT_YEAR}-12-31..."
  "$BIN_PATH" --range "${CUR_YEAR}-01-01" "${NEXT_YEAR}-12-31" --limit 20 | python3 -c '
import json, sys
data = json.load(sys.stdin)
print(f"Calendários encontrados ({data.get(\"calendarCount\", 0)}): " + ", ".join(data.get("calendars", [])))
events = data.get("events", [])
print(f"Primeiros eventos exibidos: {len(events)}")
for ev in events[:20]:
  when = "Dia inteiro" if ev.get("allDay") else (ev.get("startTimeLocal") or "--:--")
  print(f"  - {ev.get(\"startDateLocal\")} {when} | {ev.get(\"title\")} [{ev.get(\"calendarName\")}]")
'
  echo ""
  echo "Pronto! Agora o AtendeAI consegue consultar sua agenda do Mac/iCloud rapidamente."
else
  echo ""
  echo "Permissão ainda não concedida."
  echo "Se o popup não apareceu ou foi negado, abra:"
  echo "  Ajustes do Sistema -> Privacidade e Segurança -> Calendários"
  echo "e ative o acesso para Terminal (ou o app usado para rodar o AtendeAI)."
  echo "Alternativa imediata: cole o link iCloud (webcal:// ou https:// .ics) em Agenda -> Meus Avisos & Calendários."
  exit 2
fi
