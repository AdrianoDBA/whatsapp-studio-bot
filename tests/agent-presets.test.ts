import { describe, expect, it } from "vitest";
import {
  AGENT_PRESET_CATEGORIES,
  AGENT_PRESETS,
  type AgentPresetId,
  criarAgenteSchema,
} from "../lib/agents/crud-schema";
import { TOOL_REGISTRY } from "../lib/agents/tools";
import { type InstanceTeamMember, matchDeterministicRule } from "../lib/whatsapp/routing";

const NEW_PRESET_IDS: readonly AgentPresetId[] = [
  "engenharia-software",
  "vendas-saas",
  "devops-cloud",
  "qa-seguranca",
  "marketing-growth",
  "pos-venda-cs",
  "juridico-contratos",
  "rh-recrutamento",
];

function makeTeamMember(overrides: Partial<InstanceTeamMember> = {}): InstanceTeamMember {
  return {
    id: "member-1",
    instanceId: "instance-demo",
    agentId: "agent-demo",
    agentSlug: "especialista",
    agentName: "Especialista",
    agentDescription: "Especialista de atendimento",
    role: "specialist",
    routingHint: "Especialidade técnica",
    keywords: [],
    contactCategories: [],
    priority: 10,
    isEnabled: true,
    status: "active",
    signatureEnabled: true,
    signatureLabel: "Especialista",
    ...overrides,
  };
}

describe("AGENT_PRESETS & criarAgenteSchema", () => {
  it("contém 18 especialidades com ids únicos, categorias válidas e ferramentas existentes no TOOL_REGISTRY", () => {
    expect(AGENT_PRESETS).toHaveLength(18);

    const ids = AGENT_PRESETS.map((preset) => preset.id);
    expect(new Set(ids).size).toBe(AGENT_PRESETS.length);

    const validCategories = new Set(
      AGENT_PRESET_CATEGORIES.map((category) => category.id).filter((id) => id !== "todas"),
    );
    const validToolIds = new Set(TOOL_REGISTRY.map((tool) => tool.id));

    for (const preset of AGENT_PRESETS) {
      expect(validCategories.has(preset.category)).toBe(true);
      expect(preset.label.trim().length).toBeGreaterThan(2);
      expect(preset.badge.trim().length).toBeGreaterThan(1);
      expect(preset.description.trim().length).toBeGreaterThan(10);
      expect(preset.routingHint.trim().length).toBeGreaterThan(5);
      expect(preset.defaultName.trim().length).toBeGreaterThan(2);
      expect(preset.systemPrompt.trim().length).toBeGreaterThan(20);
      expect(preset.defaultTools.length).toBeGreaterThan(0);

      for (const toolId of preset.defaultTools) {
        expect(validToolIds.has(toolId)).toBe(true);
      }
    }
  });

  it("aceita todas as 8 novas especialidades no criarAgenteSchema", () => {
    for (const presetId of NEW_PRESET_IDS) {
      const preset = AGENT_PRESETS.find((item) => item.id === presetId);
      expect(preset).toBeDefined();

      const parsed = criarAgenteSchema.safeParse({
        orgSlug: "org-demo",
        presetId,
        name: preset?.defaultName ?? "Agente Teste",
        description: preset?.description,
        routingHint: preset?.routingHint,
        signatureEnabled: true,
        signatureLabel: `${preset?.defaultName} • ${preset?.badge}`,
        systemPrompt: preset?.systemPrompt ?? "Prompt válido para criação de agente.",
        tools: preset?.defaultTools ?? [],
      });

      expect(parsed.success).toBe(true);
    }
  });
});

describe("roteamento multi-agente para vendas SaaS e engenharia de software", () => {
  const syntheticTeam: InstanceTeamMember[] = [
    makeTeamMember({
      id: "tm-entry",
      agentId: "ag-entry",
      agentSlug: "recepcao",
      agentName: "Recepção",
      role: "entry",
      priority: 0,
      keywords: [],
    }),
    makeTeamMember({
      id: "tm-sales",
      agentId: "ag-sales",
      agentSlug: "consultor-saas",
      agentName: "Consultor SaaS",
      priority: 15,
      keywords: ["petshop", "gestao os", "auto gestao", "atendeai", "demonstracao", "saas"],
    }),
    makeTeamMember({
      id: "tm-eng",
      agentId: "ag-eng",
      agentSlug: "engenheiro-principal",
      agentName: "Engenheiro Software & Dados",
      priority: 20,
      keywords: [
        "engenharia de software",
        "arquitetura de software",
        "api",
        "engenharia de dados",
        "iot",
      ],
    }),
  ];

  it("direciona pedido de demonstração SaaS para o consultor comercial (prioridade 15)", () => {
    const match = matchDeterministicRule({
      messageText: "Olá! Quero uma demonstração do PetShop SaaS para minha clínica.",
      contactCategory: "Cliente",
      isPersonalContactMode: false,
      team: syntheticTeam,
    });

    expect(match).not.toBeNull();
    expect(match?.member.agentSlug).toBe("consultor-saas");
    expect(match?.matchedBy).toBe("keyword");
  });

  it("direciona demanda de arquitetura e API para o engenheiro de software e dados (prioridade 20)", () => {
    const match = matchDeterministicRule({
      messageText: "Precisamos estruturar arquitetura de software e nova API para integração.",
      contactCategory: "Cliente",
      isPersonalContactMode: false,
      team: syntheticTeam,
    });

    expect(match).not.toBeNull();
    expect(match?.member.agentSlug).toBe("engenheiro-principal");
    expect(match?.matchedBy).toBe("keyword");
  });

  it("mantém proteção para contatos pessoais sem transferir para especialistas comerciais", () => {
    const match = matchDeterministicRule({
      messageText: "Oi! Tudo bem? Vi seu sistema de petshop ontem.",
      contactCategory: "Família",
      isPersonalContactMode: true,
      team: syntheticTeam,
    });

    expect(match).toBeNull();
  });
});
