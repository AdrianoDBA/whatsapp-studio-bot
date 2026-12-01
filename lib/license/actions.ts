"use server";

import { revalidatePath } from "next/cache";
import type { ActionResult } from "@/lib/action-result";
import { saveLicenseKey } from "./verify";

export async function ativarLicencaAction(input: {
  licenseKey: string;
}): Promise<ActionResult<{ licensee: string; machineId: string }>> {
  const token = input.licenseKey?.trim();
  if (!token) {
    return { ok: false, error: "Cole a chave de ativação recebida." };
  }

  const result = saveLicenseKey(token);
  if (!result.valid) {
    return { ok: false, error: result.reason };
  }

  revalidatePath("/", "layout");
  revalidatePath("/ativar");
  return {
    ok: true,
    data: {
      licensee: result.licensee,
      machineId: result.machineId,
    },
  };
}
