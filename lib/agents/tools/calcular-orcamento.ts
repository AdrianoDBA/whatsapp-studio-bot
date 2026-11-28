import { z } from "zod";
import { defineTool, falhaDeFerramenta } from "../define-tool";

const inputSchema = z.object({
  servico_principal: z
    .string()
    .optional()
    .describe(
      "Nome do plano, pacote ou serviço principal desejado. Omita ou envie 'todos' quando o cliente perguntar quais serviços/preços existem.",
    ),
  itens_adicionais: z
    .array(z.string())
    .optional()
    .describe("Lista de adicionais, extras ou opcionais solicitados."),
});

const GENERIC_LIST_TERMS = new Set([
  "",
  "todos",
  "todo",
  "servicos",
  "servico",
  "catalogo",
  "lista",
  "precos",
  "preco",
  "valores",
  "valor",
  "pacotes",
  "opcoes",
]);

function normalizeText(text: string): string {
  return text
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .toLowerCase()
    .trim();
}

function formatBRL(cents: number): string {
  return (cents / 100).toLocaleString("pt-BR", {
    style: "currency",
    currency: "BRL",
  });
}

export const calcularOrcamento = defineTool({
  id: "calcular-orcamento",
  label: "Calcular Orçamento e Listar Serviços",
  description:
    "Lista TODOS os serviços, descrições e preços reais do catálogo deste workspace ou calcula o orçamento exato em Reais sem inventar valores.",
  inputSchema,
  execute: async (input, ctx) => {
    const { data: items, error } = await ctx.db
      .from("service_items")
      .select()
      .eq("is_active", true)
      .order("is_addon", { ascending: true })
      .order("name", { ascending: true });

    if (error) {
      return falhaDeFerramenta("Não consegui acessar o catálogo de serviços agora.");
    }

    const catalog = items ?? [];
    const requestedMain = (input.servico_principal ?? "").trim();
    if (catalog.length === 0) {
      // Fallback honesto para a base de conhecimento quando nenhum item estruturado foi cadastrado ainda
      let baseHits: Array<{ titulo: string; trecho: string }> = [];
      try {
        const searchRes = await ctx.knowledge.search({
          query: `${requestedMain} ${(input.itens_adicionais || []).join(" ")} preço valor`.trim(),
          limit: 3,
        });
        baseHits = searchRes.hits.map((h) => ({
          titulo: h.documentTitle,
          trecho: h.content.slice(0, 400),
        }));
      } catch {
        // Sem base configurada
      }

      return {
        status: "sem_catalogo_estruturado",
        servico_solicitado: requestedMain || "catálogo",
        adicionais: input.itens_adicionais || [],
        trechos_base: baseHits,
        observacao:
          "Nenhum item estruturado foi cadastrado no Catálogo de Serviços ainda. Use apenas os preços oficiais configurados no atendimento ou encontrados na base de conhecimento, sem inventar valores.",
      };
    }

    const qMain = normalizeText(requestedMain);
    if (GENERIC_LIST_TERMS.has(qMain) && (input.itens_adicionais?.length ?? 0) === 0) {
      return {
        status: "catalogo_listado",
        itens_disponiveis: catalog.map((c) => ({
          nome: c.name,
          descricao: c.description || null,
          valor: formatBRL(c.price_cents),
          duracao_minutos: c.duration_minutes,
          adicional: c.is_addon,
        })),
        instrucao:
          "Apresente todos os serviços e preços reais acima com clareza ao cliente e pergunte qual deles interessa ou se ele gostaria de ver horários disponíveis para agendar.",
      };
    }

    const mainMatch =
      catalog.find((i) => !i.is_addon && normalizeText(i.name).includes(qMain)) ||
      catalog.find((i) => !i.is_addon && qMain.includes(normalizeText(i.name))) ||
      catalog.find((i) => normalizeText(i.name).includes(qMain));

    const matchedAddons = (input.itens_adicionais || [])
      .map((req) => {
        const qAdd = normalizeText(req);
        return catalog.find(
          (i) => normalizeText(i.name).includes(qAdd) || qAdd.includes(normalizeText(i.name)),
        );
      })
      .filter((x): x is NonNullable<typeof x> => Boolean(x));

    if (!mainMatch && matchedAddons.length === 0) {
      return {
        status: "nao_encontrado_no_catalogo",
        servico_solicitado: requestedMain || "catálogo",
        itens_disponiveis: catalog.map((c) => ({
          nome: c.name,
          descricao: c.description || null,
          valor: formatBRL(c.price_cents),
          duracao_minutos: c.duration_minutes,
          adicional: c.is_addon,
        })),
        instrucao:
          "O serviço pedido não bateu exatamente com o catálogo. Apresente os serviços oficiais listados acima com seus preços reais e convide o cliente a escolher ou agendar.",
      };
    }

    const lines = [
      ...(mainMatch
        ? [{ nome: mainMatch.name, valor: formatBRL(mainMatch.price_cents), centavos: mainMatch.price_cents }]
        : []),
      ...matchedAddons.map((a) => ({
        nome: a.name,
        valor: formatBRL(a.price_cents),
        centavos: a.price_cents,
      })),
    ];

    const totalCents = lines.reduce((acc, l) => acc + l.centavos, 0);

    return {
      status: "calculado",
      itens: lines.map(({ nome, valor }) => ({ nome, valor })),
      total_formatado: formatBRL(totalCents),
      total_centavos: totalCents,
      catalogo_completo: catalog.map((c) => `${c.name}: ${formatBRL(c.price_cents)}`),
    };
  },
});
