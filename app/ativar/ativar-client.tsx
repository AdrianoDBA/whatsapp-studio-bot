"use client";

import { CheckCircle2Icon, CopyIcon, KeyRoundIcon, LockIcon } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { ativarLicencaAction } from "@/lib/license/actions";

type Props = {
  machineId: string;
  initialValid: boolean;
  licensee: string | null;
  expiresAt: string | null;
  initialReason: string | null;
};

export function AtivarClient({
  machineId,
  initialValid,
  licensee,
  expiresAt,
  initialReason,
}: Props) {
  const router = useRouter();
  const [licenseKey, setLicenseKey] = useState("");
  const [valid, setValid] = useState(initialValid);
  const [activeLicensee, setActiveLicensee] = useState(licensee);
  const [isPending, startTransition] = useTransition();

  async function handleCopyMachineId() {
    try {
      await navigator.clipboard.writeText(machineId);
      toast.success("Código do computador copiado!");
    } catch {
      toast.info(`Código: ${machineId}`);
    }
  }

  function handleActivate(e: React.FormEvent) {
    e.preventDefault();
    startTransition(async () => {
      const res = await ativarLicencaAction({ licenseKey });
      if (!res.ok) {
        toast.error(res.error || "Chave inválida.");
        return;
      }
      setValid(true);
      setActiveLicensee(res.data?.licensee ?? null);
      toast.success("Licença ativada com sucesso! Sistema desbloqueado.");
      router.push("/");
      router.refresh();
    });
  }

  return (
    <div className="min-h-screen flex items-center justify-center bg-muted/20 p-4">
      <Card className="w-full max-w-lg border-border/80 shadow-sm">
        <CardHeader className="space-y-2">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <div className="grid h-9 w-9 place-items-center rounded-lg bg-primary/10 text-primary">
                {valid ? (
                  <CheckCircle2Icon className="h-5 w-5 text-emerald-500" />
                ) : (
                  <LockIcon className="h-5 w-5" />
                )}
              </div>
              <div>
                <CardTitle className="text-xl">
                  {valid ? "AtendeAI Desbloqueado" : "Ativação do Sistema"}
                </CardTitle>
                <CardDescription className="text-xs">
                  Proteção de licença vinculada a este computador
                </CardDescription>
              </div>
            </div>
            <Badge
              variant="outline"
              className={
                valid
                  ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-600"
                  : "border-amber-500/40 bg-amber-500/10 text-amber-600"
              }
            >
              {valid ? "Ativa" : "Aguardando Chave"}
            </Badge>
          </div>
        </CardHeader>

        <CardContent className="space-y-5">
          {/* Código desta máquina */}
          <div className="rounded-lg border border-border/70 bg-muted/30 p-3.5 space-y-2">
            <Label className="text-xs text-muted-foreground">
              1. Envie este código deste computador para o desenvolvedor:
            </Label>
            <div className="flex items-center justify-between gap-2">
              <code className="font-mono text-base font-bold tracking-wider text-foreground">
                {machineId}
              </code>
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={handleCopyMachineId}
                className="h-8 gap-1.5 text-xs"
              >
                <CopyIcon className="h-3.5 w-3.5" />
                Copiar código
              </Button>
            </div>
          </div>

          {valid ? (
            <div className="space-y-4">
              <div className="rounded-lg border border-emerald-500/30 bg-emerald-500/5 p-3.5 text-xs space-y-1">
                <p className="font-medium text-emerald-700 dark:text-emerald-300">
                  Instalação autorizada para: <strong>{activeLicensee || "Cliente"}</strong>
                </p>
                <p className="text-muted-foreground">
                  Validade: {expiresAt ? expiresAt.slice(0, 10) : "Licença Vitalícia"}
                </p>
              </div>
              <Button render={<Link href="/" />} nativeButton={false} className="w-full">
                Abrir Painel do Sistema
              </Button>
            </div>
          ) : (
            <form onSubmit={handleActivate} className="space-y-4">
              {initialReason && (
                <p className="text-xs text-amber-600 dark:text-amber-400">{initialReason}</p>
              )}

              <div className="space-y-1.5">
                <Label htmlFor="licenseKey" className="text-xs">
                  2. Cole a chave de desbloqueio recebida (começa com ATD1.):
                </Label>
                <Textarea
                  id="licenseKey"
                  value={licenseKey}
                  onChange={(e) => setLicenseKey(e.target.value)}
                  rows={4}
                  placeholder="ATD1.eyJ2Ijox..."
                  className="font-mono text-xs"
                  required
                />
              </div>

              <Button type="submit" disabled={isPending} className="w-full gap-1.5">
                <KeyRoundIcon className="h-4 w-4" />
                {isPending ? "Validando chave..." : "Desbloquear Sistema neste Computador"}
              </Button>
            </form>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
