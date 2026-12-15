# Arquitetura do Projeto — AtendeAI

Visão objetiva da organização de diretórios, fluxos de dados, isolamento de runtime e boas práticas do **AtendeAI**.

## Mapa de Diretórios

| Pasta / Arquivo | Responsabilidade |
| --- | --- |
| `app/` | Páginas Next.js 16 (App Router) e endpoints HTTP (`/api/*`). |
| `app/api/webhooks/whatsapp/route.ts` | Porta de entrada HTTP (HMAC + validação + anti-loop + debounce) para eventos do WhatsApp. |
| `lib/whatsapp/webhook/` | Camada modular do webhook: tipos, helpers de telefone/pausa, handler de grupos `MAC-OPS` e pipeline debounced de resposta. |
| `lib/whatsapp/` | Roteamento multi-agente (`routing.ts`), ações da UI, geração de QR, envio via gateway/Meta e formatação. |
| `lib/agents/` | Motor de execução com AI SDK (`engine.ts`), catálogo de ferramentas (`tools/`), schemas e CRUD (`crud-schema.ts`). |
| `lib/ai/` | Resolvedor de provedores (Gemini/OpenAI/Anthropic), fallback de cota e embeddings locais em `~/.cache/atendeai/hf-models`. |
| `lib/knowledge/` | Extração de PDF/DOCX/TXT/MD, chunking, geração de embeddings e busca híbrida (`pgvector` + FTS). |
| `lib/computer/` | Automações locais em sandbox (`~/AtendeAI-Workspace`), comandos com 2FA e atalhos para grupos. |
| `lib/personal/` | Isolamento de contatos pessoais (família/amigos/colegas) e calendário `.ics`. |
| `lib/automation/` | Pool Postgres (`pg.ts`), bridge PostgREST (`postgrest-bridge.ts`) e fila de jobs do worker. |
| `whatsapp-gateway/` | Serviço Express + Baileys v7 na porta `5006` com módulos separados em `whatsapp-gateway/lib/`. |
| `scripts/` | Worker em segundo plano (`worker.mjs`), migrations, seed, backup e CLI de licença Ed25519. |
| `tests/` | Suíte automatizada Vitest executável via `npx vitest run --maxWorkers=2`. |

## Fluxo WhatsApp → Multi-Agente → Resposta

```mermaid
flowchart LR
  Cell["WhatsApp"] --> GW["whatsapp-gateway/gateway.js (:5006)"]
  GW -->|"HMAC POST"| Route["app/api/webhooks/whatsapp/route.ts"]
  Route -->|"Grupos MAC-OPS"| Group["lib/whatsapp/webhook/group-handler.ts"]
  Route -->|"Conversa 1:1 (debounce)"| Pipe["lib/whatsapp/webhook/reply-pipeline.ts"]
  Pipe --> RouteMod["lib/whatsapp/routing.ts"]
  Pipe --> Eng["lib/agents/engine.ts"]
  Eng --> Tools["lib/agents/tools/*"]
  Tools --> RAG["lib/knowledge/search.ts + local-embeddings.ts"]
```

## Build `.next/standalone` Enxuto & Cache Persistente

- `next.config.ts` configura `output: "standalone"` com `outputFileTracingExcludes` explícito para impedir que `whatsapp-gateway/**`, `auth_session/`, `backups/`, `logs/`, `docs/` e `tests/` sejam copiados para dentro de `.next/standalone`.
- O modelo local `Xenova/multilingual-e5-small` fica em `~/.cache/atendeai/hf-models` (ou `ATENDEAI_HF_CACHE_DIR`), fora de `.next/`, evitando re-downloads após recompilações.

## Scripts Operacionais e Privacidade

- **Subir tudo (Web + Gateway + Worker):** `./iniciar.sh` (ou `./iniciar.sh --headless`).
- **Parar serviços:** `./parar.sh`.
- **Licenças (admin):** `./gerar-senha.sh` (chave privada em `~/.atendeai-vendor`, nunca no repositório).
- **Regra de privacidade:** nenhum nome pessoal, telefone real, JID, chave `.env` ou UUID de workspace de produção deve ser versionado no Git.
