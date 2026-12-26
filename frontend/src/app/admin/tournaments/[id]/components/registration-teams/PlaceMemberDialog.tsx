"use client";

import { roleOf } from "@/lib/roster/role-ref";
import { useId, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useTranslations } from "next-intl";

import { PersonLabel } from "@/components/PlayerName";
import { useErrorShown } from "@craazzzyyfoxx/admin-kit/kit/request-failures";
import { Combobox, ComboboxCheck } from "@craazzzyyfoxx/admin-kit/ui/combobox";
import { EntityFormDialog } from "@craazzzyyfoxx/admin-kit/kit/EntityFormDialog";
import RosterSlotGlyph from "@/components/registration/RosterSlotGlyph";
import { Checkbox } from "@craazzzyyfoxx/admin-kit/ui/checkbox";
import { CommandGroup, CommandItem } from "@craazzzyyfoxx/admin-kit/ui/command";
import { Input } from "@craazzzyyfoxx/admin-kit/ui/input";
import { Label } from "@craazzzyyfoxx/admin-kit/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from "@craazzzyyfoxx/admin-kit/ui/select";
import { buildMyTeamRoster } from "@/components/registration/myTeam.model";
import { useSlotLabel } from "@/hooks/useSlotLabel";
import { slotCodeOrder, type RoleOntology } from "@/lib/roster/ontology";
import { tournamentQueryKeys } from "@/lib/tournament/query-keys";
import registrationTeamService from "@/services/registration-team.service";
import type { RegistrationTeam } from "@/types/registration-team.types";

import type { RegistrationTeamActions } from "./useRegistrationTeamActions";

/**
 * An organizer putting a player on someone else's roster.
 *
 * It asks for a PLAYER, not the registration id it used to demand — that field
 * could only be filled by someone reading the database, and a typo in it named
 * a different person's registration. The candidates are this tournament's free
 * agents, the same list the captain's invite picker reads, so a pick cannot be
 * refused for being on a team already.
 *
 * The handle field below it is the other case: someone this tournament has
 * never seen, who has no registration to pick.
 */
export function PlaceMemberDialog({
  tournamentId,
  workspaceId,
  team,
  ontology,
  onClose,
  actions
}: Readonly<{
  tournamentId: number;
  workspaceId: number;
  /** The tournament's own game's scoped ontology; slots are named and drawn in it. */
  ontology: RoleOntology | null;
  /** `null` closes the dialog; a team opens it on a blank form. */
  team: RegistrationTeam | null;
  onClose: () => void;
  actions: RegistrationTeamActions;
}>) {
  const t = useTranslations("registrationTeams");
  const tAdmin = useTranslations("adminTournament.registrationTeams");
  const slotLabel = useSlotLabel(ontology);
  const fieldId = useId();

  const [registrationId, setRegistrationId] = useState<number | null>(null);
  const [handle, setHandle] = useState("");
  const [search, setSearch] = useState("");
  const [open, setOpen] = useState(false);
  const [pickedSlot, setSlot] = useState<string>("");
  // The slots of THIS team's roster shape, in the game's own order; the first is the default.
  const slotOptions = team ? buildMyTeamRoster(team, slotCodeOrder(ontology)).benchSlots : [];
  const slot = slotOptions.includes(pickedSlot) ? pickedSlot : (slotOptions[0] ?? "");
  const [substitute, setSubstitute] = useState(false);

  // A different team is being filled, so the last one's answers are not this
  // one's. Synced during render, not in an effect: an effect would show one
  // render of the previous roster's pick against the new team's name.
  const [target, setTarget] = useState(team);
  if (target !== team) {
    setTarget(team);
    setRegistrationId(null);
    setHandle("");
    setSearch("");
    setSlot("");
    setSubstitute(false);
  }

  // Free agents are the registrants of the node this team's members are entries of.
  const nodeId = team?.registration_node_id ?? 0;
  const freeAgentsQuery = useQuery({
    queryKey: tournamentQueryKeys.registrationFreeAgents(workspaceId, tournamentId, nodeId),
    queryFn: () => registrationTeamService.listFreeAgents(tournamentId, nodeId),
    enabled: team != null
  });
  useErrorShown(freeAgentsQuery.error);

  const selectedAgent = freeAgentsQuery.data?.items.find(
    (agent) => agent.registration_id === registrationId
  );

  return (
    <EntityFormDialog
      open={team != null}
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
      title={tAdmin("dialogTitle", { action: t("admin.place"), team: team?.name ?? "" })}
      description={t("admin.placeHint")}
      submitLabel={t("admin.place")}
      isSubmitting={actions.isPlacing}
      errorMessage={actions.actionError ?? undefined}
      guardNavigation={false}
      onSubmit={() => {
        if (!team) return;
        if (registrationId != null) {
          actions.placeMember({
            teamId: team.id,
            registrationId,
            slot_code: slot,
            is_substitute: substitute
          });
          return;
        }
        const tag = handle.trim();
        if (!tag) return;
        actions.attachMember({
          teamId: team.id,
          handle: tag,
          slot_code: slot,
          is_substitute: substitute
        });
      }}
    >
      <div className="grid gap-1.5">
        <Label htmlFor={fieldId}>{t("invite.accountLabel")}</Label>
        <Combobox
          id={fieldId}
          open={open}
          onOpenChange={setOpen}
          label={selectedAgent ? selectedAgent.display.name + (selectedAgent.display.tag ?? "") : undefined}
          placeholder={t("admin.placePlayerPick")}
          disabled={actions.isPlacing}
          searchValue={search}
          onSearchValueChange={setSearch}
          searchPlaceholder={t("picker.search")}
          emptyMessage={freeAgentsQuery.isError ? t("picker.loadError") : t("picker.empty")}
          clear={
            registrationId != null
              ? {
                  label: t("picker.clear"),
                  value: "clear-selected-player",
                  onSelect: () => {
                    setRegistrationId(null);
                    setOpen(false);
                  }
                }
              : undefined
          }
        >
          <CommandGroup>
            {(freeAgentsQuery.data?.items ?? []).map((agent) => (
              <CommandItem
                key={agent.registration_id}
                value={[agent.display.name + (agent.display.tag ?? ""), agent.primary_handle, agent.display.canonical]
                  .filter(Boolean)
                  .join(" ")}
                onSelect={() => {
                  setRegistrationId(agent.registration_id);
                  setOpen(false);
                }}
              >
                <PersonLabel display={agent.display} showCanonical />
                {/* The roles the player registered for, as glyphs: the
                    organizer is filling one specific slot. */}
                <span className="ml-auto flex items-center gap-1">
                  {agent.roles.map((role) => (
                    <RosterSlotGlyph key={`${role.dimension}:${role.role}`} code={roleOf(role)} size={14} />
                  ))}
                </span>
                <ComboboxCheck selected={agent.registration_id === registrationId} />
              </CommandItem>
            ))}
          </CommandGroup>
        </Combobox>
      </div>
      <div className="grid gap-1.5">
        <Label htmlFor={`${fieldId}-tag`}>{t("admin.placeBattleTag")}</Label>
        <Input
          id={`${fieldId}-tag`}
          value={handle}
          disabled={actions.isPlacing || registrationId != null}
          onChange={(event) => setHandle(event.target.value)}
        />
      </div>
      <div className="grid gap-1.5">
        <Label htmlFor={`${fieldId}-slot`}>{t("invite.slotLabel")}</Label>
        <Select value={slot} onValueChange={setSlot}>
          <SelectTrigger id={`${fieldId}-slot`} className="w-full">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {slotOptions.map((code) => (
              <SelectItem key={code} value={code}>
                <span className="flex items-center gap-1.5">
                  <RosterSlotGlyph code={code} ontology={ontology} size={14} decorative />
                  {slotLabel(code)}
                </span>
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
      <Label className="flex items-center gap-2 text-sm font-normal">
        <Checkbox
          checked={substitute}
          onCheckedChange={(checked) => setSubstitute(checked === true)}
        />
        {t("member.substitute")}
      </Label>
    </EntityFormDialog>
  );
}
