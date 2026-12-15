# AtendeAI — RAG Pipeline Local, WhatsApp Multi-Agente e Controle do Mac

Plataforma completa e auto-hospedável em **Next.js 16 + PostgreSQL (`pgvector`) + Gateway WhatsApp (Baileys v7) + Embeddings Locais**, pronta para empresas, profissionais autônomos e laboratórios de IA.

> Tudo roda na sua própria infraestrutura (Mac, Linux ou VPS), com **RAG Pipeline 100% local sem custo por embedding**, multi-agentes no WhatsApp, agenda pessoal separada do comercial, execução segura de tarefas locais em sandbox e proteção por **chave de ativação criptográfica (Ed25519)**.

---

## Arquitetura Geral

```mermaid
flowchart LR
  Phone["WhatsApp (Celular / Grupos)"] --> GW["Gateway Baileys (:5006) + Auth x-gateway-secret"]
  GW -->|"Webhook HMAC-SHA256"| Web["Painel & API Next.js 16 (:3000)"]
  Web -->|"Gate de Licença Ed25519"| Lic["/ativar (.atendeai-license.json)"]
  Web --> RAG["RAG Pipeline Local (PDF/DOCX/TXT/MD -> 384d pgvector)"]
  Web --> DB["PostgreSQL + Supabase (RLS Multi-Tenant)"]
  Web --> LLM["Gemini / OpenAI / Anthropic (Chaves AES-256-GCM)"]
  Web -->|"Níveis 1/2/3 + 2FA"| Sandbox["Sandbox Mac (~/AtendeAI-Workspace)"]
  Worker["Worker em Segundo Plano"] -->|"Resumos 19h / Lembretes / Indexação"| DB
```

---

## Como Cada Módulo Funciona

### 1. RAG Pipeline Completo 100% Local
- **Ingestão de documentos** ([`lib/knowledge/`](./lib/knowledge/)): faça upload de PDFs, Word (`.docx`), TXT ou Markdown pela tela **Conhecimento**, ou jogue arquivos na pasta `~/AtendeAI-Workspace/inbox-docs/` e rode a receita `sync-inbox-pdfs`.
- **Embeddings locais sem custo de API** ([`lib/ai/local-embeddings.ts`](./lib/ai/local-embeddings.ts)): utiliza `@huggingface/transformers` com o modelo multilíngue `Xenova/multilingual-e5-small` (vetores normalizados preenchidos para 1536 dimensões em `~/.cache/atendeai/hf-models`), garantindo privacidade total e custo zero na indexação/consulta.
- **Arquitetura detalhada**: veja o mapa completo de módulos em [`docs/ARQUITETURA.md`](./docs/ARQUITETURA.md).
- **Busca vetorial no PostgreSQL**: os trechos (`chunks`) ficam armazenados com índice vetorial `pgvector`, permitindo aos agentes responder com base nos seus manuais, catálogos e documentos técnicos via chat (`/api/chat`) ou WhatsApp.

### 2. WhatsApp Multi-Agente & Caixa de Entrada
- **Gateway Baileys v7** ([`whatsapp-gateway/gateway.js`](./whatsapp-gateway/gateway.js)): mantém conexões via QR Code, traduz automaticamente LIDs para telefones reais, preserva o cache de nomes de contatos (`contacts-cache.json`), recupera sessões Signal E2E com erro (`Bad MAC` / `No session record`) e detecta travamentos de fila offline em tempo real.
- **Equipe de Agentes por Número** ([`lib/whatsapp/routing.ts`](./lib/whatsapp/routing.ts)): configure um agente de **Recepção** e múltiplos **Especialistas** com transferência instantânea na mesma resposta, debounce configurável e suporte a **áudio** (transcrição) e **imagem** (visão).
- **Painel de Diagnóstico (`/whatsapp`) e Conversas (`/conversas`)**:
  - Exibe selo ao vivo (**Sincronizado em tempo real** vs alerta de fila offline travada) e botões **Reconectar** e **Renovar QR Code**.
  - Carrega as 500 mensagens mais recentes em tempo real e permite assumir manualmente o atendimento ou executar comandos slash direto pela tela web.

### 3. Contatos Pessoais, Agenda `.ics` & Rotinas Automáticas
- **Separação Comercial vs Pessoal** ([`lib/personal/personal-context.ts`](./lib/personal/personal-context.ts)): contatos marcados como **Familiar**, **Amigo** ou **Colega** recebem tratamento humano com bloqueio estrito de oferta comercial e regras de privacidade (nunca vaza nome/telefone de clientes ou compromissos privados).
- **Agenda `.ics` & Clima**: integra link secreto iCal protegido contra SSRF e previsão do tempo gratuita.
- **Rotinas em segundo plano** ([`scripts/worker.mjs`](./scripts/worker.mjs)): envia **Resumo Executivo Diário às 19h** para o WhatsApp do responsável, lembretes 24h/2h antes dos agendamentos e follow-ups configuráveis.

### 4. Salas de Comando no WhatsApp & Controle do Mac
- **Janelas e Grupos Autorizados** ([`lib/computer/group-commands.ts`](./lib/computer/group-commands.ts)): vincule um grupo do WhatsApp a um agente técnico e defina o nível de permissão:
  - **Nível 1**: receitas prontas (saúde do Mac, Docker, tail de logs, indexação RAG, backup SQL local, Git).
  - **Nível 2**: diagnóstico local e scripts `.py`/`.js`/`.mjs` restritos a `~/AtendeAI-Workspace/scripts/`.
  - **Nível 3**: ações administrativas com **confirmação 2FA** por código de 4 dígitos (`CONFIRMAR 1234`) e **Kill-Switch** (`LOCAL_AGENT_ENABLED=false` ou botão no painel).
- **Atalhos instantâneos** (funcionam no grupo do WhatsApp e no **Painel Web → Conversas**):
  `/ajuda` · `/status` · `/receitas` · `/rodar <slug>` · `CONFIRMAR <4 dígitos>` · `/cancelar`

### 5. Segurança & Cibersegurança
- **Licença Criptográfica Offline (Ed25519)**: bloqueia painel, chat/RAG (`/api/chat`), inbox (`/api/whatsapp/inbox`), webhook WhatsApp e QR Code do Gateway enquanto não houver chave `ATD1...` assinada e válida para o computador.
- **Autenticação Interna no Gateway**: rotas de controle/envio da porta `5006` exigem cabeçalho `x-gateway-secret` validado em tempo constante (`crypto.timingSafeEqual`) e bloqueiam path traversal no `sessionId`.
- **Webhooks Assinados + Hardening**: assinatura HMAC-SHA256 (`X-Hub-Signature-256`), comparação em tempo constante do `hub.verify_token`, limite de payload (`5 MB`) e headers CSP / HSTS / `X-Frame-Options: DENY`.
- **Proteção SSRF e Sandbox**: bloqueio de IPs privados/loopback/CGNAT em IPv4 e IPv6 (incluindo mapeamento `::ffff:`), validação DNS anti-rebinding e redirecionamentos manuais no parser `.ics`; ambiente higienizado (`buildSanitizedEnv`) sem vazar chaves para scripts filhos e bloqueio de leitura de `.env`, `creds.json` e chaves privadas.
- **Cofre de API Keys**: credenciais de IA e SMTP criptografadas em repouso com AES-256-GCM (`ENCRYPTION_KEY`).

---

## Como Instalar e Usar (Para Quem Baixar do GitHub)

### Pré-requisitos
- **Node.js 22+** e **npm 10+**
- **Git**
- **Docker Desktop** (para subir o Supabase/PostgreSQL local com `pgvector`) **ou** projeto externo no Supabase

### Passo 1 — Clonar e instalar dependências

```bash
git clone https://github.com/AdrianoDBA/whatsapp-studio-bot.git
cd whatsapp-studio-bot
npm install
npm --prefix whatsapp-gateway install
```

### Passo 2 — Configurar banco e variáveis de ambiente

Opção assistida (recomendada):

```bash
npm run configurar
```

Ou configuração manual rápida:

```bash
cp .env.example .env.local
npm run gerar-chave
```

Preencha `SUPABASE_URL`, `SUPABASE_ANON_KEY`, `DATABASE_URL` e a `ENCRYPTION_KEY` gerada no `.env.local`, e crie as tabelas do banco:

```bash
npm run migrate
```

### Passo 3 — Iniciar todo o sistema

```bash
./iniciar.sh
```

Esse comando sobe e supervisiona automaticamente:
- **Site & API Next.js**: `http://localhost:3000`
- **Gateway WhatsApp**: `http://127.0.0.1:5006`
- **Worker de Automações & RAG**: processo em segundo plano

Para desligar tudo com segurança a qualquer momento:

```bash
./parar.sh
```

### Passo 4 — Ativar a Chave de Uso (Senha de Desbloqueio)

Na primeira execução, o sistema redireciona para `http://localhost:3000/ativar` (ou você pode consultar direto no terminal):

1. Descubra o código do seu computador:
   ```bash
   npm run codigo-maquina
   ```
   *(Saída exemplo: `ATD-XXXX-XXXX-XXXX`)*
2. Solicite a chave de ativação (`ATD1....`) ao administrador informando esse código.
3. Ative de uma das duas formas:
   - **Pelo navegador**: abra `http://localhost:3000/ativar`, cole a chave `ATD1....` e clique em **Desbloquear Sistema neste Computador**.
   - **Pelo terminal**:
     ```bash
     npm run ativar-licenca -- "ATD1.SUA_CHAVE_AQUI"
     ```
   A licença fica salva localmente em `.atendeai-license.json` (com permissão `600`, ignorado pelo `.gitignore`).

### Passo 5 — Usar o RAG Pipeline e o WhatsApp

1. Acesse `http://localhost:3000`, crie sua conta e seu workspace.
2. Em **Configurações → Integrações**, cadastre sua chave de IA (Google Gemini possui camada gratuita, ou use OpenAI/Anthropic).
3. Em **Conhecimento**, crie uma base e envie seus PDFs/DOCXs/TXTs — o motor gera os embeddings locais e indexa no `pgvector`.
4. Em **WhatsApp**, clique em **Gerar QR Code** e escaneie com seu celular até aparecer o selo verde **Sincronizado em tempo real**.
5. Converse com seus agentes pelo painel **Agentes → Conversar** (RAG Chat) ou diretamente pelo **WhatsApp**.

---

## Guia do Administrador — Gerar Senhas de Uso pelo Terminal

> **Segurança:** a chave privada mestre que assina as licenças fica **fora do repositório** em `~/.atendeai-vendor/license-private.pem` (com permissão `600`) e **nunca vai para o GitHub**. Apenas o administrador que possui esse arquivo consegue emitir novas senhas válidas.

Se for sua primeira vez em uma máquina nova de administrador, gere o par de chaves vendor com `openssl` ou Node `crypto.generateKeyPairSync("ed25519")` e atualize `lib/license/public-key.ts` antes de distribuir. Na sua máquina principal já configurada:

### Modo Interativo (Menu no Terminal)

```bash
./gerar-senha.sh
# ou:
npm run gerar-senha
```

O menu oferece 4 opções em português:
1. **Gerar nova chave para cliente** — peça ao usuário o código `ATD-XXXX-XXXX-XXXX` (ou use `*` para chave universal), informe o nome e a validade em dias (ex.: `30`, `90`, `365` ou vazio para **Vitalícia**).
2. **Gerar chave de teste rápida** — cria uma senha de **7 dias** válida em qualquer computador (`*`).
3. **Listar chaves já emitidas** — consulta o histórico local em `~/.atendeai-vendor/issued-licenses.json`.
4. **Verificar / inspecionar uma chave (`ATD1...`)** — valida assinatura Ed25519 e data de expiração.

No macOS, a chave gerada é copiada automaticamente para o clipboard (`Cmd + V`) junto com uma mensagem pronta para colar no WhatsApp do cliente.

### Modo Direto (Linha de Comando)

```bash
# Licença vitalícia vinculada ao computador do usuário:
npm run gerar-licenca -- --maquina ATD-XXXX-XXXX-XXXX --cliente "Nome do Cliente"

# Licença por 30 dias para um computador específico:
npm run gerar-licenca -- --maquina ATD-XXXX-XXXX-XXXX --cliente "Nome do Cliente" --dias 30

# Licença de avaliação universal (7 dias em qualquer máquina):
npm run gerar-licenca -- --maquina "*" --cliente "Avaliação" --dias 7

# Listar histórico de chaves emitidas:
npm run gerar-licenca -- --listar

# Inspecionar uma chave recebida:
npm run gerar-licenca -- --inspecionar "ATD1...."
```

---

## Scripts Disponíveis

| Comando | Descrição |
| --- | --- |
| `./iniciar.sh` | Sobe Web (`:3000`), Gateway (`:5006`) e Worker supervisionados |
| `./parar.sh` | Encerra todos os serviços com segurança |
| `./gerar-senha.sh` / `npm run gerar-senha` | Abre o gerenciador interativo de senhas de uso (admin) |
| `npm run ativar-licenca -- "<ATD1...>"` | Ativa a licença pelo terminal no computador do usuário |
| `npm run codigo-maquina` | Mostra o código da máquina (`ATD-...`) e o status da licença |
| `npm run configurar` | Assistente de configuração do `.env.local` e banco |
| `npm run migrate` | Aplica as migrations do Supabase/PostgreSQL (`pgvector`) |
| `npm run dev` | Sobe apenas o servidor Next.js em modo desenvolvimento |
| `npm run build` | Compila a versão de produção |
| `npm run typecheck` | Verifica tipagem TypeScript |
| `npm run lint` | Roda análise estática Biome |
| `npm run test` | Executa toda a suíte de testes Vitest |

---

## Solução de Problemas Comuns

| Sintoma | Solução |
| --- | --- |
| Sistema redireciona para `/ativar` ou retorna `403` no chat/inbox | Ative uma chave `ATD1...` em `/ativar` ou rode `npm run ativar-licenca -- "<CHAVE>"` |
| WhatsApp conectado mas sem resposta no celular | Abra `/whatsapp`; se aparecer alerta de fila offline travada, clique em **Renovar QR Code** |
| Porta `5006` aberta no navegador mostra página de status | Normal — o painel principal fica em `http://localhost:3000` (há um botão direto na página) |
| Erro de chave de IA / cota no chat | Cadastre ou troque a chave em **Configurações → Integrações** |
