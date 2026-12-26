"use client";

import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { usePathname, useSearchParams } from "next/navigation";
import { EyeOff, LayoutGrid, Table2 } from "lucide-react";
import { useTranslations } from "next-intl";

import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle
} from "@craazzzyyfoxx/admin-kit/ui/alert-dialog";
import { ConfirmDialog } from "@craazzzyyfoxx/admin-kit/kit/ConfirmDialog";
import { Alert } from "@/components/ui/alert";
import { Button } from "@craazzzyyfoxx/admin-kit/ui/button";
import { Eyebrow } from "@craazzzyyfoxx/admin-kit/ui/eyebrow";
import { FilterChip } from "@craazzzyyfoxx/admin-kit/ui/filter-chip";
import { SearchField } from "@craazzzyyfoxx/admin-kit/ui/search-field";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from "@craazzzyyfoxx/admin-kit/ui/select";
import { getApiErrorMessage } from "@/lib/api/error";
import { formatAdmissionRefusal } from "@/lib/registration/admission";
import { localizedStatusMeta } from "@/lib/registration/balancer-statuses";
import { isCheckInOpen, registrationIntake, registrationNodeConfig } from "@/lib/tournament/flow-nodes";
import { tournamentQueryKeys } from "@/lib/tournament/query-keys";
import {
  tournamentMyRegistrationQueryOptions,
  tournamentRegistrationsQueryOptions
} from "@/lib/tournament/registrations-query";
import { useAuthProfile } from "@/hooks/useAuthProfile";
import { useDivisionGrid } from "@/hooks/useCurrentWorkspace";
import { useDisciplineMetadata } from "@/hooks/useDisciplineMetadata";
import { usePermissions } from "@/hooks/usePermissions";
import { useViewerRegistrationNode } from "@/hooks/useViewerRegistrationNode";
import registrationService from "@/services/registration.service";
import CheckInSubscriptionProof from "@/components/registration/CheckInSubscriptionProof";
import MyTeamSection from "@/components/registration/MyTeamSection";
import MyInviteOffers from "@/components/registration/MyInviteOffers";
import RegistrationTeamsList from "@/components/registration/RegistrationTeamsList";
import type { Tournament } from "@/types/tournament.types";
import type { Registration, RegistrationStatus } from "@/types/registration.types";

import ColumnPicker from "./ColumnPicker";
import { buildParticipantColumns } from "./participantsColumns";
import { useHeroesMap } from "./useHeroesMap";
import ParticipantsPool, { poolDivisionOptions } from "./ParticipantsPool";
import { RegistrationSummary } from "./RegistrationSummary";
import {
  PARTICIPANT_SEARCH_MAX_LENGTH,
  claimCheckInPrompt,
  isMandatoryParticipantColumnId,
  parseStoredParticipantColumnIds,
  participantColumnsStorageKey,
  participantDefaultColumnIds,
  participantResultsScrollTarget,
  participantResultsTransitionSignature,
  readParticipantUrlState,
  shouldScrollParticipantResults,
  subscribeParticipantColumnsStorage,
  updateParticipantUrlState,
  writeStoredParticipantColumnIds,
  type ParticipantUrlUpdate,
  type ParticipantView
} from "./participants-url-state";
import { useParticipantSearchInput } from "./useParticipantSearchInput";
import VirtualParticipantsList from "./VirtualParticipantsList";
import { TournamentParticipantsSkeleton } from "../../_components/TournamentSkeletons";
import { SectionToolbar } from "../../_components/SectionToolbar";
import { TournamentPageState } from "../../_components/TournamentPageState";
import { ViewSegment } from "../../_components/ViewSegment";
import { MyRegistrationCard } from "./MyRegistrationCard";
import {
  ADMIN_ONLY_COLUMN_IDS,
  hasPoolFormation,
  STATUS_FILTER_META,
  STATUS_FILTER_ORDER,
  type StatusFilter
} from "../participants.model";

/** One identity, so the memos over the list hold while it is empty. */
const NO_REGISTRATIONS: Registration[] = [];

function TournamentParticipantsView({ tournament }: Readonly<{ tournament: Tournament }>) {
  const t = useTranslations();
  const tStatus = useTranslations("registrationOrganizer");
  const { user, status: authStatus } = useAuthProfile();
  const queryClient = useQueryClient();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const searchParamsString = searchParams.toString();
  const resultsHeadingRef = useRef<HTMLDivElement>(null);
  const previousResultsSignatureRef = useRef<string | null>(null);
  const [isWithdrawDialogOpen, setIsWithdrawDialogOpen] = useState(false);
  const [isCheckInDialogOpen, setIsCheckInDialogOpen] = useState(false);
  const [expandedIds, setExpandedIds] = useState<Set<number>>(new Set());

  // Stable identity: the row list is memoized, and a fresh callback per render
  // would invalidate it on every parent update.
  const toggleExpanded = useCallback((registrationId: number) => {
    setExpandedIds((current) => {
      const next = new Set(current);
      if (next.has(registrationId)) {
        next.delete(registrationId);
      } else {
        next.add(registrationId);
      }
      return next;
    });
  }, []);

  const isAuthenticated = authStatus === "authenticated" && user !== null;

  const registrationNode = useViewerRegistrationNode(tournament);
  const registrationNodeId = registrationNode?.id ?? null;
  const requireSubscription = registrationNodeConfig(registrationNode).require_subscription;

  const myRegQuery = useQuery({
    ...tournamentMyRegistrationQueryOptions(tournament, registrationNode),
    enabled: isAuthenticated
  });

  const listQuery = useQuery(tournamentRegistrationsQueryOptions(tournament, registrationNode));

  const formQuery = useQuery({
    queryKey: tournamentQueryKeys.registrationForm(tournament.workspace_id, tournament.id),
    queryFn: () => registrationService.getForm(tournament.id)
  });

  const withdrawMutation = useMutation({
    meta: { errorTitle: t("common.withdrawFailed") },
    mutationFn: () => registrationService.withdrawMyRegistration(tournament.id, registrationNodeId!),
    onSuccess: async () => {
      setIsWithdrawDialogOpen(false);
      await Promise.all([
        queryClient.invalidateQueries({
          queryKey: tournamentQueryKeys.registration(tournament.workspace_id, tournament.id)
        }),
        queryClient.invalidateQueries({
          queryKey: tournamentQueryKeys.registrationsList(tournament.workspace_id, tournament.id)
        }),
        queryClient.invalidateQueries({
          queryKey: tournamentQueryKeys.registrationForm(tournament.workspace_id, tournament.id)
        })
      ]);
    }
  });

  const checkInMutation = useMutation({
    // Said in the check-in dialog.
    meta: { suppressErrorToast: true },
    mutationFn: () => registrationService.checkInMyRegistration(tournament.id, registrationNodeId!),
    onSuccess: (updated) => {
      setIsCheckInDialogOpen(false);
      // The response IS the updated registration: write it into the cache
      // instead of refetching. The list refetch is fire-and-forget — our own
      // commit just invalidated the gateway entry, so awaiting it kept the
      // button spinning through the post-invalidation rebuild (and the WS
      // structure_changed event refreshes the list anyway).
      queryClient.setQueryData(
        tournamentQueryKeys.registration(tournament.workspace_id, tournament.id, registrationNodeId ?? 0),
        updated
      );
      void queryClient.invalidateQueries({
        queryKey: tournamentQueryKeys.registrationsList(tournament.workspace_id, tournament.id)
      });
    }
  });

  const registrationList = listQuery.data ?? null;
  // Empty by construction when the organizer hid the list: the server ships no
  // rows, so every filter, column and view below has nothing to operate on and
  // the summary card replaces them.
  const registrations = registrationList?.registrations ?? NO_REGISTRATIONS;
  const listHidden = registrationList?.hidden === true;
  // Only for a viewer this render knows is signed in. The shell fetches the
  // same entry as soon as the profile resolves — often before this tab
  // hydrates — but hydration still sees the server's "idle" profile, and the
  // server never has the entry: reading it from the cache regardless rendered
  // a card the server HTML lacks, and the hydration mismatch threw the tab away.
  const myRegistration = isAuthenticated ? myRegQuery.data : undefined;
  const form = formQuery.data ?? null;
  const canCheckIn =
    Boolean(myRegistration) &&
    myRegistration?.status === "approved" &&
    myRegistration.checked_in !== true &&
    isCheckInOpen(registrationNode);

  // The check-in window is open and this player still has to confirm: open the
  // dialog for them rather than trusting they will find the button. `claimCheckInPrompt`
  // makes it once per tournament per browser.
  /* eslint-disable react-hooks/set-state-in-effect -- The claim is a localStorage write (an external system), so it cannot run during render, and the dialog opens only for the render that won it. */
  useEffect(() => {
    if (!canCheckIn) return;
    if (!claimCheckInPrompt(window.localStorage, tournament.id)) return;
    setIsCheckInDialogOpen(true);
  }, [canCheckIn, tournament.id]);
  /* eslint-enable react-hooks/set-state-in-effect */

  const divisionGrid = useDivisionGrid(tournament.discipline);
  // The owner game's metadata: its identity provider names the roster's identity columns, its
  // ontology names and draws every role.
  const ownerMetadata = useDisciplineMetadata(tournament.workspace_id, tournament.discipline);
  const ontology = ownerMetadata.data ?? null;
  const identityProvider = ownerMetadata.data?.discipline.identity_provider ?? null;
  const [needsHeroes, setNeedsHeroes] = useState(false);
  const heroesMap = useHeroesMap(tournament.discipline, { enabled: needsHeroes });

  // A team column is blank on every row of a solo tournament, so the roster data
  // is what decides whether it belongs in the default set — `RegistrationForm`
  // carries no team-registration flag.
  const hasTeams = useMemo(() => registrations.some((reg) => reg.team != null), [registrations]);

  // Dynamic columns. Built once; the organizer-only columns are dropped from
  // the ROSTER config here, which is the single place the table, the search and
  // the column picker all read — a per-cell blank would still leak the column
  // heading and the filter. The card gets the unfiltered model: those columns
  // are the reader's own answers there.
  const { canAccessPermission } = usePermissions();
  const canReadOrganizerColumns = canAccessPermission("registration.read", tournament.workspace_id);
  const builtColumns = useMemo(
    () =>
      buildParticipantColumns(
        form,
        t,
        { discipline: tournament.discipline, identityProvider, ontology },
        divisionGrid,
        heroesMap,
        hasTeams,
        requireSubscription
      ),
    [form, t, tournament.discipline, identityProvider, ontology, divisionGrid, heroesMap, hasTeams, requireSubscription]
  );
  const allColumns = useMemo(
    () =>
      canReadOrganizerColumns
        ? builtColumns
        : builtColumns.filter((column) => !ADMIN_ONLY_COLUMN_IDS[column.id]),
    [builtColumns, canReadOrganizerColumns]
  );

  // Status counts + chips present in the data.
  const statusCounts = useMemo(() => {
    const counts: Partial<Record<RegistrationStatus, number>> = {};
    for (const reg of registrations) {
      counts[reg.status] = (counts[reg.status] ?? 0) + 1;
    }
    return counts;
  }, [registrations]);

  const presentStatuses = useMemo(() => {
    // Collect all unique statuses actually present in registrations
    const uniqueStatuses = Array.from(new Set(registrations.map((r) => r.status)));

    // Sort them so that built-in ones in STATUS_FILTER_ORDER come first, and any others (custom) come after
    return uniqueStatuses.sort((a, b) => {
      const idxA = STATUS_FILTER_ORDER.indexOf(a);
      const idxB = STATUS_FILTER_ORDER.indexOf(b);

      if (idxA !== -1 && idxB !== -1) {
        return idxA - idxB;
      }
      if (idxA !== -1) return -1;
      if (idxB !== -1) return 1;

      // Both are custom, sort alphabetically
      return a.localeCompare(b);
    });
  }, [registrations]);
  const allowedStatuses = useMemo(
    () => Array.from(new Set([...STATUS_FILTER_ORDER, ...presentStatuses])),
    [presentStatuses]
  );

  const statusMetaMap = useMemo(() => {
    const map: Record<string, { name: string; dot: string }> = {};
    for (const reg of registrations) {
      if (!map[reg.status]) {
        // Resolve name: prefer the status's own, fallback to humanized value
        let name = reg.status_meta ? localizedStatusMeta(reg.status_meta, tStatus).name : reg.status;
        if (name === reg.status) {
          name = name.charAt(0).toUpperCase() + name.slice(1).replace(/_/g, " ");
        }

        // Resolve dot color: prefer status_meta.icon_color, fallback to STATUS_FILTER_META, fallback to gray
        let dot = reg.status_meta?.icon_color ?? "";
        if (!dot) {
          dot = STATUS_FILTER_META[reg.status as RegistrationStatus]?.dot ?? "var(--aqt-fg-dim)";
        }

        map[reg.status] = { name, dot };
      }
    }
    return map;
  }, [registrations, tStatus]);

  const defaultColumnIds = useMemo(() => participantDefaultColumnIds(allColumns), [allColumns]);
  // Optional column ids persisted per tournament. localStorage is an external
  // store: the raw entry is read via useSyncExternalStore (server snapshot is
  // null, so SSR/hydration never touches it) and writers notify subscribers.
  const storedColumnsRaw = useSyncExternalStore(
    subscribeParticipantColumnsStorage,
    () => {
      try {
        return window.localStorage.getItem(participantColumnsStorageKey(tournament.id));
      } catch {
        return null;
      }
    },
    () => null
  );
  const storedColumnIds = useMemo(
    () => parseStoredParticipantColumnIds(storedColumnsRaw),
    [storedColumnsRaw]
  );
  const persistColumns = useCallback(
    (visibleIds: readonly string[]) => {
      writeStoredParticipantColumnIds(
        typeof window === "undefined" ? null : window.localStorage,
        tournament.id,
        visibleIds,
        defaultColumnIds
      );
    },
    [defaultColumnIds, tournament.id]
  );
  const [activeSearchParams, setActiveSearchParams] = useState(searchParamsString);
  // A new URL from the router (Back/Forward, a link) replaces the local one.
  // Adjusted during render, so the previous filters are never painted first.
  const [syncedSearchParams, setSyncedSearchParams] = useState(searchParamsString);
  if (searchParamsString !== syncedSearchParams) {
    setSyncedSearchParams(searchParamsString);
    setActiveSearchParams(searchParamsString);
  }

  // The table is the default everywhere: it answers "is my registration in and
  // what is its state" for every reader, which is what the section is opened
  // for. The by-role pool is the second read, offered only where a pool exists
  // (balancer/draft) — team registration has no pool to show.
  const hasPoolView = hasPoolFormation(tournament);
  const defaultView: ParticipantView = "table";

  const participantUrl = useMemo(
    () =>
      readParticipantUrlState(
        new URLSearchParams(activeSearchParams),
        allowedStatuses,
        allColumns,
        storedColumnIds,
        defaultView
      ),
    [activeSearchParams, allColumns, allowedStatuses, defaultView, storedColumnIds]
  );
  const latestParamsRef = useRef(searchParamsString);
  const searchQuery = participantUrl.state.search;
  const statusFilter = participantUrl.state.status as StatusFilter;
  const divisionFilter = participantUrl.state.division;
  // `view=pool` in the URL of a team-registration tournament means nothing:
  // that roster has no pool to show.
  const view: ParticipantView = hasPoolView ? participantUrl.state.view : "table";
  const displayedStatuses = useMemo(
    () =>
      statusFilter !== "all" && !presentStatuses.includes(statusFilter)
        ? [...presentStatuses, statusFilter]
        : presentStatuses,
    [presentStatuses, statusFilter]
  );
  const visibleColumnIds = participantUrl.state.visibleColumnIds;
  const visibleColumnIdSet = useMemo(() => new Set(visibleColumnIds), [visibleColumnIds]);
  const visibleColumns = useMemo(
    () => allColumns.filter((column) => visibleColumnIdSet.has(column.id)),
    [allColumns, visibleColumnIdSet]
  );
  const visibility = useMemo(
    () =>
      Object.fromEntries(
        allColumns.map((column) => [column.id, visibleColumnIdSet.has(column.id)])
      ),
    [allColumns, visibleColumnIdSet]
  );

  // The hero catalogue backs the top_heroes cells, every pool row and the
  // reader's own card, so its request stays unsent while none is on screen.
  // Latched on: toggling the column off must not discard a catalogue the user
  // can re-reveal in one click.
  const cardShowsHeroes =
    myRegistration != null && builtColumns.some((column) => column.id === "top_heroes");
  if (!needsHeroes && (view === "pool" || visibleColumnIdSet.has("top_heroes") || cardShowsHeroes)) {
    setNeedsHeroes(true);
  }

  useEffect(() => {
    latestParamsRef.current = searchParamsString;
  }, [searchParamsString]);

  const navigateParticipantUrl = useCallback(
    (update: ParticipantUrlUpdate) => {
      const result = updateParticipantUrlState(
        new URLSearchParams(latestParamsRef.current),
        update
      );
      const query = result.params.toString();
      const href = query ? `${pathname}?${query}` : pathname;
      latestParamsRef.current = query;
      setActiveSearchParams(query);
      if (typeof window !== "undefined") {
        if (result.history === "replace") {
          window.history.replaceState(null, "", href);
        } else {
          window.history.pushState(null, "", href);
        }
      }
    },
    [pathname]
  );
  const commitSearch = useCallback(
    (value: string) => navigateParticipantUrl({ type: "search", value }),
    [navigateParticipantUrl]
  );
  const { inputRef: participantSearchInputRef, onChange: handleParticipantSearchChange } =
    useParticipantSearchInput({
      canonicalSearch: searchQuery,
      canonicalUrl: searchParamsString,
      onCommit: commitSearch
    });

  /* eslint-disable react-hooks/set-state-in-effect -- The normalized URL is written to browser history (an external system) once the data it depends on has loaded; the state mirrors exactly what was written, as `navigateParticipantUrl` does. */
  useEffect(() => {
    if (!listQuery.isFetched || !formQuery.isFetched || !participantUrl.needsNormalization) {
      return;
    }
    const query = participantUrl.params.toString();
    const href = query ? `${pathname}?${query}` : pathname;
    latestParamsRef.current = query;
    setActiveSearchParams(query);
    if (typeof window !== "undefined") {
      window.history.replaceState(null, "", href);
    }
  }, [
    formQuery.isFetched,
    listQuery.isFetched,
    participantUrl.needsNormalization,
    participantUrl.params,
    pathname
  ]);
  /* eslint-enable react-hooks/set-state-in-effect */

  const toggleColumn = useCallback(
    (columnId: string) => {
      if (isMandatoryParticipantColumnId(columnId)) return;
      const nextIds = visibleColumnIdSet.has(columnId)
        ? visibleColumnIds.filter((id) => id !== columnId)
        : allColumns
            .filter((column) => column.id === columnId || visibleColumnIdSet.has(column.id))
            .map((column) => column.id);
      persistColumns(nextIds);
      navigateParticipantUrl({
        type: "columns",
        value: nextIds,
        defaultValue: defaultColumnIds
      });
    },
    [
      allColumns,
      defaultColumnIds,
      navigateParticipantUrl,
      persistColumns,
      visibleColumnIdSet,
      visibleColumnIds
    ]
  );
  const resetToDefaults = useCallback(() => {
    persistColumns(defaultColumnIds);
    navigateParticipantUrl({
      type: "columns",
      value: defaultColumnIds,
      defaultValue: defaultColumnIds
    });
  }, [defaultColumnIds, navigateParticipantUrl, persistColumns]);

  // Status filter + dynamic search across all searchable columns.
  const filtered = useMemo(() => {
    const byStatus =
      statusFilter === "all"
        ? registrations
        : registrations.filter((r) => r.status === statusFilter);

    if (!searchQuery.trim()) return byStatus;
    const q = searchQuery.trim().toLowerCase();
    return byStatus.filter((r) =>
      visibleColumns.some((col) => {
        if (!col.searchValue) return false;
        const val = col.searchValue(r);
        return val?.toLowerCase().includes(q) ?? false;
      })
    );
  }, [registrations, searchQuery, statusFilter, visibleColumns]);

  const resultsSignature = useMemo(
    () =>
      participantResultsTransitionSignature({
        search: searchQuery,
        status: statusFilter,
        division: divisionFilter,
        visibleColumnIds
      }),
    [divisionFilter, searchQuery, statusFilter, visibleColumnIds]
  );
  useEffect(() => {
    if (previousResultsSignatureRef.current === null) {
      previousResultsSignatureRef.current = resultsSignature;
      return;
    }
    if (previousResultsSignatureRef.current === resultsSignature) return;
    previousResultsSignatureRef.current = resultsSignature;

    const frame = window.requestAnimationFrame(() => {
      const heading = resultsHeadingRef.current;
      if (!heading) return;
      const headingDocumentTop = heading.getBoundingClientRect().top + window.scrollY;
      const stickyOffset = 112;
      if (
        shouldScrollParticipantResults({
          scrollY: window.scrollY,
          headingDocumentTop,
          stickyOffset
        })
      ) {
        window.scrollTo({
          top: participantResultsScrollTarget(headingDocumentTop, stickyOffset),
          behavior: "auto"
        });
      }
    });

    return () => window.cancelAnimationFrame(frame);
  }, [resultsSignature]);

  const trueEmpty = listQuery.data !== undefined && registrations.length === 0;
  const filteredEmpty = !trueEmpty && filtered.length === 0;
  const divisionOptions = useMemo(
    () => (view === "pool" ? poolDivisionOptions(registrations, divisionGrid) : []),
    [divisionGrid, registrations, view]
  );

  if (listQuery.isPending && listQuery.data === undefined) {
    return <TournamentParticipantsSkeleton />;
  }

  if (listQuery.isError && listQuery.data === undefined) {
    return <TournamentPageState state="initial-error" error={listQuery.error} onRetry={() => void listQuery.refetch()} />;
  }

  return (
    <div className="space-y-5" data-participant-layout="true">
      {/* My registration status */}
      {myRegistration && (
        <MyRegistrationCard
          registration={myRegistration}
          canCheckIn={canCheckIn}
          onCheckIn={() => setIsCheckInDialogOpen(true)}
          onWithdraw={() => setIsWithdrawDialogOpen(true)}
          isCheckingIn={checkInMutation.isPending}
          isWithdrawing={withdrawMutation.isPending}
          tournament={tournament}
          form={form}
          columns={builtColumns}
        />
      )}

      {/* Team registration lives here rather than behind its own tab. A dedicated
          tab put three sections in one conceptual space (`Teams`, `Participants`,
          `Registered teams`) and duplicated the `Teams` tab outright once the
          organizer exported — both then listed the same teams.

          Both components self-gate and render nothing when they have nothing to
          say, so a solo tournament pays no vertical space. */}
      {registrationIntake(tournament, registrationNode) === "team" && (
        <>
          <MyInviteOffers tournament={tournament} />
          <MyTeamSection tournament={tournament} />
          <RegistrationTeamsList tournament={tournament} />
        </>
      )}

      <AlertDialog
        open={isCheckInDialogOpen}
        onOpenChange={(open) => {
          if (checkInMutation.isPending) return;
          setIsCheckInDialogOpen(open);
          // A stale refusal from the previous attempt must not greet the next one:
          // the whole point of the phrase field is that the answer changes.
          if (!open) checkInMutation.reset();
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t("common.confirmCheckIn")}</AlertDialogTitle>
            <AlertDialogDescription>{t("common.checkInDesc")}</AlertDialogDescription>
          </AlertDialogHeader>
          {/* The subscription requirement is enforced by THIS action, so the last
              manual proof it accepts — the phrase from a subscriber-only post —
              belongs here and nowhere else. */}
          <CheckInSubscriptionProof
            tournamentId={tournament.id}
            requirement={form?.subscription_requirement_json}
            registrationNodeId={registrationNodeId}
            active={isCheckInDialogOpen && requireSubscription}
          />
          {checkInMutation.isError && (
            <p role="alert" className="text-sm text-[color:var(--aqt-rose)]">
              {formatAdmissionRefusal(t, checkInMutation.error) ??
                getApiErrorMessage(checkInMutation.error, t("common.checkInFailed"))}
            </p>
          )}
          <AlertDialogFooter>
            <AlertDialogCancel disabled={checkInMutation.isPending}>
              {t("common.cancel")}
            </AlertDialogCancel>
            <AlertDialogAction
              onClick={(event) => {
                event.preventDefault();
                checkInMutation.mutate();
              }}
              disabled={checkInMutation.isPending}
              variant="positive"
            >
              {checkInMutation.isPending ? t("common.checkingIn") : t("common.checkIn")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <ConfirmDialog
        open={isWithdrawDialogOpen}
        onOpenChange={setIsWithdrawDialogOpen}
        intent={{
          title: t("common.withdrawReg"),
          description: t("common.withdrawDesc"),
          confirmLabel: withdrawMutation.isPending
            ? t("common.withdrawing")
            : t("common.confirmWithdraw"),
          tone: "danger"
        }}
        pending={withdrawMutation.isPending}
        onConfirm={() => withdrawMutation.mutate()}
      />

      {!listHidden && view === "table" && (
        <p aria-atomic="true" aria-live="polite" className="sr-only">
          {t("tournamentDetail.participants.resultCount", { count: filtered.length })}
        </p>
      )}

      {/* One toolbar for both views: the status chips lead, the search,
          division and columns follow, and the view switch stays at the far end
          in either view. Below `sm` every control is 40px: the 32px toolbar
          row is under the touch minimum. */}
      {!listHidden && !trueEmpty && (
        <SectionToolbar
          ref={resultsHeadingRef}
          label={t("common.filters")}
          end={
            <>
              <SearchField
                label={
                  view === "pool"
                    ? t("tournamentDetail.participantsPool.searchLabel")
                    : t("common.searchParticipants")
                }
                defaultValue={searchQuery}
                maxLength={PARTICIPANT_SEARCH_MAX_LENGTH}
                onChange={handleParticipantSearchChange}
                placeholder={
                  view === "pool"
                    ? t("tournamentDetail.participantsPool.searchLabel")
                    : t("common.searchParticipants")
                }
                ref={participantSearchInputRef}
                className="max-sm:h-10"
                containerClassName="min-w-0 flex-1 sm:min-w-[200px] sm:max-w-[300px]"
              />
              {view === "pool" && divisionOptions.length > 0 && (
                <Select
                  value={divisionFilter === null ? "all" : String(divisionFilter)}
                  onValueChange={(value) =>
                    navigateParticipantUrl({
                      type: "division",
                      value: value === "all" ? null : Number(value)
                    })
                  }
                >
                  <SelectTrigger
                    aria-label={t("tournamentDetail.participantsPool.divisionFilterLabel")}
                    size="sm"
                    className="w-[10.5rem] max-sm:h-10"
                  >
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="all">
                      {t("tournamentDetail.participantsPool.allDivisions")}
                    </SelectItem>
                    {divisionOptions.map((division) => (
                      <SelectItem key={division} value={String(division)}>
                        {t("tournamentDetail.participantsPool.divisionOption", { division })}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              )}
              {view === "table" && (
                <ColumnPicker
                  columns={allColumns}
                  visibility={visibility}
                  onToggle={toggleColumn}
                  onReset={resetToDefaults}
                />
              )}
            </>
          }
          view={
            hasPoolView ? (
              <ViewSegment<ParticipantView>
                param="view"
                defaultValue={defaultView}
                label={t("tournamentDetail.participantsPool.viewLabel")}
                options={[
                  {
                    value: "table",
                    label: <Table2 aria-hidden width={14} height={14} />,
                    ariaLabel: t("tournamentDetail.participantsPool.view.table")
                  },
                  {
                    value: "pool",
                    label: <LayoutGrid aria-hidden width={14} height={14} />,
                    ariaLabel: t("tournamentDetail.participantsPool.view.pool")
                  }
                ]}
              />
            ) : undefined
          }
        >
          {view === "table" && (
            <>
              <FilterChip
                active={statusFilter === "all"}
                className="max-sm:h-10"
                count={registrations.length}
                onClick={() => navigateParticipantUrl({ type: "status", value: "all" })}
              >
                {t("common.all")}
              </FilterChip>
              {displayedStatuses.map((status) => {
                const meta = statusMetaMap[status];
                return (
                  <FilterChip
                    key={status}
                    active={statusFilter === status}
                    className="max-sm:h-10"
                    count={statusCounts[status] ?? 0}
                    dotColor={meta?.dot ?? "var(--aqt-fg-dim)"}
                    onClick={() =>
                      navigateParticipantUrl({
                        type: "status",
                        value: statusFilter === status ? "all" : status
                      })
                    }
                  >
                    {meta?.name ?? status}
                  </FilterChip>
                );
              })}
            </>
          )}
        </SectionToolbar>
      )}

      {/* Participants list — or, when the organizer hid it, the only thing the
          server sent: how many registered and how that field splits by role. */}
      {listHidden ? (
        <section
          aria-label={t("tournamentDetail.participants.hidden.title")}
          className="relative overflow-hidden rounded-xl border border-[color:var(--aqt-border)] bg-[color:var(--aqt-overlay-1)] p-4 shadow-md backdrop-blur-md sm:p-5"
        >
          <Eyebrow as="div" tone="dim" className="mb-3 flex items-center gap-1.5">
            <EyeOff aria-hidden className="size-3.5" />
            {t("tournamentDetail.participants.hidden.title")}
          </Eyebrow>
          <RegistrationSummary
            workspaceId={tournament.workspace_id}
            discipline={tournament.discipline}
            total={registrationList?.total ?? 0}
            roleCounts={registrationList?.role_counts ?? {}}
            maxParticipants={registrationList?.max_participants}
          />
          <p className="mt-3 text-caption text-[color:var(--aqt-fg-faint)]">
            {t("tournamentDetail.participants.hidden.description")}
          </p>
        </section>
      ) : view === "pool" ? (
        <ParticipantsPool
          registrations={registrations}
          rosterShape={tournament.roster_shape}
          divisionGrid={divisionGrid}
          heroesMap={heroesMap}
          ontology={ontology}
          search={searchQuery}
          division={divisionFilter}
          onResetFilters={() => navigateParticipantUrl({ type: "reset" })}
        />
      ) : filtered.length > 0 ? (
        <VirtualParticipantsList
          discipline={tournament.discipline}
          allColumns={allColumns}
          expandedIds={expandedIds}
          onToggleExpanded={toggleExpanded}
          registrations={filtered}
          visibleColumns={visibleColumns}
        />
      ) : filteredEmpty ? (
        <TournamentPageState
          state="filtered-empty"
          onReset={() => {
            persistColumns(defaultColumnIds);
            navigateParticipantUrl({ type: "reset" });
          }}
        />
      ) : (
        <TournamentPageState
          state="empty"
          title={t("tournamentDetail.participants.empty.title")}
          description={t("tournamentDetail.participants.empty.description")}
        />
      )}

      {listQuery.isError && listQuery.data !== undefined ? (
        <Alert tone="warning" role="alert" className="flex items-center justify-between gap-3">
          <span>
            <strong>{t("tournamentDetail.pageState.refreshError.title")}</strong>
            {" — "}
            {t("tournamentDetail.pageState.refreshError.description")}
          </span>
          <Button type="button" variant="outline" size="sm" onClick={() => void listQuery.refetch()}>
            {t("tournamentDetail.pageState.retry")}
          </Button>
        </Alert>
      ) : null}
    </div>
  );
}

export { TournamentParticipantsView };
