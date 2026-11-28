#!/usr/bin/env bash

DIR="$( cd "$( dirname "${BASH_SOURCE[0]}" )" && pwd )"

echo "🛑 Encerrando todos os serviços do AtendeAI..."

if [ -f "$DIR/logs/gateway.supervisor.pid" ]; then
  kill -9 "$(cat "$DIR/logs/gateway.supervisor.pid")" 2>/dev/null || true
  rm -f "$DIR/logs/gateway.supervisor.pid"
fi

if [ -f "$DIR/logs/worker.supervisor.pid" ]; then
  kill -9 "$(cat "$DIR/logs/worker.supervisor.pid")" 2>/dev/null || true
  rm -f "$DIR/logs/worker.supervisor.pid"
fi

if [ -f "$DIR/logs/caffeinate.pid" ]; then
  kill -9 "$(cat "$DIR/logs/caffeinate.pid")" 2>/dev/null || true
  rm -f "$DIR/logs/caffeinate.pid"
fi

lsof -ti :3000 -ti :5006 | xargs kill -9 2>/dev/null || true
pkill -f "node.*gateway.js" 2>/dev/null || true
pkill -f "node.*scripts/worker.mjs" 2>/dev/null || true
pkill -f "next.*dev" 2>/dev/null || true

echo "✅ Todos os serviços (Site, Gateway WhatsApp e Worker) foram desligados com sucesso."
