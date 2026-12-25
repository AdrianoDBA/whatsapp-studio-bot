"use client";

import {
  CheckCircle2Icon,
  DownloadIcon,
  Loader2Icon,
  LockIcon,
  SaveIcon,
  ShieldAlertIcon,
  ShieldCheckIcon,
  Trash2Icon,
  UserXIcon,
} from "lucide-react";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import {
  anonimizarTitularLgpdAction,
  executarExpurgoRetencaoAgoraAction,
  exportarDadosTitularLgpdAction,
  salvarConfiguracaoLgpdAction,
} from "@/lib/security/actions";

export type SecurityPostureItem = {
  id: string;
  label: string;
  detail: string;
  ok: boolean;
};

export type LgpdInitialSettings = {
  privacyNoticeEnabled: boolean;
  privacyNoticeText: string;
  dpoContact: string;
  retentionMessagesDays: number;
  retentionRunsDays: number;
  lastPurgeAt: string | null;
};

export type SecurityAuditRow = {
  id: string;
  actor_type: string;
  event_type: string;
  severity: string;
  target_ref: string | null;
  summary: string;
  created_at: string;
};

type Props = {
  orgSlug: string;
  posture: SecurityPostureItem[];
  initialLgpd: LgpdInitialSettings;
  auditLogs: SecurityAuditRow[];
};

function severityBadgeVariant(
  severity: string,
): "default" | "secondary" | "destructive" | "outline" {
  if (severity === "critical") return "destructive";
  if (severity === "warn") return "secondary";
  return "outline";
}

export function SecurityLgpdClient({ orgSlug, posture, initialLgpd, auditLogs }: Props) {
  const router = useRouter();
  const [isPending, startTransition] = useTransition();

  const [noticeEnabled, setNoticeEnabled] = useState(initialLgpd.privacyNoticeEnabled);
  const [noticeText, setNoticeText] = useState(initialLgpd.privacyNoticeText);
  const [dpoContact, setDpoContact] = useState(initialLgpd.dpoContact);
  const [retentionMsgs, setRetentionMsgs] = useState(String(initialLgpd.retentionMessagesDays));
  const [retentionRuns, setRetentionRuns] = useState(String(initialLgpd.retentionRunsDays));

  const [titularQuery, setTitularQuery] = useState("");
  const [eraseReason, setEraseReason] = useState("");
  const [confirmErase, setConfirmErase] = useState(false);

  function handleSaveLgpd() {
    startTransition(async () => {
      const msgDays = Number.parseInt(retentionMsgs || "0", 10);
      const runDays = Number.parseInt(retentionRuns || "0", 10);
      const res = await salvarConfiguracaoLgpdAction({
        orgSlug,
        privacyNoticeEnabled: noticeEnabled,
        privacyNoticeText: noticeText,
        dpoContact,
        retentionMessagesDays: Number.isNaN(msgDays) ? 180 : msgDays,
        retentionRunsDays: Number.isNaN(runDays) ? 90 : runDays,
      });
      if (!res.ok) {
        toast.error(res.error);
        return;
      }
      toast.success("Configurações de privacidade e retenção LGPD salvas!");
      router.refresh();
    });
  }

  function handleRunPurge() {
    startTransition(async () => {
      const res = await executarExpurgoRetencaoAgoraAction({ orgSlug });
      if (!res.ok || !res.data) {
        toast.error(res.ok ? "Falha ao executar limpeza." : res.error);
        return;
      }
      toast.success(
        `Limpeza concluída: ${res.data.messagesDeleted} msg(s), ${res.data.runsDeleted} execução(ões) e ${res.data.agendaNotificationsDeleted} aviso(s) antigos removidos.`,
      );
      router.refresh();
    });
  }

  function handleExportTitular() {
    if (!titularQuery.trim()) {
      toast.error("Informe o telefone ou ID do titular.");
      return;
    }
    startTransition(async () => {
      const res = await exportarDadosTitularLgpdAction({
        orgSlug,
        phoneOrId: titularQuery.trim(),
      });
      if (!res.ok || !res.data) {
        toast.error(res.ok ? "Erro ao exportar dados." : res.error);
        return;
      }
      const blob = new Blob([JSON.stringify(res.data, null, 2)], { type: "application/json" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `lgpd-portabilidade-${new Date().toISOString().slice(0, 10)}.json`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      toast.success("Arquivo JSON de portabilidade LGPD baixado!");
      router.refresh();
    });
  }

  function handleEraseTitular() {
    if (!titularQuery.trim()) {
      toast.error("Informe o telefone ou ID do titular.");
      return;
    }
    if (!confirmErase) {
      toast.warning("Marque a caixa de confirmação irreversível antes de anonimizar.");
      return;
    }
    startTransition(async () => {
      const res = await anonimizarTitularLgpdAction({
        orgSlug,
        phoneOrId: titularQuery.trim(),
        reason: eraseReason.trim() || undefined,
        confirmErase: true,
      });
      if (!res.ok || !res.data) {
        toast.error(res.ok ? "Erro ao anonimizar." : res.error);
        return;
      }
      setConfirmErase(false);
      setTitularQuery("");
      setEraseReason("");
      toast.success(
        `Titular anonimizado: ${res.data.contactsAnonymized} contato(s), ${res.data.messagesErased} msg(s), ${res.data.appointmentsAnonymized} agenda(s).`,
      );
      router.refresh();
    });
  }

  return (
    <div className="space-y-6">
      <div>
        <h1 className="flex items-center gap-2 font-semibold text-3xl tracking-tight">
          <ShieldCheckIcon className="h-7 w-7 text-primary" />
          Segurança &amp; LGPD
        </h1>
        <p className="mt-1 text-muted-foreground text-sm">
          Blindagem técnica do pipeline, criptografia em repouso, conformidade LGPD (Lei nº
          13.709/2018) e trilha imutável de auditoria.
        </p>
      </div>

      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="flex items-center gap-2 text-base">
            <LockIcon className="h-4 w-4 text-primary" />
            Postura de Segurança em Tempo Real
          </CardTitle>
          <CardDescription className="text-xs">
            Nenhum segredo ou chave privada é exposto nesta tela.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {posture.map((item) => (
              <div
                key={item.id}
                className="flex items-start justify-between gap-2 rounded-lg border border-border/70 p-3"
              >
                <div className="space-y-0.5">
                  <p className="font-medium text-xs">{item.label}</p>
                  <p className="text-[11px] text-muted-foreground">{item.detail}</p>
                </div>
                {item.ok ? (
                  <CheckCircle2Icon className="h-4 w-4 shrink-0 text-emerald-500" />
                ) : (
                  <ShieldAlertIcon className="h-4 w-4 shrink-0 text-amber-500" />
                )}
              </div>
            ))}
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="text-base">
            Transparência &amp; Retenção Automática (LGPD)
          </CardTitle>
          <CardDescription className="text-xs">
            Art. 8º, 9º, 15 e 16: aviso opcional no 1º contato comercial, comandos{" "}
            <code>/privacidade</code> e <code>/esquecer</code> no WhatsApp e expurgo automático
            diário pelo worker.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="flex items-center justify-between gap-4 rounded-lg border border-border/70 p-3">
            <div>
              <p className="font-medium text-sm">
                Aviso curto de IA / LGPD no 1º contato comercial
              </p>
              <p className="text-muted-foreground text-xs">
                Anexa um rodapé discreto apenas na primeira resposta para novos contatos comerciais
                (não aparece para familiares, amigos ou grupos autorizados).
              </p>
            </div>
            <label className="inline-flex cursor-pointer items-center gap-2 text-xs">
              <input
                type="checkbox"
                checked={noticeEnabled}
                disabled={isPending}
                onChange={(e) => setNoticeEnabled(e.target.checked)}
                className="h-4 w-4 accent-primary"
              />
              {noticeEnabled ? "Ativo" : "Desativado"}
            </label>
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="lgpd-notice-text" className="text-xs">
              Texto do aviso curto (opcional)
            </Label>
            <Textarea
              id="lgpd-notice-text"
              rows={2}
              value={noticeText}
              disabled={isPending}
              onChange={(e) => setNoticeText(e.target.value)}
              placeholder="Atendimento assistido por IA (LGPD). Envie /privacidade para detalhes ou /esquecer para pausar e remover seus dados."
              className="text-xs"
            />
          </div>

          <div className="grid gap-4 sm:grid-cols-3">
            <div className="space-y-1.5">
              <Label htmlFor="lgpd-dpo" className="text-xs">
                Contato do Encarregado / DPO
              </Label>
              <Input
                id="lgpd-dpo"
                value={dpoContact}
                disabled={isPending}
                onChange={(e) => setDpoContact(e.target.value)}
                placeholder="privacidade@suaempresa.com"
                className="text-xs"
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="lgpd-ret-msgs" className="text-xs">
                Retenção de mensagens (dias, 0 = manual)
              </Label>
              <Input
                id="lgpd-ret-msgs"
                type="number"
                min={0}
                max={1825}
                value={retentionMsgs}
                disabled={isPending}
                onChange={(e) => setRetentionMsgs(e.target.value)}
                className="text-xs"
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="lgpd-ret-runs" className="text-xs">
                Retenção de rastros IA (dias, 0 = manual)
              </Label>
              <Input
                id="lgpd-ret-runs"
                type="number"
                min={0}
                max={365}
                value={retentionRuns}
                disabled={isPending}
                onChange={(e) => setRetentionRuns(e.target.value)}
                className="text-xs"
              />
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 pt-1">
            <Button
              size="sm"
              disabled={isPending}
              onClick={handleSaveLgpd}
              className="gap-1.5 text-xs"
            >
              {isPending ? (
                <Loader2Icon className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <SaveIcon className="h-3.5 w-3.5" />
              )}
              Salvar políticas LGPD
            </Button>
            <Button
              size="sm"
              variant="outline"
              disabled={isPending}
              onClick={handleRunPurge}
              className="gap-1.5 text-xs"
            >
              <Trash2Icon className="h-3.5 w-3.5" />
              Executar limpeza de retenção agora
            </Button>
            {initialLgpd.lastPurgeAt && (
              <span className="text-[11px] text-muted-foreground">
                Última limpeza: {new Date(initialLgpd.lastPurgeAt).toLocaleString("pt-BR")}
              </span>
            )}
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="flex items-center gap-2 text-base">
            <UserXIcon className="h-4 w-4 text-primary" />
            Direitos do Titular (LGPD Art. 18)
          </CardTitle>
          <CardDescription className="text-xs">
            Exporte todos os dados vinculados a um telefone/contato (portabilidade em JSON) ou
            execute anonimização irreversível em cascata.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor="titular-query" className="text-xs">
                Telefone (DDD + número) ou UUID do contato
              </Label>
              <Input
                id="titular-query"
                value={titularQuery}
                disabled={isPending}
                onChange={(e) => setTitularQuery(e.target.value)}
                placeholder="Ex.: 5511999990000"
                className="text-xs"
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="erase-reason" className="text-xs">
                Motivo / protocolo (opcional)
              </Label>
              <Input
                id="erase-reason"
                value={eraseReason}
                disabled={isPending}
                onChange={(e) => setEraseReason(e.target.value)}
                placeholder="Ex.: Solicitação direta do titular via WhatsApp"
                className="text-xs"
              />
            </div>
          </div>

          <label className="inline-flex cursor-pointer items-center gap-2 text-xs text-muted-foreground">
            <input
              type="checkbox"
              checked={confirmErase}
              disabled={isPending}
              onChange={(e) => setConfirmErase(e.target.checked)}
              className="h-4 w-4 accent-destructive"
            />
            Confirmo que desejo anonimizar/apagar permanentemente os dados pessoais deste titular
            (ação irreversível).
          </label>

          <div className="flex flex-wrap gap-2">
            <Button
              size="sm"
              variant="outline"
              disabled={isPending}
              onClick={handleExportTitular}
              className="gap-1.5 text-xs"
            >
              <DownloadIcon className="h-3.5 w-3.5" />
              Exportar JSON (Portabilidade)
            </Button>
            <Button
              size="sm"
              variant="destructive"
              disabled={isPending || !confirmErase}
              onClick={handleEraseTitular}
              className="gap-1.5 text-xs"
            >
              <UserXIcon className="h-3.5 w-3.5" />
              Anonimizar / Excluir Dados
            </Button>
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="text-base">Trilha Imutável de Auditoria</CardTitle>
          <CardDescription className="text-xs">
            Últimos 50 eventos de segurança e conformidade LGPD registrados (com PII mascarada).
          </CardDescription>
        </CardHeader>
        <CardContent>
          {auditLogs.length === 0 ? (
            <p className="text-muted-foreground text-xs">Nenhum evento registrado ainda.</p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-border/60 text-muted-foreground">
                  <tr>
                    <th className="py-2 pr-3 font-medium">Data</th>
                    <th className="py-2 pr-3 font-medium">Severidade</th>
                    <th className="py-2 pr-3 font-medium">Evento</th>
                    <th className="py-2 pr-3 font-medium">Alvo</th>
                    <th className="py-2 font-medium">Resumo</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border/40">
                  {auditLogs.map((row) => (
                    <tr key={row.id}>
                      <td className="whitespace-nowrap py-2 pr-3 font-mono text-[11px] text-muted-foreground">
                        {new Date(row.created_at).toLocaleString("pt-BR")}
                      </td>
                      <td className="py-2 pr-3">
                        <Badge variant={severityBadgeVariant(row.severity)} className="text-[10px]">
                          {row.severity}
                        </Badge>
                      </td>
                      <td className="whitespace-nowrap py-2 pr-3 font-mono text-[11px]">
                        {row.event_type}
                      </td>
                      <td className="whitespace-nowrap py-2 pr-3 font-mono text-[11px] text-muted-foreground">
                        {row.target_ref ?? "—"}
                      </td>
                      <td className="py-2">{row.summary}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
