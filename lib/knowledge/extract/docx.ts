import mammoth from "mammoth";
import type { ExtracaoResult } from "./index";

/**
 * Extracts raw UTF-8 text locally from a `.docx` Word document using Mammoth.
 * Never throws; returns a clear Portuguese error message if the file cannot be read.
 */
export async function extrairTextoDeDocx(bytes: Uint8Array): Promise<ExtracaoResult> {
  try {
    const result = await mammoth.extractRawText({
      buffer: Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength),
    });
    const texto = (result.value ?? "").trim();
    if (!texto) {
      return {
        ok: false,
        motivo: "Esse arquivo Word (.docx) não tem texto visível para extrair.",
      };
    }
    return { ok: true, texto };
  } catch {
    return {
      ok: false,
      motivo:
        "Não consegui ler esse arquivo Word (.docx). Confira se ele não está corrompido ou protegido por senha.",
    };
  }
}
