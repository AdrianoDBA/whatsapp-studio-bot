"use client";

import { zodResolver } from "@hookform/resolvers/zod";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useState, useTransition } from "react";
import { FormProvider, useForm } from "react-hook-form";
import { toast } from "sonner";
import { TextField } from "@/components/forms/form-field";
import { Button } from "@/components/ui/button";
import { signUpAction } from "@/lib/auth/actions";
import { type SignUpFormInput, signUpFormSchema } from "@/lib/auth/schemas";

export function SignUpForm({ localMailpitUrl = null }: { localMailpitUrl?: string | null }) {
  const router = useRouter();
  const searchParams = useSearchParams();
  // `invite`/`token` são nomes antigos: convites já enviados continuam valendo.
  const legado = searchParams.get("invite") ?? searchParams.get("token");
  const destino =
    searchParams.get("next") ?? (legado ? `/aceitar-convite?token=${legado}` : undefined);
  const [sent, setSent] = useState(false);
  const [pending, startTransition] = useTransition();

  const form = useForm<SignUpFormInput>({
    resolver: zodResolver(signUpFormSchema),
    defaultValues: { email: "", password: "", confirmPassword: "", fullName: "" },
  });

  function onSubmit(values: SignUpFormInput) {
    startTransition(async () => {
      const result = await signUpAction({
        email: values.email,
        password: values.password,
        fullName: values.fullName,
        next: destino,
      });
      if (!result.ok) {
        toast.error(result.error);
        return;
      }
      if (result.data?.autoConfirmed) {
        toast.success("Conta criada! Entrando...");
        router.push(destino ?? "/onboarding");
        router.refresh();
        return;
      }
      setSent(true);
    });
  }

  if (sent) {
    return (
      <div className="rounded-md border border-border bg-card p-4 text-center text-sm space-y-2">
        <p className="font-medium">Confira seu email!</p>
        <p className="text-muted-foreground text-xs">
          Se esse email for novo e exigir confirmação, enviamos um link de acesso. Caso já exista conta,
          faça login ou recupere sua senha.
        </p>
        {localMailpitUrl && (
          <p className="pt-1 text-xs">
            Modo local ativo:{" "}
            <a
              href={localMailpitUrl}
              target="_blank"
              rel="noreferrer"
              className="text-primary font-medium underline"
            >
              Abrir caixa de emails local (Mailpit)
            </a>
          </p>
        )}
      </div>
    );
  }

  return (
    <FormProvider {...form}>
      <form onSubmit={form.handleSubmit(onSubmit)} className="space-y-4">
        <TextField
          name="fullName"
          control={form.control}
          label="Seu nome"
          inputProps={{ autoComplete: "name" }}
        />
        <TextField
          name="email"
          control={form.control}
          label="Email"
          inputProps={{ type: "email", autoComplete: "email" }}
        />
        <TextField
          name="password"
          control={form.control}
          label="Senha"
          description="Mínimo 10 caracteres"
          inputProps={{ type: "password", autoComplete: "new-password" }}
        />
        <TextField
          name="confirmPassword"
          control={form.control}
          label="Confirmar senha"
          inputProps={{ type: "password", autoComplete: "new-password" }}
        />
        <Button type="submit" className="w-full" disabled={pending}>
          {pending ? "Criando..." : "Criar conta"}
        </Button>
        <p className="text-center text-muted-foreground text-sm">
          Já tem conta?{" "}
          <Link href="/login" className="text-primary hover:underline">
            Entrar
          </Link>
        </p>
      </form>
    </FormProvider>
  );
}
