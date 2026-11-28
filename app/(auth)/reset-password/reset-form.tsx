"use client";

import { zodResolver } from "@hookform/resolvers/zod";
import { useState, useTransition } from "react";
import { FormProvider, useForm } from "react-hook-form";
import { toast } from "sonner";
import { TextField } from "@/components/forms/form-field";
import { Button } from "@/components/ui/button";
import { requestPasswordResetAction } from "@/lib/auth/actions";
import { type ResetPasswordInput, resetPasswordSchema } from "@/lib/auth/schemas";

export function ResetForm({ localMailpitUrl = null }: { localMailpitUrl?: string | null }) {
  const [sent, setSent] = useState(false);
  const [pending, startTransition] = useTransition();

  const form = useForm<ResetPasswordInput>({
    resolver: zodResolver(resetPasswordSchema),
    defaultValues: { email: "" },
  });

  function onSubmit(values: ResetPasswordInput) {
    startTransition(async () => {
      const result = await requestPasswordResetAction(values);
      if (!result.ok) {
        toast.error(result.error);
        return;
      }
      setSent(true);
    });
  }

  if (sent) {
    return (
      <div className="rounded-md border border-border bg-card p-4 text-center text-sm space-y-2">
        <p className="text-muted-foreground">
          Se esse email existe, enviamos um link de recuperação.
        </p>
        {localMailpitUrl && (
          <p className="text-xs">
            Modo Supabase local:{" "}
            <a
              href={localMailpitUrl}
              target="_blank"
              rel="noreferrer"
              className="text-primary font-medium underline"
            >
              Abrir Mailpit (http://127.0.0.1:44324) para ver o link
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
          name="email"
          control={form.control}
          label="Email"
          inputProps={{ type: "email", autoComplete: "email" }}
        />
        <Button type="submit" className="w-full" disabled={pending}>
          {pending ? "Enviando..." : "Enviar link de recuperação"}
        </Button>
      </form>
    </FormProvider>
  );
}
