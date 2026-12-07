"use client";

import {
  ActivityIcon,
  AlertTriangleIcon,
  BotIcon,
  CheckCircle2Icon,
  CpuIcon,
  DatabaseIcon,
  FlaskConicalIcon,
  FolderCheckIcon,
  FolderOpenIcon,
  HardDriveIcon,
  PencilIcon,
  PlayIcon,
  PlusIcon,
  RadioIcon,
  RefreshCwIcon,
  ShieldAlertIcon,
  ShieldCheckIcon,
  SparklesIcon,
  TerminalIcon,
  Trash2Icon,
} from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import {
  alternarKillSwitchWhatsAppAction,
  alternarReceitaAction,
  criarAgenteComputadorRapidoAction,
  executarReceitaPainelAction,
  instalarReceitasRecomendadasAction,
  prepararPastaSandboxAction,
  removerReceitaAction,
  resolverAprovacaoPainelAction,
  salvarReceitaComputadorAction,
} from "@/lib/computer/actions";
import type { RecipeCategory, RiskLevel } from "@/lib/computer/builtins";
import type {
  ExecuteLocalRecipeOutcome,
  LocalTaskRecipe,
  LocalTaskRun,
  LocalTaskRunner,
} from "@/lib/computer/executor";
import type { CommandLevel, LocalCommandApprovalRow } from "@/lib/computer/mac-commands";

type ScriptEntry = {
  filename: string;
  runner: "python_script" | "node_script";
  sizeBytes: number;
};

type ExistingAgentSummary = {
  id: string;
  name: string;
  slug: string;
  presetId: string;
};

type CommandChannelSummary = {
  code: string;
  name: string;
  commandLevel: CommandLevel;
  requireSoloGroup: boolean;
  defaultAgentName: string | null;
};

type Props = {
  orgSlug: string;
  workspaceRoot: string;
  killSwitchActive: boolean;
  initialRemoteWhatsappEnabled: boolean;
  canExecuteReal: boolean;
  initialRecipes: LocalTaskRecipe[];
  initialRuns: LocalTaskRun[];
  initialScripts: ScriptEntry[];
  initialApprovals: LocalCommandApprovalRow[];
  channels: Array<{ code: string; name: string }>;
  commandChannels: CommandChannelSummary[];
  existingAgents: ExistingAgentSummary[];
};

const CATEGORY_META: Record<
  RecipeCategory,
  { label: string; badgeClass: string; icon: typeof TerminalIcon }
> = {
  sysops: {
    label: "Sistema & Docker",
    badgeClass: "border-sky-500/30 bg-sky-500/10 text-sky-600 dark:text-sky-400",
    icon: ActivityIcon,
  },
  data_engineering: {
    label: "Engenharia de Dados",
    badgeClass: "border-emerald-500/30 bg-emerald-500/10 text-emerald-600 dark:text-emerald-400",
    icon: DatabaseIcon,
  },
  ai_ml_rag: {
    label: "IA, ML & RAG",
    badgeClass: "border-purple-500/30 bg-purple-500/10 text-purple-600 dark:text-purple-400",
    icon: SparklesIcon,
  },
  mechatronics_iot: {
    label: "Mecatrônica & IoT",
    badgeClass: "border-amber-500/30 bg-amber-500/10 text-amber-600 dark:text-amber-400",
    icon: CpuIcon,
  },
  backup_files: {
    label: "Backups & Rotinas",
    badgeClass: "border-slate-500/30 bg-slate-500/10 text-slate-600 dark:text-slate-300",
    icon: HardDriveIcon,
  },
};

const RISK_LABEL: Record<RiskLevel, string> = {
  read_only: "Somente leitura",
  workspace_write: "Escreve na sandbox",
  service_control: "Controle operacional",
};

const BUILTIN_OPTIONS = [
  { id: "mac-health-check", label: "Saúde do Mac & Serviços (:3000 / :5006)" },
  { id: "docker-status", label: "Status dos Containers Docker" },
  { id: "atendeai-logs-tail", label: "Últimos Erros nos Logs do AtendeAI" },
  { id: "sync-inbox-pdfs", label: "Indexar Documentos da Pasta Inbox no RAG" },
  { id: "backup-postgres-local", label: "Backup do Banco PostgreSQL Local" },
  { id: "git-workspace-status", label: "Status Git do Projeto" },
  { id: "iot-local-http-probe", label: "Sondagem HTTP Bancada / IoT (LAN)" },
];

const QUICK_COMPUTER_AGENTS = [
  {
    presetId: "sysops-mac" as const,
    title: "Guardião do Mac (SysOps)",
    channelCode: "MAC-OPS",
    summary:
      "Monitora CPU, RAM, disco, Docker e logs de erro do AtendeAI. Envia alertas automáticos para a janela MAC-OPS.",
  },
  {
    presetId: "engenharia-dados" as const,
    title: "Engenheiro de Dados (ETL)",
    channelCode: "DADOS-ETL",
    summary:
      "Executa seus scripts Python de ETL/dados na pasta sandbox e envia métricas processadas na janela DADOS-ETL.",
  },
  {
    presetId: "lab-ia-rag" as const,
    title: "Cientista de IA, ML & RAG",
    channelCode: "IA-LAB",
    summary:
      "Indexa PDFs colocados em inbox-docs/ direto para o RAG e roda experimentos Python reportando em IA-LAB.",
  },
  {
    presetId: "mecatronica-iot" as const,
    title: "Monitor Mecatrônica & IoT",
    channelCode: "IOT-LAB",
    summary:
      "Lê telemetria local de ESP32, sensores ou ponte MQTT na rede LAN e dispara alertas críticos em IOT-LAB.",
  },
  {
    presetId: "rotinas-backup" as const,
    title: "Assistente de Backups & Rotinas",
    channelCode: "ROTINAS",
    summary:
      "Executa backups do Postgres local com retenção automática e envia confirmação na janela ROTINAS.",
  },
];

export function ComputadorClient({
  orgSlug,
  workspaceRoot,
  killSwitchActive,
  initialRemoteWhatsappEnabled,
  canExecuteReal,
  initialRecipes,
  initialRuns,
  initialScripts,
  initialApprovals,
  channels,
  commandChannels,
  existingAgents,
}: Props) {
  const router = useRouter();
  const [recipes, setRecipes] = useState<LocalTaskRecipe[]>(initialRecipes);
  const [runs, setRuns] = useState<LocalTaskRun[]>(initialRuns);
  const [scripts, setScripts] = useState<ScriptEntry[]>(initialScripts);
  const [approvals, setApprovals] = useState<LocalCommandApprovalRow[]>(initialApprovals);
  const [remoteWhatsappEnabled, setRemoteWhatsappEnabled] = useState(initialRemoteWhatsappEnabled);
  const [togglingKillSwitch, setTogglingKillSwitch] = useState(false);
  const [resolvingApprovalId, setResolvingApprovalId] = useState<string | null>(null);
  const [rootPath, setRootPath] = useState(workspaceRoot);
  const [categoryFilter, setCategoryFilter] = useState<RecipeCategory | "all">("all");
  const [lastOutcome, setLastOutcome] = useState<ExecuteLocalRecipeOutcome | null>(null);
  const [runningSlug, setRunningSlug] = useState<string | null>(null);
  const [creatingPreset, setCreatingPreset] = useState<string | null>(null);
  const [isPending, startTransition] = useTransition();

  // Create / Edit recipe modal
  const [modalOpen, setModalOpen] = useState(false);
  const [editingId, setEditingId] = useState<string | undefined>(undefined);
  const [slug, setSlug] = useState("");
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [category, setCategory] = useState<RecipeCategory>("data_engineering");
  const [riskLevel, setRiskLevel] = useState<RiskLevel>("workspace_write");
  const [runner, setRunner] = useState<LocalTaskRunner>("python_script");
  const [builtinId, setBuiltinId] = useState("mac-health-check");
  const [scriptPath, setScriptPath] = useState(
    initialScripts[0]?.filename ?? "exemplo_diagnostico.py",
  );
  const [iotProbeUrl, setIotProbeUrl] = useState("http://127.0.0.1:5006/status");
  const [timeoutSeconds, setTimeoutSeconds] = useState("30");
  const [defaultChannelCode, setDefaultChannelCode] = useState(channels[0]?.code ?? "");
  const [allowOwnerWhatsapp, setAllowOwnerWhatsapp] = useState(true);
  const [isActive, setIsActive] = useState(true);

  const visibleRecipes =
    categoryFilter === "all" ? recipes : recipes.filter((r) => r.category === categoryFilter);

  function openNewModal(customRunner: LocalTaskRunner = "python_script") {
    setEditingId(undefined);
    setSlug("");
    setName("");
    setDescription("");
    setCategory(customRunner === "builtin" ? "sysops" : "data_engineering");
    setRiskLevel(customRunner === "builtin" ? "read_only" : "workspace_write");
    setRunner(customRunner);
    setBuiltinId("mac-health-check");
    setScriptPath(scripts[0]?.filename ?? "exemplo_diagnostico.py");
    setIotProbeUrl("http://127.0.0.1:5006/status");
    setTimeoutSeconds("30");
    setDefaultChannelCode(channels[0]?.code ?? "");
    setAllowOwnerWhatsapp(true);
    setIsActive(true);
    setModalOpen(true);
  }

  function openEditModal(r: LocalTaskRecipe) {
    setEditingId(r.id);
    setSlug(r.slug);
    setName(r.name);
    setDescription(r.description);
    setCategory(r.category);
    setRiskLevel(r.risk_level);
    setRunner(r.runner);
    setBuiltinId(String(r.command_spec?.builtinId ?? r.slug));
    setScriptPath(String(r.command_spec?.scriptPath ?? ""));
    setIotProbeUrl(String(r.command_spec?.url ?? "http://127.0.0.1:5006/status"));
    setTimeoutSeconds(String(Math.round((r.timeout_ms || 30_000) / 1000)));
    setDefaultChannelCode(r.default_channel_code ?? "");
    setAllowOwnerWhatsapp(r.allow_owner_whatsapp);
    setIsActive(r.is_active);
    setModalOpen(true);
  }

  function handlePrepareSandbox() {
    startTransition(async () => {
      const res = await prepararPastaSandboxAction(orgSlug);
      if (!res.ok) {
        toast.error(res.error || "Erro ao preparar pasta no Mac.");
        return;
      }
      if (!res.data) return;
      setRootPath(res.data.rootPath);
      setScripts(res.data.scripts);
      toast.success(
        `Pasta pronta em ${res.data.rootPath}! (${res.data.scripts.length} script(s) encontrado(s))`,
      );
      router.refresh();
    });
  }

  function handleInstallRecommended() {
    startTransition(async () => {
      const res = await instalarReceitasRecomendadasAction(orgSlug);
      if (!res.ok) {
        toast.error(res.error || "Erro ao instalar receitas prontas.");
        return;
      }
      if (!res.data) return;
      setRecipes(res.data.recipes);
      toast.success(`${res.data.installedCount} receitas operacionais instaladas com sucesso!`);
      router.refresh();
    });
  }

  function handleSaveRecipe(e: React.FormEvent) {
    e.preventDefault();
    startTransition(async () => {
      const res = await salvarReceitaComputadorAction({
        orgSlug,
        recipeId: editingId,
        slug,
        name,
        description,
        category,
        riskLevel,
        runner,
        builtinId,
        scriptPath,
        iotProbeUrl,
        timeoutSeconds: Number(timeoutSeconds) || 30,
        defaultChannelCode: defaultChannelCode || null,
        allowOwnerWhatsapp,
        isActive,
      });
      if (!res.ok) {
        toast.error(res.error || "Não foi possível salvar a receita.");
        return;
      }
      if (!res.data) return;
      const saved = res.data.recipe;
      setRecipes((prev) => {
        const filtered = prev.filter((item) => item.id !== saved.id);
        return [saved, ...filtered];
      });
      setModalOpen(false);
      toast.success(`Receita "${saved.name}" salva na allowlist!`);
      router.refresh();
    });
  }

  async function handleRunRecipe(recipe: LocalTaskRecipe, mode: "ensaio" | "real") {
    setRunningSlug(recipe.slug);
    try {
      const res = await executarReceitaPainelAction({
        orgSlug,
        recipeSlug: recipe.slug,
        mode,
      });
      if (!res.ok) {
        toast.error(res.error || "Erro ao executar receita.");
        return;
      }
      if (!res.data) return;
      setLastOutcome(res.data.outcome);
      setRuns(res.data.recentRuns);
      if (res.data.outcome.ok) {
        if (res.data.outcome.simulated) {
          toast.info(`Ensaio concluído para "${recipe.name}" (nenhum comando real rodou).`);
        } else if (res.data.outcome.notifyError) {
          toast.warning(
            `Receita "${recipe.name}" concluída no Mac, mas não enviou no WhatsApp: ${res.data.outcome.notifyError}`,
          );
        } else {
          toast.success(
            `Receita "${recipe.name}" concluída!` +
              (res.data.outcome.notifiedChannel
                ? ` Enviada na janela ${res.data.outcome.notifiedChannel}.`
                : ""),
          );
        }
      } else {
        toast.error(res.data.outcome.error);
      }
    } finally {
      setRunningSlug(null);
    }
  }

  function handleToggleActive(r: LocalTaskRecipe) {
    startTransition(async () => {
      const res = await alternarReceitaAction({
        orgSlug,
        recipeId: r.id,
        isActive: !r.is_active,
      });
      if (!res.ok) {
        toast.error(res.error || "Erro ao alterar status.");
        return;
      }
      setRecipes((prev) =>
        prev.map((item) => (item.id === r.id ? { ...item, is_active: !r.is_active } : item)),
      );
    });
  }

  function handleDeleteRecipe(r: LocalTaskRecipe) {
    if (!confirm(`Remover a receita "${r.name}" (${r.slug})?`)) return;
    startTransition(async () => {
      const res = await removerReceitaAction({ orgSlug, recipeId: r.id });
      if (!res.ok) {
        toast.error(res.error || "Erro ao remover receita.");
        return;
      }
      setRecipes((prev) => prev.filter((item) => item.id !== r.id));
      toast.success("Receita removida.");
      router.refresh();
    });
  }

  async function handleQuickCreateAgent(
    presetId:
      | "sysops-mac"
      | "engenharia-dados"
      | "lab-ia-rag"
      | "mecatronica-iot"
      | "rotinas-backup",
  ) {
    setCreatingPreset(presetId);
    try {
      const res = await criarAgenteComputadorRapidoAction({ orgSlug, presetId });
      if (!res.ok) {
        toast.error(res.error || "Não foi possível criar o agente.");
        return;
      }
      if (!res.data) return;
      toast.success(`Agente "${res.data.name}" criado e pronto para atuar no Mac!`);
      router.refresh();
    } finally {
      setCreatingPreset(null);
    }
  }

  async function handleToggleRemoteKillSwitch() {
    setTogglingKillSwitch(true);
    try {
      const next = !remoteWhatsappEnabled;
      const res = await alternarKillSwitchWhatsAppAction({ orgSlug, enabled: next });
      if (!res.ok) {
        toast.error(res.error || "Erro ao alterar trava do WhatsApp.");
        return;
      }
      setRemoteWhatsappEnabled(next);
      toast.success(
        next
          ? "Comandos remotos no Mac via WhatsApp ATIVADOS."
          : "Comandos remotos no Mac via WhatsApp PAUSADOS (Kill-Switch ativo).",
      );
      router.refresh();
    } finally {
      setTogglingKillSwitch(false);
    }
  }

  async function handleResolveApproval(approvalId: string, decision: "approve" | "reject") {
    setResolvingApprovalId(approvalId);
    try {
      const res = await resolverAprovacaoPainelAction({ orgSlug, approvalId, decision });
      if (!res.ok || !res.data) {
        toast.error((!res.ok ? res.error : undefined) || "Erro ao processar aprovação.");
        return;
      }
      setApprovals(res.data.approvals);
      toast.success(res.data.message);
      router.refresh();
    } finally {
      setResolvingApprovalId(null);
    }
  }

  const pendingApprovals = approvals.filter((a) => a.status === "pending");

  return (
    <div className="space-y-6">
      {/* Status Banner + 1-Click Setup */}
      <Card className="border-primary/30 bg-primary/5">
        <CardHeader className="pb-3">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="space-y-1">
              <div className="flex flex-wrap items-center gap-2">
                <CardTitle className="flex items-center gap-2 text-base">
                  <TerminalIcon className="h-4 w-4 text-primary" />
                  Central de Segurança e Automação Local (Mac)
                </CardTitle>
                {killSwitchActive ? (
                  <Badge variant="destructive" className="text-[11px] gap-1">
                    <ShieldAlertIcon className="h-3 w-3" />
                    Pausado por .env (LOCAL_AGENT_ENABLED=false)
                  </Badge>
                ) : (
                  <Badge
                    variant="outline"
                    className="border-emerald-500/30 bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 text-[11px] gap-1"
                  >
                    <ShieldCheckIcon className="h-3 w-3" />
                    Ativo com Allowlist
                  </Badge>
                )}
              </div>
              <CardDescription className="text-xs">
                Pasta isolada para scripts e arquivos:{" "}
                <span className="font-mono text-foreground">{rootPath}</span>
              </CardDescription>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {canExecuteReal && (
                <Button
                  type="button"
                  size="sm"
                  variant={remoteWhatsappEnabled ? "outline" : "destructive"}
                  onClick={handleToggleRemoteKillSwitch}
                  disabled={togglingKillSwitch}
                  className="gap-1.5 text-xs"
                >
                  {remoteWhatsappEnabled ? (
                    <>
                      <ShieldCheckIcon className="h-3.5 w-3.5 text-emerald-500" />
                      Comandos WhatsApp: ATIVO
                    </>
                  ) : (
                    <>
                      <ShieldAlertIcon className="h-3.5 w-3.5" />
                      Comandos WhatsApp: PAUSADO
                    </>
                  )}
                </Button>
              )}
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={handlePrepareSandbox}
                disabled={isPending}
                className="gap-1.5 text-xs"
              >
                <FolderCheckIcon className="h-3.5 w-3.5" />
                Preparar pasta de scripts
              </Button>
              <Button
                type="button"
                size="sm"
                onClick={handleInstallRecommended}
                disabled={isPending}
                className="gap-1.5 text-xs"
              >
                <SparklesIcon className="h-3.5 w-3.5" />
                Instalar 10 receitas prontas
              </Button>
            </div>
          </div>
        </CardHeader>

        <CardContent>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3 text-xs">
            <div className="rounded-md border border-border/60 bg-background/70 p-3">
              <p className="font-medium text-foreground">1. Somente dono executa</p>
              <p className="mt-1 text-muted-foreground">
                Clientes externos ou contatos no WhatsApp <strong>nunca</strong> conseguem rodar
                tarefas no seu Mac.
              </p>
            </div>
            <div className="rounded-md border border-border/60 bg-background/70 p-3">
              <p className="font-medium text-foreground">2. Seus scripts Python/Node</p>
              <p className="mt-1 text-muted-foreground">
                Salve arquivos <span className="font-mono">.py</span> ou{" "}
                <span className="font-mono">.mjs</span> em{" "}
                <span className="font-mono">scripts/</span> ({scripts.length} detectado(s) agora).
              </p>
            </div>
            <div className="rounded-md border border-border/60 bg-background/70 p-3">
              <p className="font-medium text-foreground">3. Saída direto no WhatsApp</p>
              <p className="mt-1 text-muted-foreground">
                Vincule cada receita a uma janela (ex.: <span className="font-mono">MAC-OPS</span>{" "}
                ou <span className="font-mono">DADOS-ETL</span>).
              </p>
            </div>
          </div>

          {!canExecuteReal && (
            <div className="mt-3 flex items-center gap-2 rounded-md border border-amber-500/30 bg-amber-500/10 p-2.5 text-xs text-amber-700 dark:text-amber-300">
              <AlertTriangleIcon className="h-4 w-4 shrink-0" />
              <span>
                Sua conta atual é <strong>admin</strong>: apenas o proprietário (
                <strong>owner</strong>) pode executar tarefas reais no Mac. Você ainda pode testar
                no modo <strong>Ensaio</strong>.
              </span>
            </div>
          )}
        </CardContent>
      </Card>

      {/* Output live box quando usuário acabou de rodar algo */}
      {lastOutcome && (
        <Card className="border-border bg-muted/20">
          <CardHeader className="pb-2 flex flex-row items-center justify-between gap-2">
            <CardTitle className="text-sm flex items-center gap-2">
              <TerminalIcon className="h-4 w-4" />
              Última Saída no Painel
            </CardTitle>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              onClick={() => setLastOutcome(null)}
              className="h-7 text-xs"
            >
              Fechar
            </Button>
          </CardHeader>
          <CardContent className="space-y-3">
            {lastOutcome.ok && !lastOutcome.simulated && lastOutcome.notifyError && (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-amber-500/30 bg-amber-500/10 p-2.5 text-xs text-amber-700 dark:text-amber-300">
                <div className="flex items-center gap-2">
                  <AlertTriangleIcon className="h-4 w-4 shrink-0" />
                  <span>{lastOutcome.notifyError}</span>
                </div>
                <Link
                  href={`/app/${orgSlug}/whatsapp`}
                  className="font-medium underline underline-offset-2 shrink-0"
                >
                  Vincular janela no WhatsApp →
                </Link>
              </div>
            )}
            <pre className="max-h-72 overflow-auto rounded-md bg-zinc-950 p-3 font-mono text-xs text-zinc-100 whitespace-pre-wrap">
              {lastOutcome.ok
                ? lastOutcome.simulated
                  ? `✋ ENSAIO: ${lastOutcome.summary}`
                  : `${lastOutcome.stdout || "(sem saída)"}${lastOutcome.stderr ? `\n\n[stderr]\n${lastOutcome.stderr}` : ""}`
                : `❌ ERRO: ${lastOutcome.error}`}
            </pre>
          </CardContent>
        </Card>
      )}

      <Tabs defaultValue="receitas" className="space-y-4">
        <TabsList className="grid w-full max-w-3xl grid-cols-2 sm:grid-cols-4">
          <TabsTrigger value="receitas" className="gap-1.5 text-xs">
            <TerminalIcon className="h-3.5 w-3.5" />
            Receitas &amp; Scripts ({recipes.length})
          </TabsTrigger>
          <TabsTrigger value="historico" className="gap-1.5 text-xs">
            <ActivityIcon className="h-3.5 w-3.5" />
            Histórico ({runs.length})
          </TabsTrigger>
          <TabsTrigger value="agentes" className="gap-1.5 text-xs">
            <BotIcon className="h-3.5 w-3.5" />
            Agentes Prontos (5)
          </TabsTrigger>
          <TabsTrigger value="whatsapp" className="gap-1.5 text-xs">
            <RadioIcon className="h-3.5 w-3.5" />
            Aprovações &amp; WhatsApp
            {pendingApprovals.length > 0 && (
              <Badge variant="destructive" className="h-4 px-1.5 text-[10px]">
                {pendingApprovals.length}
              </Badge>
            )}
          </TabsTrigger>
        </TabsList>

        {/* Tab 1: Receitas & Scripts */}
        <TabsContent value="receitas" className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-1.5">
              <Button
                type="button"
                size="sm"
                variant={categoryFilter === "all" ? "default" : "outline"}
                onClick={() => setCategoryFilter("all")}
                className="h-7 text-xs"
              >
                Todas ({recipes.length})
              </Button>
              {(Object.keys(CATEGORY_META) as RecipeCategory[]).map((cat) => (
                <Button
                  key={cat}
                  type="button"
                  size="sm"
                  variant={categoryFilter === cat ? "default" : "outline"}
                  onClick={() => setCategoryFilter(cat)}
                  className="h-7 text-xs"
                >
                  {CATEGORY_META[cat].label}
                </Button>
              ))}
            </div>

            <Button
              type="button"
              size="sm"
              onClick={() => openNewModal("python_script")}
              className="gap-1.5 text-xs"
            >
              <PlusIcon className="h-3.5 w-3.5" />
              Adicionar Script / Receita
            </Button>
          </div>

          {visibleRecipes.length === 0 ? (
            <Card className="border-dashed">
              <CardContent className="py-10 text-center space-y-3">
                <FolderOpenIcon className="h-10 w-10 text-muted-foreground/40 mx-auto" />
                <div className="space-y-1">
                  <p className="text-sm font-medium">Nenhuma receita cadastrada ainda</p>
                  <p className="text-xs text-muted-foreground max-w-md mx-auto">
                    Clique em <strong>&quot;Instalar 7 receitas prontas&quot;</strong> lá em cima
                    para começar com monitoramento do Mac, Docker, logs, RAG, backup e IoT.
                  </p>
                </div>
                <Button
                  type="button"
                  size="sm"
                  onClick={handleInstallRecommended}
                  disabled={isPending}
                  className="gap-1.5"
                >
                  <SparklesIcon className="h-4 w-4" />
                  Instalar 7 Receitas Prontas
                </Button>
              </CardContent>
            </Card>
          ) : (
            <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
              {visibleRecipes.map((r) => {
                const cat = CATEGORY_META[r.category];
                const CatIcon = cat.icon;
                const isRunning = runningSlug === r.slug;

                return (
                  <Card key={r.id} className={!r.is_active ? "opacity-65" : ""}>
                    <CardHeader className="pb-2 flex flex-row items-start justify-between gap-2">
                      <div className="space-y-1 min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                          <Badge
                            variant="outline"
                            className={`text-[10px] gap-1 ${cat.badgeClass}`}
                          >
                            <CatIcon className="h-3 w-3" />
                            {cat.label}
                          </Badge>
                          <Badge variant="secondary" className="font-mono text-[10px]">
                            {r.slug}
                          </Badge>
                        </div>
                        <CardTitle className="text-base">{r.name}</CardTitle>
                        <CardDescription className="text-xs line-clamp-2">
                          {r.description}
                        </CardDescription>
                      </div>
                    </CardHeader>

                    <CardContent className="space-y-3 text-xs">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <Badge variant="outline" className="text-[11px] font-normal">
                          {r.runner === "builtin"
                            ? "Builtin segura"
                            : r.runner === "python_script"
                              ? `Python: ${String(r.command_spec?.scriptPath ?? "")}`
                              : `Node: ${String(r.command_spec?.scriptPath ?? "")}`}
                        </Badge>
                        <Badge variant="secondary" className="text-[11px] font-normal">
                          {RISK_LABEL[r.risk_level]}
                        </Badge>
                        {r.default_channel_code && (
                          <Badge
                            variant="outline"
                            className="text-[11px] gap-1 border-emerald-500/30 text-emerald-600 dark:text-emerald-400"
                          >
                            <RadioIcon className="h-3 w-3" />
                            Janela: {r.default_channel_code}
                          </Badge>
                        )}
                      </div>

                      <div className="flex flex-wrap items-center gap-2 pt-1">
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          disabled={isRunning || !r.is_active}
                          onClick={() => handleRunRecipe(r, "ensaio")}
                          className="gap-1 text-xs"
                        >
                          <FlaskConicalIcon className="h-3.5 w-3.5" />
                          Ensaio
                        </Button>
                        <Button
                          type="button"
                          size="sm"
                          disabled={isRunning || !r.is_active || !canExecuteReal}
                          onClick={() => handleRunRecipe(r, "real")}
                          className="gap-1 text-xs"
                        >
                          <PlayIcon className="h-3.5 w-3.5" />
                          {isRunning ? "Executando..." : "Executar agora"}
                        </Button>
                        <Button
                          type="button"
                          size="sm"
                          variant="ghost"
                          onClick={() => handleToggleActive(r)}
                          className="text-xs"
                        >
                          {r.is_active ? "Pausar" : "Ativar"}
                        </Button>
                        <Button
                          type="button"
                          size="sm"
                          variant="ghost"
                          onClick={() => openEditModal(r)}
                          className="gap-1 text-xs"
                        >
                          <PencilIcon className="h-3.5 w-3.5" />
                          Editar
                        </Button>
                        <Button
                          type="button"
                          size="sm"
                          variant="ghost"
                          onClick={() => handleDeleteRecipe(r)}
                          className="gap-1 text-xs text-destructive hover:text-destructive"
                        >
                          <Trash2Icon className="h-3.5 w-3.5" />
                        </Button>
                      </div>
                    </CardContent>
                  </Card>
                );
              })}
            </div>
          )}
        </TabsContent>

        {/* Tab 2: Histórico & Auditoria */}
        <TabsContent value="historico" className="space-y-3">
          {runs.length === 0 ? (
            <Card className="border-dashed">
              <CardContent className="py-10 text-center text-xs text-muted-foreground">
                Nenhuma tarefa executada no Mac ainda. Clique em <strong>Ensaio</strong> ou{" "}
                <strong>Executar agora</strong> em qualquer receita para ver o rastro aqui.
              </CardContent>
            </Card>
          ) : (
            runs.map((run) => (
              <Card key={run.id}>
                <CardHeader className="pb-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <Badge variant="outline" className="font-mono text-[11px]">
                        {run.recipe_slug}
                      </Badge>
                      <Badge
                        variant={
                          run.status === "succeeded"
                            ? "default"
                            : run.status === "simulated"
                              ? "secondary"
                              : "destructive"
                        }
                        className="text-[11px]"
                      >
                        {run.status === "succeeded"
                          ? "Concluído"
                          : run.status === "simulated"
                            ? "✋ Ensaio"
                            : run.status === "blocked"
                              ? "Bloqueado"
                              : run.status === "timeout"
                                ? "Tempo esgotado"
                                : "Falhou"}
                      </Badge>
                      <span className="text-xs text-muted-foreground">
                        Origem: {run.triggered_by} · {(run.duration_ms / 1000).toFixed(2)}s
                      </span>
                      {run.notified_channel && (
                        <Badge variant="outline" className="text-[10px]">
                          WhatsApp: {run.notified_channel}
                        </Badge>
                      )}
                    </div>
                    <span className="text-[11px] text-muted-foreground">
                      {new Date(run.created_at).toLocaleString("pt-BR")}
                    </span>
                  </div>
                </CardHeader>
                {(run.stdout_excerpt || run.stderr_excerpt) && (
                  <CardContent>
                    <pre className="max-h-48 overflow-auto rounded-md bg-zinc-950 p-2.5 font-mono text-[11px] text-zinc-100 whitespace-pre-wrap">
                      {run.stdout_excerpt || run.stderr_excerpt}
                    </pre>
                  </CardContent>
                )}
              </Card>
            ))
          )}
        </TabsContent>

        {/* Tab 3: Criar Agentes Prontos em 1 clique */}
        <TabsContent value="agentes" className="space-y-4">
          <div className="grid grid-cols-1 gap-4 md:grid-cols-2 lg:grid-cols-3">
            {QUICK_COMPUTER_AGENTS.map((card) => {
              const existing = existingAgents.find((a) => a.presetId === card.presetId);
              return (
                <Card key={card.presetId} className="flex flex-col justify-between">
                  <CardHeader className="pb-2">
                    <div className="flex items-center justify-between gap-2">
                      <Badge variant="secondary" className="font-mono text-[10px]">
                        Janela: {card.channelCode}
                      </Badge>
                      {existing && (
                        <Badge
                          variant="outline"
                          className="border-emerald-500/30 bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 text-[10px] gap-1"
                        >
                          <CheckCircle2Icon className="h-3 w-3" />
                          Criado
                        </Badge>
                      )}
                    </div>
                    <CardTitle className="text-base mt-1">{card.title}</CardTitle>
                    <CardDescription className="text-xs">{card.summary}</CardDescription>
                  </CardHeader>
                  <CardContent>
                    {existing ? (
                      <Link href={`/app/${orgSlug}/agentes/${existing.id}`}>
                        <Button variant="outline" size="sm" className="w-full text-xs">
                          Abrir {existing.name}
                        </Button>
                      </Link>
                    ) : (
                      <Button
                        type="button"
                        size="sm"
                        className="w-full gap-1.5 text-xs"
                        disabled={creatingPreset === card.presetId}
                        onClick={() => handleQuickCreateAgent(card.presetId)}
                      >
                        <RefreshCwIcon
                          className={`h-3.5 w-3.5 ${creatingPreset === card.presetId ? "animate-spin" : ""}`}
                        />
                        {creatingPreset === card.presetId
                          ? "Criando..."
                          : "Criar agente em 1 clique"}
                      </Button>
                    )}
                  </CardContent>
                </Card>
              );
            })}
          </div>
        </TabsContent>

        {/* Tab 4: Aprovações 2FA & Comandos WhatsApp */}
        <TabsContent value="whatsapp" className="space-y-4">
          <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
            <Card>
              <CardHeader className="pb-3">
                <CardTitle className="flex items-center gap-2 text-sm">
                  <RadioIcon className="h-4 w-4 text-emerald-500" />
                  Salas de Comando Ativas no WhatsApp
                </CardTitle>
                <CardDescription className="text-xs">
                  Grupos em que você pode conversar com agentes e enviar comandos no Mac.
                </CardDescription>
              </CardHeader>
              <CardContent className="space-y-2 text-xs">
                {commandChannels.length === 0 ? (
                  <p className="text-muted-foreground">
                    Nenhum grupo configurado como Sala de Comando ainda.{" "}
                    <Link
                      href={`/app/${orgSlug}/whatsapp`}
                      className="font-medium text-primary underline underline-offset-2"
                    >
                      Ativar um grupo agora →
                    </Link>
                  </p>
                ) : (
                  commandChannels.map((ch) => (
                    <div
                      key={ch.code}
                      className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-border/70 p-2.5"
                    >
                      <div>
                        <p className="font-medium">
                          <span className="font-mono text-primary">{ch.code}</span> · {ch.name}
                        </p>
                        <p className="text-[11px] text-muted-foreground">
                          Agente: {ch.defaultAgentName || "Guardião do Mac"} ·{" "}
                          {ch.requireSoloGroup ? "Trava só você 🔒" : "Multiusuário"}
                        </p>
                      </div>
                      <Badge variant="outline" className="text-[11px]">
                        {ch.commandLevel === 3
                          ? "Nível 3 · Terminal + 2FA"
                          : ch.commandLevel === 2
                            ? "Nível 2 · Diagnóstico"
                            : "Nível 1 · Receitas"}
                      </Badge>
                    </div>
                  ))
                )}
              </CardContent>
            </Card>

            <Card>
              <CardHeader className="pb-3">
                <CardTitle className="flex items-center gap-2 text-sm">
                  <TerminalIcon className="h-4 w-4 text-sky-500" />
                  Atalhos Instantâneos no Grupo do WhatsApp
                </CardTitle>
                <CardDescription className="text-xs">
                  Respondem em segundos sem gastar tokens da IA, além de pedidos em português ou
                  áudio.
                </CardDescription>
              </CardHeader>
              <CardContent className="space-y-1.5 font-mono text-[11px]">
                <p>
                  <strong>/ajuda</strong> — Mostra comandos e nível deste grupo
                </p>
                <p>
                  <strong>/status</strong> — Diagnóstico ao vivo do Mac e containers Docker
                </p>
                <p>
                  <strong>/receitas</strong> — Lista receitas e scripts na sandbox
                </p>
                <p>
                  <strong>/rodar &lt;slug&gt;</strong> — Executa receita direto (ex: /rodar
                  mac-battery-disk)
                </p>
                <p>
                  <strong>CONFIRMAR 4829</strong> — Aprova comando Nível 3 aguardando 2FA
                </p>
                <p>
                  <strong>/cancelar</strong> — Cancela comandos pendentes
                </p>
              </CardContent>
            </Card>
          </div>

          <Card>
            <CardHeader className="pb-3">
              <CardTitle className="text-sm">
                Aprovações 2FA (Comandos Nível 3 — Terminal / Docker / Apps)
              </CardTitle>
              <CardDescription className="text-xs">
                Você pode aprovar ou recusar respondendo{" "}
                <span className="font-mono">CONFIRMAR XXXX</span> no WhatsApp ou clicando aqui.
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-3 text-xs">
              {approvals.length === 0 ? (
                <p className="text-muted-foreground">
                  Nenhuma solicitação de comando Nível 3 registrada até agora.
                </p>
              ) : (
                approvals.map((ap) => {
                  const isPendingStatus = ap.status === "pending";
                  return (
                    <div key={ap.id} className="space-y-2 rounded-lg border border-border/70 p-3">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex flex-wrap items-center gap-2">
                          <Badge
                            variant={isPendingStatus ? "default" : "secondary"}
                            className="font-mono text-[11px]"
                          >
                            CONFIRMAR {ap.confirmation_code}
                          </Badge>
                          <Badge variant="outline" className="text-[11px]">
                            {ap.runner_kind}
                          </Badge>
                          <Badge
                            variant={
                              ap.status === "executed"
                                ? "outline"
                                : ap.status === "failed"
                                  ? "destructive"
                                  : "secondary"
                            }
                            className="text-[11px]"
                          >
                            {ap.status}
                          </Badge>
                        </div>
                        <span className="text-[11px] text-muted-foreground">
                          {new Date(ap.created_at).toLocaleString("pt-BR")}
                        </span>
                      </div>

                      <p className="font-mono text-xs text-foreground">{ap.command_summary}</p>
                      <p className="text-[11px] text-muted-foreground">
                        Pasta: <span className="font-mono">{ap.working_dir}</span>
                      </p>

                      {isPendingStatus && canExecuteReal && (
                        <div className="flex flex-wrap gap-2 pt-1">
                          <Button
                            type="button"
                            size="sm"
                            disabled={resolvingApprovalId === ap.id}
                            onClick={() => handleResolveApproval(ap.id, "approve")}
                            className="h-7 gap-1 text-[11px]"
                          >
                            <CheckCircle2Icon className="h-3.5 w-3.5" />
                            {resolvingApprovalId === ap.id
                              ? "Executando..."
                              : "Aprovar e Executar agora"}
                          </Button>
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            disabled={resolvingApprovalId === ap.id}
                            onClick={() => handleResolveApproval(ap.id, "reject")}
                            className="h-7 text-[11px]"
                          >
                            Recusar
                          </Button>
                        </div>
                      )}

                      {(ap.result_stdout || ap.result_stderr) && (
                        <pre className="max-h-40 overflow-auto rounded bg-zinc-950 p-2 font-mono text-[11px] text-zinc-100 whitespace-pre-wrap">
                          {ap.result_stdout || ""}
                          {ap.result_stderr ? `\n[stderr]\n${ap.result_stderr}` : ""}
                        </pre>
                      )}
                    </div>
                  );
                })
              )}
            </CardContent>
          </Card>
        </TabsContent>
      </Tabs>

      {/* Modal Adicionar / Editar Receita */}
      <Dialog open={modalOpen} onOpenChange={setModalOpen}>
        <DialogContent className="max-w-xl max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>
              {editingId ? "Editar Receita do Computador" : "Nova Receita / Script Python ou Node"}
            </DialogTitle>
            <DialogDescription>
              Cadastre uma tarefa segura para seus agentes executarem no Mac sob allowlist.
            </DialogDescription>
          </DialogHeader>

          <form onSubmit={handleSaveRecipe} className="space-y-4 pt-1">
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div className="space-y-1.5">
                <Label htmlFor="rec-name" className="text-xs">
                  Nome amigável
                </Label>
                <Input
                  id="rec-name"
                  value={name}
                  onChange={(e) => {
                    setName(e.target.value);
                    if (!editingId && !slug) {
                      const auto = e.target.value
                        .normalize("NFD")
                        .replace(/[\u0300-\u036f]/g, "")
                        .toLowerCase()
                        .replace(/[^a-z0-9]+/g, "-")
                        .replace(/^-+|-+$/g, "")
                        .slice(0, 48);
                      setSlug(auto);
                    }
                  }}
                  placeholder="Ex: Rodar ETL Diário Python"
                  required
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="rec-slug" className="text-xs">
                  Slug identificador
                </Label>
                <Input
                  id="rec-slug"
                  value={slug}
                  onChange={(e) => setSlug(e.target.value.toLowerCase())}
                  placeholder="ex: rodar-etl-diario"
                  className="font-mono text-xs"
                  required
                />
              </div>
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="rec-desc" className="text-xs">
                O que esta receita faz
              </Label>
              <Textarea
                id="rec-desc"
                rows={2}
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                placeholder="Explique para você e para o agente quando usar esta tarefa..."
                required
              />
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              <div className="space-y-1.5">
                <Label htmlFor="rec-runner" className="text-xs">
                  Tipo de executor
                </Label>
                <select
                  id="rec-runner"
                  value={runner}
                  onChange={(e) => setRunner(e.target.value as LocalTaskRunner)}
                  className="flex h-9 w-full rounded-md border border-input bg-background px-3 text-xs"
                >
                  <option value="python_script">Script Python (.py)</option>
                  <option value="node_script">Script Node.js (.mjs / .js)</option>
                  <option value="builtin">Receita Builtin AtendeAI</option>
                </select>
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="rec-cat" className="text-xs">
                  Categoria
                </Label>
                <select
                  id="rec-cat"
                  value={category}
                  onChange={(e) => setCategory(e.target.value as RecipeCategory)}
                  className="flex h-9 w-full rounded-md border border-input bg-background px-3 text-xs"
                >
                  <option value="sysops">Sistema &amp; Docker</option>
                  <option value="data_engineering">Engenharia de Dados</option>
                  <option value="ai_ml_rag">IA, ML &amp; RAG</option>
                  <option value="mechatronics_iot">Mecatrônica &amp; IoT</option>
                  <option value="backup_files">Backups &amp; Rotinas</option>
                </select>
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="rec-risk" className="text-xs">
                  Nível de risco
                </Label>
                <select
                  id="rec-risk"
                  value={riskLevel}
                  onChange={(e) => setRiskLevel(e.target.value as RiskLevel)}
                  className="flex h-9 w-full rounded-md border border-input bg-background px-3 text-xs"
                >
                  <option value="read_only">Somente leitura</option>
                  <option value="workspace_write">Escrita na sandbox</option>
                  <option value="service_control">Controle operacional</option>
                </select>
              </div>
            </div>

            {runner === "builtin" ? (
              <div className="space-y-3 rounded-md border border-border/70 bg-muted/20 p-3">
                <div className="space-y-1.5">
                  <Label htmlFor="rec-builtin" className="text-xs">
                    Função interna segura
                  </Label>
                  <select
                    id="rec-builtin"
                    value={builtinId}
                    onChange={(e) => setBuiltinId(e.target.value)}
                    className="flex h-9 w-full rounded-md border border-input bg-background px-3 text-xs"
                  >
                    {BUILTIN_OPTIONS.map((b) => (
                      <option key={b.id} value={b.id}>
                        {b.label}
                      </option>
                    ))}
                  </select>
                </div>
                {builtinId === "iot-local-http-probe" && (
                  <div className="space-y-1.5">
                    <Label htmlFor="rec-iot-url" className="text-xs">
                      Endereço HTTP local/LAN da bancada ou ESP32
                    </Label>
                    <Input
                      id="rec-iot-url"
                      value={iotProbeUrl}
                      onChange={(e) => setIotProbeUrl(e.target.value)}
                      placeholder="Ex: http://192.168.1.50/telemetry"
                    />
                  </div>
                )}
              </div>
            ) : (
              <div className="space-y-2 rounded-md border border-border/70 bg-muted/20 p-3">
                <Label htmlFor="rec-script" className="text-xs">
                  Arquivo dentro de {rootPath}/scripts/
                </Label>
                {scripts.length > 0 && (
                  <select
                    value={scriptPath}
                    onChange={(e) => setScriptPath(e.target.value)}
                    className="flex h-9 w-full rounded-md border border-input bg-background px-3 text-xs"
                  >
                    <option value="">Selecione um script encontrado...</option>
                    {scripts
                      .filter((s) => s.runner === runner)
                      .map((s) => (
                        <option key={s.filename} value={s.filename}>
                          {s.filename} ({Math.max(1, Math.round(s.sizeBytes / 1024))} KB)
                        </option>
                      ))}
                  </select>
                )}
                <Input
                  id="rec-script"
                  value={scriptPath}
                  onChange={(e) => setScriptPath(e.target.value)}
                  placeholder={runner === "python_script" ? "meu_script.py" : "meu_script.mjs"}
                  className="font-mono text-xs"
                  required
                />
              </div>
            )}

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div className="space-y-1.5">
                <Label htmlFor="rec-ch" className="text-xs">
                  Janela WhatsApp padrão (opcional)
                </Label>
                <select
                  id="rec-ch"
                  value={defaultChannelCode}
                  onChange={(e) => setDefaultChannelCode(e.target.value)}
                  className="flex h-9 w-full rounded-md border border-input bg-background px-3 text-xs"
                >
                  <option value="">Não enviar automaticamente</option>
                  {channels.map((ch) => (
                    <option key={ch.code} value={ch.code}>
                      {ch.code} — {ch.name}
                    </option>
                  ))}
                </select>
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="rec-timeout" className="text-xs">
                  Tempo limite (segundos)
                </Label>
                <Input
                  id="rec-timeout"
                  type="number"
                  min={5}
                  max={300}
                  value={timeoutSeconds}
                  onChange={(e) => setTimeoutSeconds(e.target.value)}
                />
              </div>
            </div>

            <div className="space-y-2 text-xs">
              <label className="flex items-center gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={allowOwnerWhatsapp}
                  onChange={(e) => setAllowOwnerWhatsapp(e.target.checked)}
                  className="accent-primary h-4 w-4"
                />
                Permitir disparo pelo meu WhatsApp pessoal (somente dono)
              </label>
              <label className="flex items-center gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={isActive}
                  onChange={(e) => setIsActive(e.target.checked)}
                  className="accent-primary h-4 w-4"
                />
                Receita ativa
              </label>
            </div>

            <div className="flex justify-end gap-2 pt-2">
              <Button
                type="button"
                variant="ghost"
                onClick={() => setModalOpen(false)}
                className="text-xs"
              >
                Cancelar
              </Button>
              <Button type="submit" disabled={isPending} className="text-xs">
                {isPending ? "Salvando..." : editingId ? "Salvar alterações" : "Cadastrar Receita"}
              </Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  );
}
