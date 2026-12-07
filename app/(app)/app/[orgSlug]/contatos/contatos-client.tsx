"use client";

import {
  CloudSunIcon,
  ContactIcon,
  HeartIcon,
  PencilIcon,
  PlusIcon,
  RefreshCwIcon,
  SaveIcon,
  SearchIcon,
  Trash2Icon,
  UploadIcon,
  VolumeXIcon,
} from "lucide-react";
import { useRouter } from "next/navigation";
import { useMemo, useRef, useState, useTransition } from "react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import {
  excluirContatoAction,
  importarContatosArquivoAction,
  salvarConfiguracaoPessoalAction,
  salvarContatoAction,
  sincronizarContatosWhatsAppAction,
} from "@/lib/contacts/actions";
import {
  CONTACT_BOT_MODE_LABELS,
  CONTACT_BOT_MODES,
  CONTACT_CATEGORIES,
  CONTACT_CATEGORY_LABELS,
  type ContactBotMode,
  type ContactCategory,
  inferCategoryFromRelationshipLabel,
  OWNER_QUICK_STATUSES,
  type OwnerQuickStatus,
  QUICK_STATUS_LABELS,
  RELATIONSHIP_PRESETS,
} from "@/lib/contacts/schema";
import type { WeatherSummary } from "@/lib/personal/weather";
import type { Tables } from "@/types/supabase";

type ContactRow = Tables<"contacts">;
type OwnerSettingsRow = Tables<"owner_personal_settings">;

const CATEGORY_BADGE_STYLE: Record<ContactCategory, string> = {
  familiar: "border-rose-500/30 bg-rose-500/10 text-rose-600 dark:text-rose-400",
  colega: "border-indigo-500/30 bg-indigo-500/10 text-indigo-600 dark:text-indigo-400",
  amigo: "border-sky-500/30 bg-sky-500/10 text-sky-600 dark:text-sky-400",
  cliente_vip: "border-amber-500/30 bg-amber-500/10 text-amber-600 dark:text-amber-400",
  cliente: "border-emerald-500/30 bg-emerald-500/10 text-emerald-600 dark:text-emerald-400",
  outro: "text-muted-foreground",
};

type Props = {
  orgSlug: string;
  orgName: string;
  initialContacts: ContactRow[];
  initialSettings: OwnerSettingsRow | null;
  initialWeather: WeatherSummary | null;
  canManageSettings: boolean;
};

export function ContatosClient({
  orgSlug,
  orgName,
  initialContacts,
  initialSettings,
  initialWeather,
  canManageSettings,
}: Props) {
  const router = useRouter();
  const [isPending, startTransition] = useTransition();
  const [contacts, setContacts] = useState(initialContacts);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  // Personal routine + weather + .ics
  const [ownerDisplayName, setOwnerDisplayName] = useState(
    initialSettings?.owner_display_name || orgName,
  );
  const [cityName, setCityName] = useState(initialSettings?.city_name || "");
  const [icsCalendarUrl, setIcsCalendarUrl] = useState(initialSettings?.ics_calendar_url || "");
  const [quickStatus, setQuickStatus] = useState<OwnerQuickStatus>(
    (initialSettings?.quick_status as OwnerQuickStatus) || "automatico",
  );
  const [quickStatusNote, setQuickStatusNote] = useState(initialSettings?.quick_status_note || "");
  const [quickMinutes, setQuickMinutes] = useState<string>("120");
  const [weather, setWeather] = useState<WeatherSummary | null>(initialWeather);

  // Filters
  const [searchQuery, setSearchQuery] = useState("");
  const [categoryFilter, setCategoryFilter] = useState<ContactCategory | "all" | "silenciosos">(
    "all",
  );

  // Modal Create/Edit contact
  const [modalOpen, setModalOpen] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [formPhone, setFormPhone] = useState("");
  const [formName, setFormName] = useState("");
  const [formNickname, setFormNickname] = useState("");
  const [formCategory, setFormCategory] = useState<ContactCategory>("familiar");
  const [formRelationship, setFormRelationship] = useState("");
  const [formBotMode, setFormBotMode] = useState<ContactBotMode>("pessoal");
  const [formBirthday, setFormBirthday] = useState("");
  const [formNotes, setFormNotes] = useState("");

  const filteredContacts = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return contacts.filter((c) => {
      if (categoryFilter === "silenciosos" && c.bot_mode !== "silencioso") return false;
      if (
        categoryFilter !== "all" &&
        categoryFilter !== "silenciosos" &&
        c.category !== categoryFilter
      ) {
        return false;
      }
      if (q) {
        const hay =
          `${c.name} ${c.nickname ?? ""} ${c.phone} ${c.relationship_label ?? ""} ${c.personal_notes ?? ""}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [contacts, searchQuery, categoryFilter]);

  function openNewContactModal() {
    setEditingId(null);
    setFormPhone("");
    setFormName("");
    setFormNickname("");
    setFormCategory("familiar");
    setFormRelationship("");
    setFormBotMode("pessoal");
    setFormBirthday("");
    setFormNotes("");
    setModalOpen(true);
  }

  function openEditModal(c: ContactRow) {
    setEditingId(c.id);
    setFormPhone(c.phone);
    setFormName(c.name);
    setFormNickname(c.nickname ?? "");
    setFormCategory((c.category as ContactCategory) || "outro");
    setFormRelationship(c.relationship_label ?? "");
    setFormBotMode((c.bot_mode as ContactBotMode) || "pessoal");
    setFormBirthday(c.birthday ?? "");
    setFormNotes(c.personal_notes ?? "");
    setModalOpen(true);
  }

  function handleSaveSettings(overrideStatus?: OwnerQuickStatus) {
    const nextStatus = overrideStatus ?? quickStatus;
    if (overrideStatus) setQuickStatus(overrideStatus);

    startTransition(async () => {
      const res = await salvarConfiguracaoPessoalAction({
        orgSlug,
        ownerDisplayName,
        cityName,
        icsCalendarUrl,
        quickStatus: nextStatus,
        quickStatusNote,
        quickStatusMinutes: nextStatus === "automatico" ? null : Number(quickMinutes) || 120,
      });
      if (!res.ok) {
        toast.error(res.error || "Não foi possível salvar.");
        return;
      }
      if (res.data?.cityName) setCityName(res.data.cityName);
      setWeather(res.data?.weather ?? null);
      toast.success(
        overrideStatus
          ? `Status atualizado: ${QUICK_STATUS_LABELS[nextStatus]}`
          : "Configurações pessoais e clima salvos!",
      );
      router.refresh();
    });
  }

  function handleSaveContact(e: React.FormEvent) {
    e.preventDefault();
    startTransition(async () => {
      const res = await salvarContatoAction({
        orgSlug,
        contactId: editingId ?? undefined,
        phone: formPhone,
        name: formName,
        nickname: formNickname,
        category: formCategory,
        relationshipLabel: formRelationship,
        botMode: formBotMode,
        birthday: formBirthday,
        personalNotes: formNotes,
      });
      if (!res.ok) {
        toast.error(res.error || "Não foi possível salvar o contato.");
        return;
      }
      toast.success("Contato salvo!");
      setModalOpen(false);
      router.refresh();
      window.location.reload();
    });
  }

  function handleInlineModeChange(contact: ContactRow, nextMode: ContactBotMode) {
    startTransition(async () => {
      const res = await salvarContatoAction({
        orgSlug,
        contactId: contact.id,
        phone: contact.phone,
        name: contact.name,
        nickname: contact.nickname ?? "",
        category: (contact.category as ContactCategory) || "outro",
        relationshipLabel: contact.relationship_label ?? "",
        botMode: nextMode,
        birthday: contact.birthday ?? "",
        personalNotes: contact.personal_notes ?? "",
      });
      if (!res.ok) {
        toast.error(res.error || "Erro ao alterar modo.");
        return;
      }
      setContacts((prev) =>
        prev.map((c) => (c.id === contact.id ? { ...c, bot_mode: nextMode } : c)),
      );
      toast.success(`Modo de ${contact.name}: ${CONTACT_BOT_MODE_LABELS[nextMode]}`);
    });
  }

  function handleDeleteContact(contact: ContactRow) {
    if (!confirm(`Remover "${contact.name}" da sua agenda de contatos?`)) return;
    startTransition(async () => {
      const res = await excluirContatoAction({ orgSlug, contactId: contact.id });
      if (!res.ok) {
        toast.error(res.error || "Erro ao excluir.");
        return;
      }
      setContacts((prev) => prev.filter((c) => c.id !== contact.id));
      toast.success("Contato removido.");
    });
  }

  function handleSyncWhatsApp() {
    startTransition(async () => {
      const res = await sincronizarContatosWhatsAppAction({ orgSlug });
      if (!res.ok) {
        toast.error(res.error || "Falha ao sincronizar contatos.");
        return;
      }
      const imported = res.data?.imported ?? 0;
      const total = res.data?.totalGateway ?? 0;
      if (imported > 0) {
        toast.success(`${imported} contato(s) novo(s) importado(s) do WhatsApp!`);
        window.location.reload();
      } else {
        toast.info(
          total > 0
            ? "Todos os contatos sincronizados do WhatsApp já estão na sua lista."
            : "Nenhum contato novo recebido do WhatsApp ainda. Você também pode importar um arquivo .vcf do celular ou CSV do Google.",
        );
      }
    });
  }

  async function handleFileSelected(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    const text = await file.text();
    startTransition(async () => {
      const res = await importarContatosArquivoAction({
        orgSlug,
        fileName: file.name,
        content: text,
      });
      if (!res.ok) {
        toast.error(res.error || "Erro ao importar arquivo.");
        return;
      }
      toast.success(
        `Importação concluída: ${res.data?.imported ?? 0} novo(s), ${res.data?.skipped ?? 0} já existente(s).`,
      );
      window.location.reload();
    });
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="space-y-1">
          <h1 className="font-semibold text-2xl tracking-tight">Contatos &amp; Modo Pessoal</h1>
          <p className="text-muted-foreground text-sm">
            Identifique familiares e amigos para a secretária conversar com carinho, informar sua
            rotina com privacidade e puxar papo sobre o clima real do dia.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <input
            ref={fileInputRef}
            type="file"
            accept=".vcf,.csv,text/vcard,text/csv"
            onChange={handleFileSelected}
            className="hidden"
          />
          <Button
            size="sm"
            variant="outline"
            disabled={isPending}
            onClick={handleSyncWhatsApp}
            className="gap-1.5 text-xs"
          >
            <RefreshCwIcon className="h-3.5 w-3.5" />
            Sincronizar do WhatsApp
          </Button>
          <Button
            size="sm"
            variant="outline"
            disabled={isPending}
            onClick={() => fileInputRef.current?.click()}
            className="gap-1.5 text-xs"
          >
            <UploadIcon className="h-3.5 w-3.5" />
            Importar .vcf / CSV
          </Button>
          <Button size="sm" onClick={openNewContactModal} className="gap-1.5 text-xs">
            <PlusIcon className="h-3.5 w-3.5" />
            Novo Contato
          </Button>
        </div>
      </div>

      {/* Cartão: Minha Rotina Agora + Clima + Google/iCloud .ics */}
      <Card className="border-border/80">
        <CardHeader className="pb-3 flex flex-row flex-wrap items-center justify-between gap-2">
          <div>
            <CardTitle className="text-base">Minha Rotina &amp; Clima do Dia</CardTitle>
            <CardDescription className="text-xs">
              Familiares veem tipo/horário do seu compromisso (sem expor clientes). Amigos veem
              apenas se você está livre ou ocupado.
            </CardDescription>
          </div>
          {weather && (
            <Badge
              variant="outline"
              className="gap-1.5 border-sky-500/30 bg-sky-500/10 text-sky-700 dark:text-sky-300"
            >
              <CloudSunIcon className="h-3.5 w-3.5" />
              {weather.city}: {weather.temperatureC}°C · {weather.conditionPt}
            </Badge>
          )}
        </CardHeader>
        <CardContent className="space-y-4">
          {/* Status Rápido de 1 Clique */}
          <div className="space-y-2">
            <Label className="text-xs text-muted-foreground">Status rápido agora:</Label>
            <div className="flex flex-wrap items-center gap-1.5">
              {OWNER_QUICK_STATUSES.map((st) => (
                <Button
                  key={st}
                  type="button"
                  size="sm"
                  disabled={!canManageSettings || isPending}
                  variant={quickStatus === st ? "default" : "outline"}
                  onClick={() => handleSaveSettings(st)}
                  className="h-7 text-xs"
                >
                  {QUICK_STATUS_LABELS[st]}
                </Button>
              ))}
            </div>
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-4 items-end">
            <div className="space-y-1">
              <Label className="text-xs">Como a IA te chama</Label>
              <Input
                value={ownerDisplayName}
                disabled={!canManageSettings || isPending}
                onChange={(e) => setOwnerDisplayName(e.target.value)}
                placeholder="Ex: Carlos"
              />
            </div>
            <div className="space-y-1">
              <Label className="text-xs">Sua cidade (clima grátis)</Label>
              <Input
                value={cityName}
                disabled={!canManageSettings || isPending}
                onChange={(e) => setCityName(e.target.value)}
                placeholder="Ex: São Paulo, SP"
              />
            </div>
            <div className="space-y-1">
              <Label className="text-xs">Observação rápida / Validade</Label>
              <div className="flex gap-1.5">
                <Input
                  value={quickStatusNote}
                  disabled={!canManageSettings || isPending}
                  onChange={(e) => setQuickStatusNote(e.target.value)}
                  placeholder="Ex: Volto às 16h"
                  className="flex-1"
                />
                <select
                  value={quickMinutes}
                  disabled={!canManageSettings || isPending}
                  onChange={(e) => setQuickMinutes(e.target.value)}
                  className="h-9 rounded-md border border-input bg-background px-2 text-xs"
                >
                  <option value="30">30m</option>
                  <option value="60">1h</option>
                  <option value="120">2h</option>
                  <option value="240">4h</option>
                </select>
              </div>
            </div>
            <div className="space-y-1">
              <Label className="text-xs">Link .ics Google / iCloud (opcional)</Label>
              <div className="flex gap-1.5">
                <Input
                  value={icsCalendarUrl}
                  disabled={!canManageSettings || isPending}
                  onChange={(e) => setIcsCalendarUrl(e.target.value)}
                  placeholder="https://calendar.google.com/...ics"
                  className="flex-1 text-xs"
                />
                {canManageSettings && (
                  <Button
                    type="button"
                    size="sm"
                    disabled={isPending}
                    onClick={() => handleSaveSettings()}
                    className="h-9 gap-1 shrink-0"
                  >
                    <SaveIcon className="h-3.5 w-3.5" />
                    Salvar
                  </Button>
                )}
              </div>
            </div>
          </div>
        </CardContent>
      </Card>

      {/* Filtros & Lista */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-1.5">
          <Button
            size="sm"
            variant={categoryFilter === "all" ? "default" : "outline"}
            onClick={() => setCategoryFilter("all")}
            className="h-8 text-xs"
          >
            Todos ({contacts.length})
          </Button>
          {(["familiar", "colega", "amigo", "cliente_vip", "cliente"] as const).map((cat) => (
            <Button
              key={cat}
              size="sm"
              variant={categoryFilter === cat ? "default" : "outline"}
              onClick={() => setCategoryFilter(cat)}
              className="h-8 text-xs"
            >
              {CONTACT_CATEGORY_LABELS[cat]} ({contacts.filter((c) => c.category === cat).length})
            </Button>
          ))}
          <Button
            size="sm"
            variant={categoryFilter === "silenciosos" ? "default" : "outline"}
            onClick={() => setCategoryFilter("silenciosos")}
            className="h-8 text-xs gap-1"
          >
            <VolumeXIcon className="h-3.5 w-3.5" />
            Silenciosos ({contacts.filter((c) => c.bot_mode === "silencioso").length})
          </Button>
        </div>

        <div className="relative w-60">
          <SearchIcon className="absolute left-2.5 top-2 h-3.5 w-3.5 text-muted-foreground" />
          <Input
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Buscar nome, apelido, telefone..."
            className="h-8 pl-8 text-xs"
          />
        </div>
      </div>

      <Card className="overflow-hidden">
        <CardContent className="p-0">
          {filteredContacts.length === 0 ? (
            <div className="py-14 text-center space-y-2">
              <ContactIcon className="h-9 w-9 text-muted-foreground/40 mx-auto" />
              <p className="font-medium text-sm">Nenhum contato neste filtro</p>
              <p className="text-xs text-muted-foreground max-w-md mx-auto">
                Cadastre seus familiares e amigos, importe seu arquivo <code>.vcf</code> do
                iPhone/Android/Mac ou sincronize direto do WhatsApp.
              </p>
            </div>
          ) : (
            <div className="divide-y divide-border/60">
              {filteredContacts.map((c) => {
                const cat = (c.category as ContactCategory) || "outro";
                const mode = (c.bot_mode as ContactBotMode) || "comercial";
                return (
                  <div key={c.id} className="flex flex-wrap items-center justify-between gap-3 p-4">
                    <div className="space-y-1 min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-medium text-sm">
                          {c.name}
                          {c.nickname ? ` (${c.nickname})` : ""}
                        </span>
                        <Badge
                          variant="outline"
                          className={`text-[10px] ${CATEGORY_BADGE_STYLE[cat] ?? ""}`}
                        >
                          {cat === "familiar" && <HeartIcon className="h-2.5 w-2.5 mr-1" />}
                          {CONTACT_CATEGORY_LABELS[cat] ?? cat}
                          {c.relationship_label ? ` · ${c.relationship_label}` : ""}
                        </Badge>
                        {c.birthday && (
                          <Badge variant="secondary" className="text-[10px] font-normal">
                            🎂 {c.birthday.slice(5).split("-").reverse().join("/")}
                          </Badge>
                        )}
                      </div>
                      <p className="font-mono text-xs text-muted-foreground">+{c.phone}</p>
                      {c.personal_notes && (
                        <p className="text-xs text-muted-foreground/90">{c.personal_notes}</p>
                      )}
                    </div>

                    <div className="flex flex-wrap items-center gap-2 shrink-0">
                      <select
                        value={mode}
                        disabled={isPending}
                        onChange={(e) =>
                          handleInlineModeChange(c, e.target.value as ContactBotMode)
                        }
                        className="h-8 rounded-md border border-input bg-background px-2 text-xs"
                      >
                        {CONTACT_BOT_MODES.map((m) => (
                          <option key={m} value={m}>
                            {CONTACT_BOT_MODE_LABELS[m]}
                          </option>
                        ))}
                      </select>

                      <Button
                        size="icon"
                        variant="ghost"
                        onClick={() => openEditModal(c)}
                        title="Editar contato"
                        className="h-8 w-8"
                      >
                        <PencilIcon className="h-3.5 w-3.5" />
                      </Button>
                      <Button
                        size="icon"
                        variant="ghost"
                        disabled={isPending}
                        onClick={() => handleDeleteContact(c)}
                        title="Remover contato"
                        className="h-8 w-8 text-muted-foreground hover:text-destructive"
                      >
                        <Trash2Icon className="h-3.5 w-3.5" />
                      </Button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </CardContent>
      </Card>

      {/* Modal Criar / Editar Contato */}
      <Dialog open={modalOpen} onOpenChange={setModalOpen}>
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle>{editingId ? "Editar Contato" : "Novo Contato Pessoal"}</DialogTitle>
            <DialogDescription>
              Defina como a secretária deve reconhecer e tratar esta pessoa no WhatsApp.
            </DialogDescription>
          </DialogHeader>

          <form onSubmit={handleSaveContact} className="space-y-4 pt-1">
            <div className="space-y-1.5">
              <Label className="text-xs">Vínculo rápido</Label>
              <div className="flex flex-wrap gap-1.5">
                {RELATIONSHIP_PRESETS.map((preset) => {
                  const selected =
                    formCategory === preset.category &&
                    formRelationship.trim().toLowerCase() ===
                      preset.relationshipLabel.toLowerCase();
                  return (
                    <Button
                      key={preset.id}
                      type="button"
                      size="sm"
                      variant={selected ? "default" : "outline"}
                      onClick={() => {
                        setFormCategory(preset.category);
                        setFormRelationship(preset.relationshipLabel);
                        if (!editingId || formBotMode === "comercial") {
                          setFormBotMode(preset.defaultBotMode);
                        }
                      }}
                      className="h-7 px-2.5 text-xs"
                    >
                      {preset.label}
                    </Button>
                  );
                })}
              </div>
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div className="space-y-1">
                <Label className="text-xs">Nome completo</Label>
                <Input
                  value={formName}
                  onChange={(e) => setFormName(e.target.value)}
                  placeholder="Ex: Maria Aparecida"
                  required
                />
              </div>
              <div className="space-y-1">
                <Label className="text-xs">Apelido carinhoso (opcional)</Label>
                <Input
                  value={formNickname}
                  onChange={(e) => setFormNickname(e.target.value)}
                  placeholder="Ex: Mãe, Amor, Zé"
                />
              </div>
              <div className="space-y-1">
                <Label className="text-xs">WhatsApp (DDD + número)</Label>
                <Input
                  value={formPhone}
                  onChange={(e) => setFormPhone(e.target.value)}
                  placeholder="Ex: 34999998888"
                  required
                />
              </div>
              <div className="space-y-1">
                <Label className="text-xs">Aniversário (opcional)</Label>
                <Input
                  type="date"
                  value={formBirthday}
                  onChange={(e) => setFormBirthday(e.target.value)}
                />
              </div>
              <div className="space-y-1">
                <Label className="text-xs">Grupo / Categoria</Label>
                <select
                  value={formCategory}
                  onChange={(e) => {
                    const nextCat = e.target.value as ContactCategory;
                    setFormCategory(nextCat);
                    if (
                      (nextCat === "familiar" || nextCat === "colega" || nextCat === "amigo") &&
                      (!editingId || formBotMode === "comercial")
                    ) {
                      setFormBotMode("pessoal");
                    } else if (!editingId) {
                      setFormBotMode("comercial");
                    }
                  }}
                  className="flex h-9 w-full rounded-md border border-input bg-background px-2 text-xs"
                >
                  {CONTACT_CATEGORIES.map((cat) => (
                    <option key={cat} value={cat}>
                      {CONTACT_CATEGORY_LABELS[cat]}
                    </option>
                  ))}
                </select>
              </div>
              <div className="space-y-1">
                <Label className="text-xs">Parentesco / Relação (opcional)</Label>
                <Input
                  value={formRelationship}
                  onChange={(e) => {
                    const val = e.target.value;
                    setFormRelationship(val);
                    const inferred = inferCategoryFromRelationshipLabel(val);
                    if (inferred) {
                      if (formCategory === "outro") setFormCategory(inferred);
                      if (!editingId || formBotMode === "comercial") {
                        setFormBotMode("pessoal");
                      }
                    }
                  }}
                  placeholder="Ex: Esposa, Irmão, Amigo"
                />
              </div>
            </div>

            <div className="space-y-1">
              <Label className="text-xs">Como a secretária deve responder esta pessoa</Label>
              <select
                value={formBotMode}
                onChange={(e) => setFormBotMode(e.target.value as ContactBotMode)}
                className="flex h-9 w-full rounded-md border border-input bg-background px-2 text-xs"
              >
                {CONTACT_BOT_MODES.map((m) => (
                  <option key={m} value={m}>
                    {CONTACT_BOT_MODE_LABELS[m]}
                  </option>
                ))}
              </select>
            </div>

            <div className="space-y-1">
              <Label className="text-xs">Anotações pessoais para a IA puxar assunto</Label>
              <Textarea
                value={formNotes}
                onChange={(e) => setFormNotes(e.target.value)}
                rows={3}
                placeholder="Ex: Gosta de conversar sobre jardinagem e família; tratar com muito carinho."
                className="text-xs"
              />
            </div>

            <div className="flex justify-end gap-2 pt-2 border-t border-border/50">
              <Button type="button" variant="outline" onClick={() => setModalOpen(false)}>
                Cancelar
              </Button>
              <Button type="submit" disabled={isPending}>
                {isPending ? "Salvando..." : "Salvar Contato"}
              </Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  );
}
