import { getLicenseStatus } from "@/lib/license/verify";
import { AtivarClient } from "./ativar-client";

export const dynamic = "force-dynamic";
export const metadata = { title: "Ativar Licença | AtendeAI" };

export default function AtivarPage() {
  const status = getLicenseStatus();

  return (
    <AtivarClient
      machineId={status.machineId}
      initialValid={status.valid}
      licensee={status.valid ? status.licensee : null}
      expiresAt={status.valid ? status.expiresAt : null}
      initialReason={status.valid ? null : status.reason}
    />
  );
}
