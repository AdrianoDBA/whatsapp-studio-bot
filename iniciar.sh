#!/usr/bin/env bash
set -e

DIR="$( cd "$( dirname "${BASH_SOURCE[0]}" )" && pwd )"
cd "$DIR"
mkdir -p "$DIR/logs"

HEADLESS=0
DEV_MODE=0
FORCE_REBUILD=0
FOREGROUND=0

for arg in "$@"; do
  case "$arg" in
    --headless) HEADLESS=1 ;;
    --dev) DEV_MODE=1 ;;
    --rebuild) FORCE_REBUILD=1 ;;
    --foreground) FOREGROUND=1 ;;
  esac
done

if [ "${ATENDEAI_HEADLESS:-0}" = "1" ]; then
  HEADLESS=1
fi

stop_pid_file() {
  local pid_file="$1"
  if [ ! -f "$pid_file" ]; then
    return 0
  fi
  local pid
  pid="$(cat "$pid_file" 2>/dev/null || true)"
  rm -f "$pid_file"
  if [ -z "$pid" ] || [ "$pid" = "$$" ] || ! kill -0 "$pid" 2>/dev/null; then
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

port_open() {
  local host="$1"
  local port="$2"
  node -e '
    const net = require("net");
    const s = net.connect({ host: process.argv[1], port: Number(process.argv[2]) });
    const t = setTimeout(() => { s.destroy(); process.exit(1); }, 800);
    s.on("connect", () => { clearTimeout(t); s.end(); process.exit(0); });
    s.on("error", () => { clearTimeout(t); process.exit(1); });
  ' "$host" "$port" 2>/dev/null
}

compute_build_hash() {
  node -e '
    const crypto = require("crypto");
    const fs = require("fs");
    const path = require("path");
    const cp = require("child_process");

    const hash = crypto.createHash("sha256");
    try {
      hash.update(cp.execSync("git rev-parse HEAD 2>/dev/null || true").toString());
      hash.update(
        cp.execSync("git status --porcelain app components config lib proxy.ts next.config.ts package.json 2>/dev/null || true").toString()
      );
    } catch {}

    const targets = ["app", "components", "config", "lib", "proxy.ts", "next.config.ts", "package.json"];
    const walk = (p) => {
      if (!fs.existsSync(p)) return;
      const st = fs.statSync(p);
      if (st.isDirectory()) {
        for (const entry of fs.readdirSync(p).sort()) {
          walk(path.join(p, entry));
        }
      } else {
        hash.update(`${p}:${Math.trunc(st.mtimeMs)}:${st.size}\n`);
      }
    };
    for (const t of targets) walk(t);
    process.stdout.write(hash.digest("hex"));
  '
}

cleanup_on_exit() {
  rm -f "$DIR/logs/iniciar.pid"
}

echo ""
echo "=========================================================="
echo "   🚀 INICIANDO ATENDEAI — MODO AUTÔNOMO LOCAL"
echo "=========================================================="
echo ""

# 1. Garante .env.local e exibe licença deste computador
if [ ! -f "$DIR/.env.local" ] && [ -f "$DIR/.env.example" ]; then
  echo "⚙️  Configurando .env.local..."
  cp "$DIR/.env.example" "$DIR/.env.local"
fi

node "$DIR/scripts/verificar-licenca.mjs" || true

# 1b. Garante dependências instaladas (raiz e whatsapp-gateway) caso tenham sido limpas do disco
if [ ! -d "$DIR/node_modules/next" ]; then
  echo "📦 Instalando dependências do aplicativo (node_modules ausente)..."
  npm ci --no-audit --no-fund --prefix "$DIR"
fi
if [ ! -d "$DIR/whatsapp-gateway/node_modules/@whiskeysockets/baileys" ]; then
  echo "📦 Instalando dependências do Gateway WhatsApp (whatsapp-gateway/node_modules ausente)..."
  npm ci --no-audit --no-fund --prefix "$DIR/whatsapp-gateway"
fi

# 2. Instância única: encerra graciosamente qualquer execução anterior
echo "🧹 [1/5] Verificando instâncias anteriores..."
stop_pid_file "$DIR/logs/iniciar.pid"
stop_pid_file "$DIR/logs/web.supervisor.pid"
stop_pid_file "$DIR/logs/gateway.supervisor.pid"
stop_pid_file "$DIR/logs/worker.supervisor.pid"
stop_pid_file "$DIR/logs/caffeinate.pid"

for pat in "node.*gateway\.js" "node.*scripts/worker\.mjs" "next-server" "next.*(dev|start)" "\.next/standalone/server\.js"; do
  pkill -TERM -f "$pat" 2>/dev/null || true
done
sleep 0.5
for port in 3000 5006; do
  free_port_safely "$port"
done

echo "$$" > "$DIR/logs/iniciar.pid"
trap cleanup_on_exit EXIT INT TERM

# 3. Garante Docker Desktop e Supabase local prontos ANTES de subir o site
echo "🐳 [2/5] Verificando Docker Desktop e banco local..."
if command -v docker >/dev/null 2>&1 && ! docker info >/dev/null 2>&1; then
  if pgrep -f "Docker Desktop" >/dev/null 2>&1 && ! pgrep -f "com\.docker\.backend" >/dev/null 2>&1; then
    echo "   ⚠️ Docker Desktop estava travado em segundo plano (sem motor). Reiniciando app..."
    osascript -e 'quit app "Docker Desktop"' 2>/dev/null || pkill -TERM -f "Docker Desktop" 2>/dev/null || true
    for _wait in 1 2 3 4 5; do
      pgrep -f "Docker Desktop" >/dev/null 2>&1 || break
      sleep 1
    done
    sleep 2
    open -a Docker 2>/dev/null || true
  else
    echo "   Iniciando Docker Desktop (aguardando motor ficar verde)..."
    docker desktop start >/dev/null 2>&1 || open -a Docker 2>/dev/null || true
  fi
  docker_ok=0
  for i in $(seq 1 30); do
    if docker info >/dev/null 2>&1; then
      docker_ok=1
      break
    fi
    if [ $((i % 5)) -eq 0 ]; then
      echo "   ⏳ Aguardando Docker Desktop responder ($((i * 3))s/90s)..."
    fi
    sleep 3
  done
  if [ "$docker_ok" != "1" ]; then
    echo ""
    echo "❌ O Docker Desktop não respondeu após 90 segundos."
    echo "👉 Abra o app Docker Desktop no Mac, confirme que o ícone ficou verde (Engine running) e rode ./iniciar.sh novamente."
    exit 1
  fi
fi

if ! port_open "127.0.0.1" 44321 || ! port_open "127.0.0.1" 44322; then
  echo "🐘 Subindo Supabase local (portas 44321 e 44322)..."
  if ! env -u HTTP_PROXY -u HTTPS_PROXY -u http_proxy -u https_proxy -u ALL_PROXY -u all_proxy npx supabase start > "$DIR/logs/supabase.log" 2>&1; then
    echo ""
    echo "❌ Falha ao iniciar o Supabase local. Últimas linhas de logs/supabase.log:"
    tail -n 25 "$DIR/logs/supabase.log" || true
    exit 1
  fi
  if ! port_open "127.0.0.1" 44321 || ! port_open "127.0.0.1" 44322; then
    echo "❌ Supabase iniciou mas as portas 44321/44322 não responderam. Confira logs/supabase.log."
    exit 1
  fi
fi
echo "✅ Banco Supabase ONLINE (127.0.0.1:44321 e 44322)"

if port_open "127.0.0.1" 3000; then
  docker_holders=""
  if command -v docker >/dev/null 2>&1; then
    docker_holders="$(docker ps --filter "publish=3000" --format "{{.Names}}" 2>/dev/null | tr '\n' ' ' | sed 's/ *$//')"
  fi
  echo ""
  if [ -n "$docker_holders" ]; then
    echo "❌ A porta 3000 já está ocupada pelo container Docker: $docker_holders"
    echo "👉 Para liberar a porta 3000 sem apagar o container, rode:"
    echo "   docker stop $docker_holders && docker update --restart=no $docker_holders"
  else
    echo "❌ A porta 3000 já está ocupada por outro processo:"
    lsof -nP -iTCP:3000 -sTCP:LISTEN 2>/dev/null || true
  fi
  exit 1
fi

# 4. Preserva cache local de embeddings fora da pasta .next e prepara build de produção
HF_PERSIST_DIR="${ATENDEAI_HF_CACHE_DIR:-$HOME/.cache/atendeai/hf-models}"
if [ ! -d "$HF_PERSIST_DIR/Xenova" ]; then
  for legacy_hf in "$DIR/.next/standalone/.cache/hf-models" "$DIR/.cache/hf-models"; do
    if [ -d "$legacy_hf/Xenova" ]; then
      mkdir -p "$HF_PERSIST_DIR"
      cp -Rn "$legacy_hf/." "$HF_PERSIST_DIR/" 2>/dev/null || true
      break
    fi
  done
fi

if [ "$DEV_MODE" = "0" ]; then
  CURRENT_HASH="$(compute_build_hash)"
  SAVED_HASH=""
  if [ -f "$DIR/.next/.atendeai-build-hash" ]; then
    SAVED_HASH="$(cat "$DIR/.next/.atendeai-build-hash" 2>/dev/null || true)"
  fi

  if [ "$FORCE_REBUILD" = "1" ] || [ ! -f "$DIR/.next/BUILD_ID" ] || [ "$CURRENT_HASH" != "$SAVED_HASH" ]; then
    echo "🏗️  [3/5] Compilando versão rápida de produção (feita apenas quando há alteração no código)..."
    rm -rf "$DIR/.next"
    npm run build
    printf '%s' "$CURRENT_HASH" > "$DIR/.next/.atendeai-build-hash"
  else
    echo "⚡ [3/5] Build de produção em dia — pulando recompilação!"
  fi
else
  echo "🛠️  [3/5] Modo desenvolvimento (--dev): limpando cache antigo do Turbopack..."
  rm -rf "$DIR/.next/dev/cache" "$DIR/.next/dev/lock"
fi

# 5. Inicia caffeinate, Gateway WhatsApp e Worker
if [ "${ATENDEAI_NO_SLEEP:-1}" = "1" ] && command -v caffeinate >/dev/null 2>&1; then
  nohup caffeinate -dims </dev/null >/dev/null 2>&1 &
  CAF_PID=$!
  echo "$CAF_PID" > "$DIR/logs/caffeinate.pid"
  disown -h "$CAF_PID" 2>/dev/null || disown "$CAF_PID" 2>/dev/null || true
fi

# Carrega .env e .env.local ANTES de subir Gateway, Worker e Next.js (mesmo APP_SECRET e PORT=3000 em todos)
# Garante segredos fortes no .env.local sem nunca sobrescrever ENCRYPTION_KEY já existente.
if [ -f "$DIR/.env.local" ]; then
  node -e '
    const crypto = require("crypto");
    const fs = require("fs");
    const envPath = process.argv[1];
    let text = fs.readFileSync(envPath, "utf8");
    const lines = text.split(/\r?\n/);
    const getVal = (k) => {
      const line = lines.find((l) => l.trim().startsWith(k + "="));
      return line ? line.slice(line.indexOf("=") + 1).trim() : "";
    };
    const setVal = (k, v) => {
      const idx = lines.findIndex((l) => l.trim().startsWith(k + "="));
      if (idx >= 0) lines[idx] = `${k}=${v}`;
      else lines.push(`${k}=${v}`);
    };
    let changed = false;
    const appSecret = getVal("APP_SECRET");
    if (!appSecret || appSecret === "studio_bot_app_secret_2026" || appSecret.length < 24) {
      setVal("APP_SECRET", crypto.randomBytes(32).toString("hex"));
      changed = true;
      console.log("🔐 APP_SECRET rotacionado com segredo criptográfico forte no .env.local.");
    }
    const gwSecret = getVal("WHATSAPP_GATEWAY_SECRET");
    if (!gwSecret || gwSecret === "studio_bot_app_secret_2026" || gwSecret.length < 24) {
      setVal("WHATSAPP_GATEWAY_SECRET", crypto.randomBytes(32).toString("hex"));
      changed = true;
      console.log("🔐 WHATSAPP_GATEWAY_SECRET gerado com segredo criptográfico forte no .env.local.");
    }
    if (changed) {
      fs.writeFileSync(envPath, lines.join("\n").replace(/\n{3,}/g, "\n\n").trimEnd() + "\n", { mode: 0o600 });
    }
  ' "$DIR/.env.local"
fi

set -a
[ -f "$DIR/.env" ] && chmod 600 "$DIR/.env" 2>/dev/null || true
[ -f "$DIR/.env.local" ] && chmod 600 "$DIR/.env.local" 2>/dev/null || true
[ -d "$DIR/whatsapp-gateway/auth_session" ] && chmod 700 "$DIR/whatsapp-gateway/auth_session" 2>/dev/null || true
[ -f "$DIR/.env" ] && source "$DIR/.env"
[ -f "$DIR/.env.local" ] && source "$DIR/.env.local"
set +a
export PORT=3000
export NEXT_PORT=3000
export ATENDEAI_HOST="${ATENDEAI_HOST:-127.0.0.1}"
export HOSTNAME="$ATENDEAI_HOST"
export ATENDEAI_LICENSE_FILE="$DIR/.atendeai-license.json"
export NO_PROXY="127.0.0.1,localhost${NO_PROXY:+,$NO_PROXY}"
export no_proxy="$NO_PROXY"

echo "📱 [4/5] Iniciando Gateway WhatsApp (5006) e Worker (logs/worker.log)..."
nohup bash -c '
  trap "" INT HUP
  while true; do
    node "'"$DIR"'/whatsapp-gateway/gateway.js" >> "'"$DIR"'/logs/gateway.log" 2>&1 || true
    sleep 3
  done
' </dev/null >/dev/null 2>&1 &
GW_SUP_PID=$!
echo "$GW_SUP_PID" > "$DIR/logs/gateway.supervisor.pid"
disown -h "$GW_SUP_PID" 2>/dev/null || disown "$GW_SUP_PID" 2>/dev/null || true

nohup bash -c '
  trap "" INT HUP
  cd "'"$DIR"'"
  while true; do
    npm run worker >> "'"$DIR"'/logs/worker.log" 2>&1 || true
    sleep 3
  done
' </dev/null >/dev/null 2>&1 &
WK_SUP_PID=$!
echo "$WK_SUP_PID" > "$DIR/logs/worker.supervisor.pid"
disown -h "$WK_SUP_PID" 2>/dev/null || disown "$WK_SUP_PID" 2>/dev/null || true

echo "🌐 [5/5] Subindo Servidor Web na porta 3000 (supervisionado em segundo plano)..."
if [ "$DEV_MODE" = "1" ]; then
  nohup bash -c '
    trap "" INT HUP
    cd "'"$DIR"'"
    while true; do
      rm -f "'"$DIR"'/.next/dev/lock"
      npm run dev >> "'"$DIR"'/logs/web.log" 2>&1 || true
      echo "⚠️  Servidor Web dev encerrado — reiniciando em 2s..." >> "'"$DIR"'/logs/web.log"
      sleep 2
    done
  ' </dev/null >/dev/null 2>&1 &
  WEB_SUP_PID=$!
else
  if [ -f "$DIR/.next/standalone/server.js" ]; then
    mkdir -p "$DIR/.next/standalone/.next" "$DIR/.next/standalone/node_modules"
    rm -rf "$DIR/.next/standalone/.next/static" "$DIR/.next/standalone/public"
    [ -d "$DIR/.next/static" ] && cp -R "$DIR/.next/static" "$DIR/.next/standalone/.next/static"
    [ -d "$DIR/public" ] && cp -R "$DIR/public" "$DIR/.next/standalone/public"
    for native_pkg in "@huggingface" "@img" "sharp" "onnxruntime-node" "onnxruntime-common"; do
      if [ -e "$DIR/node_modules/$native_pkg" ]; then
        rm -rf "$DIR/.next/standalone/node_modules/$native_pkg"
        ln -s "$DIR/node_modules/$native_pkg" "$DIR/.next/standalone/node_modules/$native_pkg"
      fi
    done
    nohup bash -c '
      trap "" INT HUP
      cd "'"$DIR"'"
      while true; do
        PORT=3000 HOSTNAME="'"$ATENDEAI_HOST"'" NODE_ENV=production node "'"$DIR"'/.next/standalone/server.js" >> "'"$DIR"'/logs/web.log" 2>&1 || true
        echo "⚠️  Servidor Web encerrado — reiniciando em 2s..." >> "'"$DIR"'/logs/web.log"
        sleep 2
      done
    ' </dev/null >/dev/null 2>&1 &
    WEB_SUP_PID=$!
  else
    nohup bash -c '
      trap "" INT HUP
      cd "'"$DIR"'"
      while true; do
        NODE_ENV=production npx next start -H "'"$ATENDEAI_HOST"'" -p 3000 >> "'"$DIR"'/logs/web.log" 2>&1 || true
        echo "⚠️  Servidor Web encerrado — reiniciando em 2s..." >> "'"$DIR"'/logs/web.log"
        sleep 2
      done
    ' </dev/null >/dev/null 2>&1 &
    WEB_SUP_PID=$!
  fi
fi
echo "$WEB_SUP_PID" > "$DIR/logs/web.supervisor.pid"
disown -h "$WEB_SUP_PID" 2>/dev/null || disown "$WEB_SUP_PID" 2>/dev/null || true

gw_ready=0
web_ready=0
for _ in $(seq 1 70); do
  if [ "$gw_ready" = "0" ] && port_open "127.0.0.1" 5006; then
    gw_ready=1
  fi
  if [ "$web_ready" = "0" ] && port_open "127.0.0.1" 3000 && curl --noproxy "*" -fsS "http://127.0.0.1:3000/api/health" >/dev/null 2>&1; then
    web_ready=1
  fi
  if [ "$gw_ready" = "1" ] && [ "$web_ready" = "1" ]; then
    break
  fi
  sleep 0.5
done

if [ "$gw_ready" != "1" ] || [ "$web_ready" != "1" ]; then
  echo ""
  echo "❌ Falha ao confirmar todos os serviços no ar (gateway=$gw_ready, web=$web_ready)."
  if [ "$gw_ready" != "1" ]; then
    echo "--- Últimas linhas de logs/gateway.log ---"
    tail -n 20 "$DIR/logs/gateway.log" 2>/dev/null || true
  fi
  if [ "$web_ready" != "1" ]; then
    echo "--- Últimas linhas de logs/web.log ---"
    tail -n 20 "$DIR/logs/web.log" 2>/dev/null || true
  fi
  exit 1
fi

curl --noproxy "*" -s -X POST "http://127.0.0.1:5006/health-sync" >/dev/null 2>&1 || true
if [ "$HEADLESS" != "1" ]; then
  if command -v open >/dev/null 2>&1; then
    open "http://localhost:3000"
  elif command -v xdg-open >/dev/null 2>&1; then
    xdg-open "http://localhost:3000"
  fi
fi

echo ""
echo "=========================================================="
echo "  TUDO PRONTO! SERVIÇOS NO AR (SEGUNDO PLANO):"
echo "  👉 Painel Web:          http://localhost:3000"
echo "  👉 WhatsApp Gateway:    http://127.0.0.1:5006"
echo "  👉 Worker Automações:   logs/worker.log"
echo "  👉 Logs em tempo real:  tail -f logs/web.log logs/gateway.log"
echo "  👉 Pode fechar o Terminal sem derrubar o bot!"
echo "  👉 Para encerrar tudo: ./parar.sh"
echo "=========================================================="
echo ""

if [ "$FOREGROUND" = "1" ]; then
  tail -f "$DIR/logs/web.log" "$DIR/logs/gateway.log"
fi
