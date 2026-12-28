"use client";

import { useState } from "react";
import { useIsMutating, useQuery } from "@tanstack/react-query";
import { usePathname } from "next/navigation";
import { AlertTriangle, CheckCircle2, Clock, LogIn, UserPlus, XCircle } from "lucide-react";
import { HoverPrefetchLink } from "@/components/HoverPrefetchLink";

import { Button } from "@craazzzyyfoxx/admin-kit/ui/button";
import { Dialog, DialogContent, DialogTitle } from "@craazzzyyfoxx/admin-kit/ui/dialog";
import { getCurrentPathForAuthRedirect } from "@/lib/auth/redirect";
import { cn } from "@/lib/utils";
import { hasPlayStarted } from "@/lib/tournament/stages";
import { displayStatus } from "@/lib/tournament/status";
import { useAuthProfile } from "@/hooks/useAuthProfile";
import { useMinuteClock } from "@/hooks/useMinuteClock";
import { useViewerRegistrationNode } from "@/hooks/useViewerRegistrationNode";
import { useAuthModalStore } from "@/stores/auth-modal.store";
import registrationService from "@/services/registration.service";
import {
  isCheckInOpen,
  isSignUpOpen,
  nodesOfKind,
  registrationIntake
} from "@/lib/tournament/flow-nodes";
import { tournamentMyRegistrationQueryOptions } from "@/lib/tournament/registrations-query";
import { tournamentHref } from "@/lib/tournament/url";
import type { Tournament } from "@/types/tournament.types";

import { useTranslations } from "next-intl";
import { CheckInDialog, useCheckIn } from "@/components/registration/CheckInDialog";
import RegistrationWizard from "@/components/registration/RegistrationWizard";
import TeamRegistrationEntry from "@/components/registration/TeamRegistrationEntry";
import { tournamentQueryKeys } from "@/lib/tournament/query-keys";

import { isTournamentOverviewPath } from "./tournament-section-nav";

type Props = {
  tournament: Tournament;
  /** `sm` (the collapsed rail): every state at the rail's 32px control height. */
  size?: "default" | "sm";
  /** Acts on this registration node instead of the viewer's current one (a register card per open node). */
  registrationNodeId?: number;
};

export default function TournamentRegisterButton({
  tournament,
  size = "default",
  registrationNodeId: cardNodeId
}: Readonly<Props>) {
  const small = size === "sm";
  const workspaceId = tournament.workspace_id;
  const tournamentId = tournament.id;
  const tournamentName = tournament.name;
  const t = useTranslations();
  const { user, status: authStatus } = useAuthProfile();
  const openAuthModal = useAuthModalStore((state) => state.open);
  const isAuthenticated = authStatus === "authenticated" && user !== null;
  const [showModal, setShowModal] = useState(false);
  const submitting = useIsMutating({ mutationKey: tournamentQueryKeys.registrationSubmit(tournamentId) }) > 0;
  const viewerNode = useViewerRegistrationNode(tournament);
  const registrationNode =
    cardNodeId === undefined
      ? viewerNode
      : (nodesOfKind(tournament, "registration").find((node) => node.id === cardNodeId) ?? null);
  const registrationNodeId = registrationNode?.id ?? null;
  const pathname = usePathname() ?? "";
  const now = useMinuteClock() ?? undefined;
  const checkIn = useCheckIn(tournament, registrationNode);

  const formQuery = useQuery({
    queryKey: tournamentQueryKeys.registrationForm(workspaceId, tournamentId),
    queryFn: () => registrationService.getForm(tournamentId)
  });

  const myRegQuery = useQuery({
    ...tournamentMyRegistrationQueryOptions(tournament, registrationNode),
    enabled: isAuthenticated
  });

  const form = formQuery.data;
  const myReg = myRegQuery.data;
  const handleAuthClick = () => {
    const nextPath =
      typeof window === "undefined"
        ? tournamentHref(tournament)
        : getCurrentPathForAuthRedirect(window.location);

    openAuthModal(nextPath);
  };

  if (formQuery.isLoading) return null;
  if (!form) return null;
  // No registration node, nothing to register for.
  if (registrationNodeId == null) return null;
  // Who is asking is unknown until the profile resolves, and the server render
  // and hydration always see "idle" — with the form seeded server-side, a
  // signed-in viewer would otherwise be offered "Login to register" first, and
  // a registered one "Registration closed" before their own status. Until then
  // a guest's control keeps its place, unseen, so the header does not grow.
  const viewerKnown =
    authStatus !== "idle" &&
    authStatus !== "loading" &&
    !(isAuthenticated && myRegQuery.isLoading);

  // "Approved" would tell a player who still has to check in that they are done, and a later day checks in while an
  // earlier one is played. Overview and Participants show a card with the button itself, so the slot leaves it to them.
  if (
    myReg?.status === "approved" &&
    myReg.checked_in !== true &&
    isCheckInOpen(registrationNode, now)
  ) {
    if (
      isTournamentOverviewPath(pathname) ||
      /^\/tournaments\/[^/]+\/participants\/?$/.test(pathname)
    ) {
      return null;
    }
    return (
      <>
        <Button
          type="button"
          variant="positive"
          size={small ? "sm" : "default"}
          onClick={() => checkIn.setOpen(true)}
        >
          <CheckCircle2 aria-hidden />
          {t("registration.nextStep.checkIn.action")}
        </Button>
        <CheckInDialog checkIn={checkIn} />
      </>
    );
  }

  // The viewer's own registration, for as long as it is news: through check-in
  // and the forming of the teams, open window or not. Once the matches are on,
  // the slot belongs to what the tournament is doing.
  if (myReg && !hasPlayStarted(tournament.status, tournament.stages)) {
    const statusMap: Record<string, { icon: typeof Clock; label: string; className: string }> = {
      pending: {
        icon: Clock,
        label: t("common.pendingReview"),
        className:
          "border-[color:color-mix(in_srgb,var(--aqt-amber)_20%,transparent)] bg-[color:color-mix(in_srgb,var(--aqt-amber)_10%,transparent)] text-[color:var(--aqt-amber)]"
      },
      insufficient_data: {
        icon: AlertTriangle,
        label: t("registration.nextStep.incomplete.title"),
        className:
          "border-[color:color-mix(in_srgb,var(--aqt-amber)_20%,transparent)] bg-[color:color-mix(in_srgb,var(--aqt-amber)_10%,transparent)] text-[color:var(--aqt-amber)]"
      },
      approved: {
        icon: CheckCircle2,
        label: t("common.approved"),
        className:
          "border-[color:color-mix(in_srgb,var(--aqt-emerald)_20%,transparent)] bg-[color:color-mix(in_srgb,var(--aqt-emerald)_10%,transparent)] text-[color:var(--aqt-emerald)]"
      },
      rejected: {
        icon: XCircle,
        label: t("common.rejected"),
        className:
          "border-[color:color-mix(in_srgb,var(--aqt-rose)_20%,transparent)] bg-[color:color-mix(in_srgb,var(--aqt-rose)_10%,transparent)] text-[color:var(--aqt-rose)]"
      },
      withdrawn: {
        icon: XCircle,
        label: t("common.withdrawn"),
        className:
          "border-[color:var(--aqt-border-2)] bg-[color:var(--aqt-overlay-3)] text-[color:var(--aqt-fg-muted)]"
      }
    };
    const config = statusMap[myReg.status] ?? statusMap.pending;
    const StatusIcon = config.icon;
    return (
      <HoverPrefetchLink
        href={tournamentHref(tournament, "/participants")}
        className={cn(
          "inline-flex items-center gap-2 rounded-lg border font-medium transition-opacity hover:opacity-80",
          small ? "h-8 px-3 text-caption" : "px-4 py-2 text-sm",
          config.className
        )}
      >
        <StatusIcon className="size-4" aria-hidden />
        {config.label}
      </HoverPrefetchLink>
    );
  }

  // The form must exist (checked above) but no longer decides openness — the
  // registration node's status and sign-up window do.
  if (!isSignUpOpen(registrationNode)) {
    // Someone may still come to sign up while the tournament registers or
    // checks in. From the forming of the teams on nobody asks, and a dead box
    // would be the loudest thing in the hero.
    if (["forming", "live", "completed", "archived"].includes(displayStatus(tournament))) return null;
    return (
      // A STATE, not a control: the subtle button's box and palette, without the hover a click would need.
      <div
        className={cn(
          "inline-flex items-center gap-2 rounded-md border border-[color:var(--aqt-border-2)] bg-[color:var(--aqt-overlay-2)] font-medium text-[color:var(--aqt-fg-dim)]",
          small ? "h-8 px-3 text-caption" : "h-9 px-4 text-sm",
          !viewerKnown && "invisible"
        )}
      >
        <Clock className="size-4" aria-hidden />
        {t("registration.button.closed")}
      </div>
    );
  }

  if (!isAuthenticated || !viewerKnown) {
    return (
      <Button
        type="button"
        size={small ? "sm" : "default"}
        onClick={handleAuthClick}
        className={viewerKnown ? undefined : "invisible"}
      >
        <LogIn aria-hidden />
        {t("registration.button.loginToRegister")}
      </Button>
    );
  }

  // A team-registration tournament has ONE way in: found a team, or accept a
  // captain's invite. The solo button used to stand beside it, which let a player
  // spend their single registration row (there is one per player) on a free-agent
  // slot nobody had asked them for — and once spent, founding a team is
  // foreclosed. `TeamRegistrationEntry` hides itself for a viewer who cannot act,
  // so this renders nothing rather than a dead control.
  if (registrationIntake(tournament, registrationNode) === "team") {
    return <TeamRegistrationEntry tournament={tournament} registrationNodeId={registrationNodeId} />;
  }

  return (
    <>
      <Button type="button" size={small ? "sm" : "default"} onClick={() => setShowModal(true)}>
        <UserPlus aria-hidden />
        {nodesOfKind(tournament, "registration").length > 1
          ? t("registration.button.registerFor", { node: registrationNode?.name ?? "" })
          : t("registration.button.register")}
      </Button>
      <Dialog open={showModal} onOpenChange={(next) => setShowModal(next || submitting)}>
        <DialogContent className="max-h-[94vh] overflow-y-auto sm:max-w-2xl lg:max-w-3xl">
          <DialogTitle className="sr-only">
            {tournamentName
              ? t("registration.wizard.titleFor", { name: tournamentName })
              : t("registration.wizard.title")}
          </DialogTitle>
          <RegistrationWizard
            workspaceId={workspaceId}
            tournamentId={tournamentId}
            registrationNodeId={registrationNodeId}
            tournamentName={tournamentName}
            form={form}
            onClose={() => setShowModal(false)}
          />
        </DialogContent>
      </Dialog>
    </>
  );
}
