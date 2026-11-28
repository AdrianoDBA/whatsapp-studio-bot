#!/usr/bin/env bash
set -e

PORTA="${PORT:-3000}"

echo "🌐 Preparando acesso remoto seguro para http://127.0.0.1:${PORTA}..."

if command -v cloudflared >/dev/null 2>&1; then
  echo "✅ Usando Cloudflare Quick Tunnel (HTTPS gratuito sem abrir portas no roteador)..."
  exec cloudflared tunnel --url "http://127.0.0.1:${PORTA}"
fi

if command -v tailscale >/dev/null 2>&1; then
  echo "✅ Tailscale detectado. IP privado na sua rede Tailscale:"
  tailscale ip -4 || true
  echo "Abra no celular conectado ao mesmo Tailscale: http://$(tailscale ip -4 | head -n1):${PORTA}"
  exit 0
fi

echo ""
echo "ℹ️ Para abrir seu painel pelo celular fora de casa com HTTPS grátis em 1 comando:"
echo "   1. Instale o Cloudflare Tunnel no Mac:  brew install cloudflared"
echo "   2. Depois rode novamente:              ./scripts/acesso-remoto.sh"
echo ""
