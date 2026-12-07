#!/usr/bin/env bash

DIR="$( cd "$( dirname "${BASH_SOURCE[0]}" )" && pwd )"

stop_pid_file() {
  local pid_file="$1"
  if [ ! -f "$pid_file" ]; then
    return 0
  fi
  local pid
  pid="$(cat "$pid_file" 2>/dev/null || true)"
  rm -f "$pid_file"
  if [ -z "$pid" ] || ! kill -0 "$pid" 2>/dev/null; then
    return 0
  fi
  kill -TERM "$pid" 2>/dev/null || true
  for _ in $(seq 1 10); do
    if ! kill -0 "$pid" 2>/dev/null; then
      return 0
    fi
    sleep 0.2
  done
  kill -KILL "$pid" 2>/dev/null || true
}

free_port_safely() {
  local port="$1"
  local pids pid cmd
  pids="$(lsof -nP -iTCP:"$port" -sTCP:LISTEN -t 2>/dev/null || true)"
  [ -z "$pids" ] && return 0
  for pid in $pids; do
    cmd="$(ps -p "$pid" -o comm= 2>/dev/null || true)"
    case "$cmd" in
      *node*|*next*|*tsx*|*npm*)
        kill -TERM "$pid" 2>/dev/null || true
        ;;
    esac
  done
  sleep 0.4
  pids="$(lsof -nP -iTCP:"$port" -sTCP:LISTEN -t 2>/dev/null || true)"
  for pid in $pids; do
    cmd="$(ps -p "$pid" -o comm= 2>/dev/null || true)"
    case "$cmd" in
      *node*|*next*|*tsx*|*npm*)
        kill -KILL "$pid" 2>/dev/null || true
        ;;
    esac
  done
}

stop_pattern() {
  local pattern="$1"
  pkill -TERM -f "$pattern" 2>/dev/null || true
  for _ in $(seq 1 10); do
    if ! pgrep -f "$pattern" >/dev/null 2>&1; then
      return 0
    fi
    sleep 0.2
  done
  pkill -KILL -f "$pattern" 2>/dev/null || true
}

echo "🛑 Encerrando todos os serviços do AtendeAI..."

stop_pid_file "$DIR/logs/iniciar.pid"
stop_pid_file "$DIR/logs/web.supervisor.pid"
stop_pid_file "$DIR/logs/gateway.supervisor.pid"
stop_pid_file "$DIR/logs/worker.supervisor.pid"
stop_pid_file "$DIR/logs/caffeinate.pid"

stop_pattern "node.*gateway\.js"
stop_pattern "node.*scripts/worker\.mjs"
stop_pattern "next-server"
stop_pattern "next.*(dev|start)"
stop_pattern "\.next/standalone/server\.js"

for port in 3000 5006; do
  free_port_safely "$port"
done

echo "✅ Todos os serviços (Site, Gateway WhatsApp e Worker) foram desligados com sucesso."
