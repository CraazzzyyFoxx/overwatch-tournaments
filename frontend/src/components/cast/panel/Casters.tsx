"use client";

import { useId, useState } from "react";
import { ChevronDown } from "lucide-react";
import { useTranslations } from "next-intl";
import { Button } from "@craazzzyyfoxx/admin-kit/ui/button";
import { triggerChevronClass } from "@craazzzyyfoxx/admin-kit/ui/chevron";
import { Input } from "@craazzzyyfoxx/admin-kit/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from "@craazzzyyfoxx/admin-kit/ui/select";

import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { cn } from "@/lib/utils";
import type { CastCaster, CastCrewMember, CastState, CastUpdate } from "@/types/cast.types";

import { targetClass } from "./CastButton";
import { useCastCrew, useCastUpdate } from "./hooks";

const HINT = "text-caption text-[color:var(--aqt-fg-muted)] wrap-anywhere";
/** As many as the scene has room for, and as the server takes. */
const MAX_CASTERS = 4;
const NAME_LENGTH = 64;

type Named = CastCaster & Partial<Pick<CastCrewMember, "user_id">>;

/** Who casts, for the scene that says it: people of the community by their account, a guest by name. */
export function Casters({ state }: Readonly<{ state: CastState }>) {
  const t = useTranslations("cast.panel.casters");
  const { crew } = useCastCrew(state.workspace_id);
  const { mutate, isPending } = useCastUpdate(state.workspace_id);
  const [guest, setGuest] = useState("");
  const nameId = useId();

  // The broadcast names them for everybody and keeps the accounts to itself.
  const casters = state.casters.map(
    (caster): Named =>
      crew.find((member) => member.name === caster.name && member.avatar_url === caster.avatar_url) ?? caster
  );
  const free = crew.filter((member) => !casters.includes(member));
  const send = (next: Named[], options?: Parameters<typeof mutate>[1]) =>
    mutate(
      {
        casters: next.map(({ user_id, name }) => (user_id === undefined ? { name } : { user_id })) satisfies NonNullable<
          CastUpdate["casters"]
        >
      },
      options
    );
  const name = guest.trim();
  const full = casters.length >= MAX_CASTERS;

  return (
    <Collapsible>
      <CollapsibleTrigger asChild>
        <Button variant="outline" className={cn(targetClass, "group/trigger w-full justify-between text-left")}>
          <span className="min-w-0 wrap-anywhere">
            {t("title")}
            <span className={cn(HINT, "block font-normal")}>
              {casters.length > 0 ? casters.map((caster) => caster.name).join(", ") : t("nobody")}
            </span>
          </span>
          <ChevronDown aria-hidden className={triggerChevronClass} />
        </Button>
      </CollapsibleTrigger>
      <CollapsibleContent className="space-y-3 pt-3">
        {casters.length > 0 ? (
          <ul className="divide-y divide-[color:var(--aqt-border)]">
            {casters.map((caster, index) => (
              <li key={`${index}-${caster.name}`} className="flex items-center gap-3 py-2">
                <Avatar className="size-8">
                  <AvatarImage src={caster.avatar_url ?? undefined} alt="" />
                  <AvatarFallback>{caster.name.slice(0, 1)}</AvatarFallback>
                </Avatar>
                <p className="min-w-0 flex-1 text-body wrap-anywhere">{caster.name}</p>
                <Button
                  variant="outline"
                  className={targetClass}
                  disabled={isPending}
                  aria-label={t("removeFor", { name: caster.name })}
                  onClick={() => send(casters.filter((_, other) => other !== index))}
                >
                  {t("remove")}
                </Button>
              </li>
            ))}
          </ul>
        ) : null}
        {full ? (
          <p className={HINT}>{t("full")}</p>
        ) : (
          <>
            {free.length > 0 ? (
              <Select
                // Chosen once and added: the field itself never holds a choice.
                value=""
                disabled={isPending}
                onValueChange={(id) =>
                  send([...casters, ...free.filter(({ user_id }) => String(user_id) === id)])
                }
              >
                <SelectTrigger aria-label={t("add")} className="min-h-10 pointer-coarse:min-h-11">
                  <SelectValue placeholder={t("add")} />
                </SelectTrigger>
                <SelectContent>
                  {free.map((member) => (
                    <SelectItem key={member.user_id} value={String(member.user_id)}>
                      {member.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            ) : null}
            <form
              className="space-y-2"
              onSubmit={(event) => {
                event.preventDefault();
                if (name && !isPending) send([...casters, { name, avatar_url: null }], { onSuccess: () => setGuest("") });
              }}
            >
              <label htmlFor={nameId} className={cn(HINT, "block font-semibold")}>
                {t("guest")}
              </label>
              <div className="flex gap-2">
                <Input
                  id={nameId}
                  value={guest}
                  maxLength={NAME_LENGTH}
                  autoComplete="off"
                  className="min-h-10 min-w-0 flex-1 pointer-coarse:min-h-11"
                  onChange={(event) => setGuest(event.target.value)}
                />
                <Button type="submit" variant="outline" className={targetClass} loading={isPending} disabled={!name}>
                  {t("addGuest")}
                </Button>
              </div>
            </form>
          </>
        )}
      </CollapsibleContent>
    </Collapsible>
  );
}
