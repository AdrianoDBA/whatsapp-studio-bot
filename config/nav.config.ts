import {
  ActivityIcon,
  BookOpenIcon,
  BotIcon,
  Building2Icon,
  BuildingIcon,
  CalendarClockIcon,
  CalendarIcon,
  ContactIcon,
  DollarSignIcon,
  GaugeIcon,
  HomeIcon,
  type LucideIcon,
  MessageSquareIcon,
  PlugIcon,
  ShieldIcon,
  SmartphoneIcon,
  TerminalIcon,
  UserIcon,
  UsersIcon,
} from "lucide-react";

export type NavGroup = "atendimento" | "canais" | "config";

export type NavItem = {
  /** Sufixo do path; combinado com /app/{orgSlug} no consumer. */
  path: string;
  label: string;
  icon: LucideIcon;
  group?: NavGroup;
  /** Restringe item a roles específicos. Sem isso, todos os membros veem. */
  roles?: Array<"owner" | "admin" | "member">;
};

export type PlatformNavItem = {
  href: string;
  label: string;
  icon: LucideIcon;
};

export const navItems: NavItem[] = [
  // Grupo 1: Atendimento (uso diário)
  { path: "/dashboard", label: "Início", icon: HomeIcon, group: "atendimento" },
  { path: "/conversas", label: "Conversas", icon: MessageSquareIcon, group: "atendimento" },
  { path: "/contatos", label: "Contatos", icon: ContactIcon, group: "atendimento" },
  { path: "/agenda", label: "Agenda & Registros", icon: CalendarIcon, group: "atendimento" },
  { path: "/agentes", label: "Agentes", icon: BotIcon, group: "atendimento" },

  // Grupo 2: Canais & Inteligência
  { path: "/whatsapp", label: "WhatsApp", icon: SmartphoneIcon, group: "canais" },
  {
    path: "/computador",
    label: "Computador (Mac)",
    icon: TerminalIcon,
    group: "canais",
    roles: ["owner", "admin"],
  },
  { path: "/conhecimento", label: "Conhecimento", icon: BookOpenIcon, group: "canais" },
  {
    path: "/automacoes",
    label: "Automações",
    icon: CalendarClockIcon,
    group: "canais",
    roles: ["owner", "admin"],
  },
  { path: "/execucoes", label: "Execuções", icon: ActivityIcon, group: "canais" },

  // Grupo 3: Configurações
  { path: "/settings/members", label: "Membros", icon: UsersIcon, group: "config" },
  {
    path: "/settings/integracoes",
    label: "Integrações",
    icon: PlugIcon,
    group: "config",
    roles: ["owner", "admin"],
  },
  {
    path: "/settings/organization",
    label: "Workspace",
    icon: BuildingIcon,
    group: "config",
    roles: ["owner", "admin"],
  },
  {
    path: "/settings/limites",
    label: "Limites de IA",
    icon: GaugeIcon,
    group: "config",
    roles: ["owner", "admin"],
  },
  {
    path: "/settings/seguranca",
    label: "Segurança & LGPD",
    icon: ShieldIcon,
    group: "config",
    roles: ["owner", "admin"],
  },
  { path: "/settings/profile", label: "Meu perfil", icon: UserIcon, group: "config" },
];

export const platformNavItems: PlatformNavItem[] = [
  {
    href: "/plataforma/workspaces",
    label: "Workspaces & Clientes",
    icon: Building2Icon,
  },
  {
    href: "/plataforma/configuracoes",
    label: "Configurações da plataforma",
    icon: ShieldIcon,
  },
  {
    href: "/plataforma/gastos",
    label: "Gastos por workspace",
    icon: DollarSignIcon,
  },
];
