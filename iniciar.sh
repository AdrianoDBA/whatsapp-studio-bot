#!/usr/bin/env bash
set -e

DIR="$( cd "$( dirname "${BASH_SOURCE[0]}" )" && pwd )"
cd "$DIR"
mkdir -p "$DIR/logs"

echo ""
echo "=========================================================="
echo "   🚀 INICIANDO ATENDEAI — MODO AUTÔNOMO LOCAL"
echo "=========================================================="
echo ""

# 1. Garante que .env.local existe
if [ ! -f "$DIR/.env.local" ]; then
  echo "⚙️ Configurando .env.local..."
  if [ -f "$DIR/.env.example" ]; then
    cp "$DIR/.env.example" "$DIR/.env.local"
  fi
fi

# 1b. Exibe status da licença deste computador
node "$DIR/scripts/verificar-licenca.mjs" || true

# 2. Garante Docker Desktop ativo no macOS e inicia Supabase local
if command -v docker >/dev/null 2>&1 && ! docker info >/dev/null 2>&1; then
  echo "🐳 Iniciando Docker Desktop..."
  docker desktop start >/dev/null 2>&1 || open -a Docker 2>/dev/null || true
  for _i in $(seq 1 30); do
    if docker info >/dev/null 2>&1; then
      break
    fi
    sleep 2
  done
fi

if ! npx supabase status >/dev/null 2>&1; then
  echo "🐘 Iniciando banco de dados e pgvector local (Supabase)..."
  npx supabase start >/dev/null 2>&1 || true
fi

# 3. Limpa processos antigos e locks órfãos
echo "🧹 [1/4] Liberando portas 3000, 5006 e encerrando workers antigos..."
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
rm -f "$DIR/.next/dev/lock"
sleep 1

# 3b. Mantém o Mac acordado (evita desconexão do WhatsApp durante operação 24/7)
if [ "${ATENDEAI_NO_SLEEP:-1}" = "1" ] && command -v caffeinate >/dev/null 2>&1; then
  nohup caffeinate -dims </dev/null >/dev/null 2>&1 &
  CAF_PID=$!
  echo "$CAF_PID" > "$DIR/logs/caffeinate.pid"
  disown -h "$CAF_PID" 2>/dev/null || disown "$CAF_PID" 2>/dev/null || true
  echo "☕ Modo 24/7 ativo: caffeinate impedindo suspensão do Mac."
fi

# 4. Inicia Gateway do WhatsApp com supervisor (auto-restart em caso de queda)
echo "📱 [2/4] Iniciando Gateway do WhatsApp (porta 5006) com auto-restart..."
nohup bash -c '
  while true; do
    node "'"$DIR"'/whatsapp-gateway/gateway.js" >> "'"$DIR"'/logs/gateway.log" 2>&1 || true
    sleep 3
  done
' </dev/null >/dev/null 2>&1 &
GW_SUP_PID=$!
echo "$GW_SUP_PID" > "$DIR/logs/gateway.supervisor.pid"
disown -h "$GW_SUP_PID" 2>/dev/null || disown "$GW_SUP_PID" 2>/dev/null || true

# 5. Inicia Worker de Automações & RAG com supervisor (auto-restart em caso de queda)
echo "⚙️  [3/4] Iniciando Worker de Automações & RAG Local com auto-restart..."
nohup bash -c '
  cd "'"$DIR"'"
  while true; do
    npm run worker >> "'"$DIR"'/logs/worker.log" 2>&1 || true
    sleep 3
  done
' </dev/null >/dev/null 2>&1 &
WK_SUP_PID=$!
echo "$WK_SUP_PID" > "$DIR/logs/worker.supervisor.pid"
disown -h "$WK_SUP_PID" 2>/dev/null || disown "$WK_SUP_PID" 2>/dev/null || true

# 6. Aguarda o gateway responder
sleep 2
if curl -s http://127.0.0.1:5006/status > /dev/null 2>&1; then
  echo "✅ WhatsApp Gateway ONLINE (porta 5006)"
else
  echo "⚠️ WhatsApp Gateway iniciando em segundo plano..."
fi

# 7. Abre o navegador automaticamente (pula se passar --headless, usado no autostart)
if [ "${1:-}" != "--headless" ] && [ "${ATENDEAI_HEADLESS:-0}" != "1" ]; then
  (
    sleep 4
    if command -v open >/dev/null 2>&1; then
      open "http://localhost:3000"
    elif command -v xdg-open >/dev/null 2>&1; then
      xdg-open "http://localhost:3000"
    fi
  ) &
fi

echo "🌐 [4/4] Iniciando o Servidor Web Next.js (porta 3000)..."
echo ""
echo "=========================================================="
echo "  TUDO PRONTO! SERVIÇOS AUTÔNOMOS NO AR:"
echo "  👉 Painel Web:          http://localhost:3000"
echo "  👉 WhatsApp Gateway:    http://127.0.0.1:5006"
echo "  👉 Worker Automações:   logs/worker.log"
echo "  👉 Para encerrar tudo: ./parar.sh"
echo "=========================================================="
echo ""

trap 'exit 0' INT TERM
while true; do
  rm -f "$DIR/.next/dev/lock"
  npm run dev || true
  echo "⚠️ Servidor Web Next.js encerrado — reiniciando em 2s..."
  sleep 2
done
