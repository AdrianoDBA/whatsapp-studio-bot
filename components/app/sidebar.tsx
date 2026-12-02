"use client";

import { SettingsIcon } from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupContent,
  SidebarGroupLabel,
  SidebarHeader,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
} from "@/components/ui/sidebar";
import { appConfig } from "@/config/app.config";
import {
  navItems as configuredNavItems,
  platformNavItems as configuredPlatformItems,
  type NavGroup,
} from "@/config/nav.config";
import { OrgSwitcher, type OrgSwitcherOrg } from "./org-switcher";

type Props = {
  orgSlug: string;
  currentOrg: OrgSwitcherOrg;
  orgs: OrgSwitcherOrg[];
  currentRole: "owner" | "admin" | "member";
  isPlatformAdmin: boolean;
};

type NavRenderItem = {
  href: string;
  label: string;
  group: NavGroup;
  icon: React.ComponentType<{ className?: string }>;
};

export function AppSidebar({ orgSlug, currentOrg, orgs, currentRole, isPlatformAdmin }: Props) {
  const pathname = usePathname();
  const base = `/app/${orgSlug}`;

  const allItems: NavRenderItem[] = configuredNavItems
    .filter((item) => !item.roles || item.roles.includes(currentRole))
    .map((item) => ({
      href: `${base}${item.path}`,
      label: item.label,
      group: item.group ?? (item.path.startsWith("/settings/") ? "config" : "atendimento"),
      icon: item.icon,
    }));

  const atendimentoItems = allItems.filter((i) => i.group === "atendimento");
  const canaisItems = allItems.filter((i) => i.group === "canais");
  const settingsItems = allItems.filter((i) => i.group === "config");

  return (
    <Sidebar collapsible="icon">
      <SidebarHeader className="border-b border-sidebar-border">
        <OrgSwitcher current={currentOrg} orgs={orgs} />
      </SidebarHeader>
      <SidebarContent>
        <SidebarGroup>
          <SidebarGroupLabel className="px-3 pt-1 text-[11px] font-medium text-muted-foreground/80">
            Atendimento
          </SidebarGroupLabel>
          <SidebarGroupContent>
            <SidebarMenu>
              {atendimentoItems.map((item) => (
                <NavLink key={item.href} item={item} pathname={pathname} />
              ))}
            </SidebarMenu>
          </SidebarGroupContent>
        </SidebarGroup>

        <SidebarGroup>
          <SidebarGroupLabel className="px-3 pt-1 text-[11px] font-medium text-muted-foreground/80">
            Canais &amp; Base
          </SidebarGroupLabel>
          <SidebarGroupContent>
            <SidebarMenu>
              {canaisItems.map((item) => (
                <NavLink key={item.href} item={item} pathname={pathname} />
              ))}
            </SidebarMenu>
          </SidebarGroupContent>
        </SidebarGroup>

        {settingsItems.length > 0 && (
          <SidebarGroup>
            <SidebarGroupLabel className="px-3 pt-1 text-[11px] font-medium text-muted-foreground/80">
              Configurações
            </SidebarGroupLabel>
            <SidebarGroupContent>
              <SidebarMenu>
                {settingsItems.map((item) => (
                  <NavLink key={item.href} item={item} pathname={pathname} />
                ))}
              </SidebarMenu>
            </SidebarGroupContent>
          </SidebarGroup>
        )}

        {isPlatformAdmin && (
          <SidebarGroup>
            <SidebarGroupLabel className="px-3 pt-1 text-[11px] font-medium text-muted-foreground/80">
              Plataforma
            </SidebarGroupLabel>
            <SidebarGroupContent>
              <SidebarMenu>
                {configuredPlatformItems.map((item) => (
                  <NavLink
                    key={item.href}
                    item={{
                      href: item.href,
                      label: item.label,
                      group: "config",
                      icon: item.icon,
                    }}
                    pathname={pathname}
                  />
                ))}
              </SidebarMenu>
            </SidebarGroupContent>
          </SidebarGroup>
        )}
      </SidebarContent>
      <SidebarFooter className="border-t border-sidebar-border">
        <div className="flex items-center justify-between px-2 py-1.5">
          <span className="font-mono text-[11px] text-muted-foreground">v{appConfig.version}</span>
          <Link
            href={`${base}/settings/profile`}
            prefetch={false}
            className="grid h-7 w-7 place-items-center rounded-md text-muted-foreground transition-colors hover:bg-sidebar-accent hover:text-foreground"
            aria-label="Configurações"
          >
            <SettingsIcon className="h-3.5 w-3.5" />
          </Link>
        </div>
      </SidebarFooter>
    </Sidebar>
  );
}

function NavLink({ item, pathname }: { item: NavRenderItem; pathname: string }) {
  const active = pathname === item.href || pathname.startsWith(`${item.href}/`);
  const Icon = item.icon;

  return (
    <SidebarMenuItem>
      <SidebarMenuButton
        render={<Link href={item.href} prefetch={false} />}
        isActive={active}
        tooltip={item.label}
        className="relative h-8"
      >
        {active && <span className="absolute inset-y-1 left-0 w-0.5 rounded-r-full bg-primary" />}
        <Icon className={`h-4 w-4 ${active ? "text-primary" : ""}`} />
        <span className={active ? "font-medium text-foreground" : ""}>{item.label}</span>
      </SidebarMenuButton>
    </SidebarMenuItem>
  );
}
