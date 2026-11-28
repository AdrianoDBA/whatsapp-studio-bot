#!/usr/bin/env bash
set -e

DIR="$( cd "$( dirname "${BASH_SOURCE[0]}" )/.." && pwd )"
TARGET="${1:-}"

if [ -z "$TARGET" ]; then
  echo "Uso: ./scripts/restaurar-backup.sh backups/atendeai-YYYYMMDD-HHMMSS"
  exit 1
fi

if [ ! -d "$TARGET" ]; then
  echo "❌ Pasta de backup não encontrada: $TARGET"
  exit 1
fi

if [ -f "$DIR/.env.local" ]; then
  set -a
  # shellcheck disable=SC1091
  source "$DIR/.env.local"
  set +a
fi

DB_URL="${DATABASE_URL:-postgresql://postgres:postgres@127.0.0.1:44322/postgres}"

if [ -f "$TARGET/database.sql" ]; then
  echo "🐘 Restaurando banco PostgreSQL a partir de $TARGET/database.sql..."
  psql "$DB_URL" -v ON_ERROR_STOP=0 -f "$TARGET/database.sql" >/dev/null
fi

if [ -f "$TARGET/whatsapp_auth_session.tar.gz" ]; then
  echo "📱 Restaurando sessão do WhatsApp..."
  mkdir -p "$DIR/whatsapp-gateway"
  tar -xzf "$TARGET/whatsapp_auth_session.tar.gz" -C "$DIR/whatsapp-gateway"
fi

if [ -f "$TARGET/.env.local" ] && [ ! -f "$DIR/.env.local" ]; then
  cp "$TARGET/.env.local" "$DIR/.env.local"
fi

echo "✅ Restauração concluída!"
