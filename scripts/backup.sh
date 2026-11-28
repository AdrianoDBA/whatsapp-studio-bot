#!/usr/bin/env bash
set -e

DIR="$( cd "$( dirname "${BASH_SOURCE[0]}" )/.." && pwd )"
cd "$DIR"

# Carrega DATABASE_URL do .env.local quando existir
if [ -f "$DIR/.env.local" ]; then
  set -a
  # shellcheck disable=SC1091
  source "$DIR/.env.local"
  set +a
fi

DB_URL="${DATABASE_URL:-postgresql://postgres:postgres@127.0.0.1:44322/postgres}"
STAMP="$(date +%Y%m%d-%H%M%S)"
BACKUP_ROOT="$DIR/backups"
TARGET="$BACKUP_ROOT/atendeai-$STAMP"

mkdir -p "$TARGET"

echo "💾 [1/3] Exportando banco de dados PostgreSQL..."
DB_CONT="$(docker ps --format '{{.Names}}' 2>/dev/null | grep '^supabase_db_' | head -n1 || true)"
if echo "$DB_URL" | grep -qE '@(127\.0\.0\.1|localhost)[:/]' && [ -n "$DB_CONT" ]; then
  docker exec "$DB_CONT" pg_dump -U postgres postgres --clean --if-exists --no-owner --no-acl > "$TARGET/database.sql"
elif command -v pg_dump >/dev/null 2>&1; then
  pg_dump "$DB_URL" --clean --if-exists --no-owner --no-acl -f "$TARGET/database.sql"
elif [ -n "$DB_CONT" ]; then
  docker exec "$DB_CONT" pg_dump -U postgres postgres --clean --if-exists --no-owner --no-acl > "$TARGET/database.sql"
else
  echo "❌ Nem pg_dump local nem container supabase_db_* encontrados."
  rm -rf "$TARGET"
  exit 1
fi

echo "📱 [2/3] Salvando sessão do WhatsApp e .env.local..."
if [ -d "$DIR/whatsapp-gateway/auth_session" ]; then
  tar -czf "$TARGET/whatsapp_auth_session.tar.gz" -C "$DIR/whatsapp-gateway" auth_session
fi
if [ -d "$DIR/whatsapp-gateway/auth_info" ]; then
  tar -czf "$TARGET/whatsapp_auth_info.tar.gz" -C "$DIR/whatsapp-gateway" auth_info
fi
if [ -f "$DIR/.env.local" ]; then
  cp "$DIR/.env.local" "$TARGET/.env.local"
fi

echo "🧹 [3/3] Mantendo apenas os 14 backups mais recentes..."
ls -1dt "$BACKUP_ROOT"/atendeai-* 2>/dev/null | tail -n +15 | xargs rm -rf 2>/dev/null || true

echo "✅ Backup concluído em: $TARGET"
ls -lh "$TARGET"
