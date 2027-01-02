"use client";

import { useId, useRef, useState, type ReactNode } from "react";
import { useTranslations } from "next-intl";
import { Archive, ExternalLink, Send, Trash2 } from "lucide-react";

import { DeleteMixDialog } from "@/app/balancer/mix/_components/DeleteMixDialog";
import { DiscordPostStatus } from "@/app/balancer/mix/_components/DiscordPostStatus";
import { MixPointsLine } from "@/app/balancer/mix/_components/MixPointsLine";
import { MixStartField } from "@/app/balancer/mix/_components/MixStartField";
import { startPassed, toInstant } from "@/app/balancer/mix/mix-activity";
import { MAX_LOBBIES, lobbyLetter } from "@/app/balancer/mix/pickup-chrome";
import { postModeOf, signupPostOf } from "@/app/balancer/mix/pickup-signup";
import { ConfirmDialog } from "@craazzzyyfoxx/admin-kit/kit/ConfirmDialog";
import { BanPresetSelect } from "@/components/pick-ban/BanPresetSelect";
import { MixFormationControl } from "@/components/mix/MixFormationControl";
import { Button } from "@craazzzyyfoxx/admin-kit/ui/button";
import { IconTooltip } from "@craazzzyyfoxx/admin-kit/ui/icon-tooltip";
import { NumberInput } from "@/components/ui/number-input";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetTitle
} from "@/components/ui/sheet";
import { Spinner } from "@craazzzyyfoxx/admin-kit/ui/spinner";
import { Switch } from "@/components/ui/switch";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { useMixPresetClocks, useMixPresetPickers } from "@/hooks/useHeroBanPresets";
import { useReturnFocus } from "@/hooks/useReturnFocus";
import { cn } from "@/lib/utils";
import type {
  CustomGame,
  CustomGameDiscordPost,
  MixSelfSignup,
  MixTeamFormation
} from "@/services/custom-game.service";

/** Where an open signup puts a new player. `closed` is the other half of the switch. */
const SIGNUP_DESTINATIONS = ["pool", "benched"] as const;

/** A post still standing in the channel, or about to: re-posting replaces it. */
function isLive(post: CustomGameDiscordPost | null) {
  return post?.status === "pending" || post?.status === "posted";
}

/** The hero room's clocks a write sends; an omitted one stays as it is, null hands it back to the preset. */
type HeroClocks = { hero_ban_seconds?: number | null; hero_pick_seconds?: number | null };

/** Who picks the room's heroes, as a write sends it; an omitted one stays as it is. */
type HeroPickers = { hero_free_order?: boolean; hero_captains_only?: boolean };

type PickupMixSettingsProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  game: CustomGame;
  /** The mix's game has roles to order (`MixOwner.showsRoles`); `false` hides "Players edit their own roles". */
  showsRoles: boolean;
  onSetSelfService: (patch: { self_signup?: MixSelfSignup; self_role_edit?: boolean }) => void;
  savingSelfService: boolean;
  /** Writes when the mix begins; `null` takes the time away. */
  onSetStart: (startsAt: string | null) => void;
  savingStart: boolean;
  onPostSignup: (selfSignup: "pool" | "benched") => void;
  postingSignup: boolean;
  onDeleteDiscordPost: (postId: number) => void;
  deletingDiscordPost: boolean;
  onSetBanPreset: (preset: string | null) => void;
  onSetFearless: (fearless: boolean) => void;
  onSetHeroClocks: (clocks: HeroClocks) => void;
  onSetHeroPickers: (pickers: HeroPickers) => void;
  savingBanPreset: boolean;
  onSetDraftSettings: (settings: { team_formation: MixTeamFormation; draft_pick_seconds: number }) => void;
  savingDraftSettings: boolean;
  /** Writes what a win is worth; `null` for anyone but the host. */
  onSetPoints: ((points: number) => Promise<unknown>) | null;
  onLobbyCountChange: (lobbyCount: number) => void;
  settingLobbyCount: boolean;
  /** The mix's Discord voices (`PickupVoiceSettings`). */
  voice: ReactNode;
  onOpenAccess: () => void;
  onCloseMix: () => void;
  closingMix: boolean;
  /** Workspace admin (or superuser) only: a stronger grant than the host's own writes. Omitted -- not offered. */
  onDeleteMix?: () => void;
  deleting: boolean;
};

/**
 * Everything a host sets once an evening, in one panel over the page: who may sign up and what Discord shows, the rules
 * the next Start plays by, how many lobbies run and in which voices, who else hosts -- and the way to end the mix. The
 * page itself keeps only what an evening is made of: the people, the teams and the results.
 *
 * Every control writes on change; only the start time, picked in two steps, has a button. What throws something away --
 * a dropped lobby, a deleted post, the mix itself -- asks first.
 */
export function PickupMixSettings({
  open,
  onOpenChange,
  game,
  showsRoles,
  onSetSelfService,
  savingSelfService,
  onSetStart,
  savingStart,
  onPostSignup,
  postingSignup,
  onDeleteDiscordPost,
  deletingDiscordPost,
  onSetBanPreset,
  onSetFearless,
  onSetHeroClocks,
  onSetHeroPickers,
  savingBanPreset,
  onSetDraftSettings,
  savingDraftSettings,
  onSetPoints,
  onLobbyCountChange,
  settingLobbyCount,
  voice,
  onOpenAccess,
  onCloseMix,
  closingMix,
  onDeleteMix,
  deleting
}: Readonly<PickupMixSettingsProps>) {
  const t = useTranslations("mixes.settings");
  const th = useTranslations("mixes.header");
  const tTeams = useTranslations("mixes.teams");
  const tVoice = useTranslations("mixes.voice");
  const tPoints = useTranslations("mixes.points");
  const [closeOpen, setCloseOpen] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const returnFocus = useReturnFocus();
  const hosts = [game.host_display_name, ...game.co_hosts.map((coHost) => coHost.display_name)].filter(Boolean);

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent
        side="right"
        variant="panel"
        className="w-full sm:max-w-[460px]"
        // Escape in the open points editor cancels that edit, not the whole panel.
        onEscapeKeyDown={(event) => {
          if (event.target instanceof Element && event.target.closest("[data-inline-editor]")) event.preventDefault();
        }}
        {...returnFocus}
      >
        <SheetHeader variant="panel">
          <SheetTitle>{t("title")}</SheetTitle>
          <SheetDescription>{t("hint")}</SheetDescription>
        </SheetHeader>

        <div className="flex min-h-0 flex-1 flex-col overflow-y-auto">
          <SignupSection
            game={game}
            showsRoles={showsRoles}
            saving={savingSelfService}
            onSetSelfService={onSetSelfService}
          />
          {/* A new time from anywhere starts the draft over. */}
          <StartSection
            key={game.starts_at}
            startsAt={game.starts_at ?? null}
            saving={savingStart}
            onSetStart={onSetStart}
          />
          <DiscordSection
            game={game}
            posting={postingSignup}
            onPostSignup={onPostSignup}
            deleting={deletingDiscordPost}
            onDelete={onDeleteDiscordPost}
          />
          <RulesSection
            game={game}
            savingBanPreset={savingBanPreset}
            onSetBanPreset={onSetBanPreset}
            onSetFearless={onSetFearless}
            onSetHeroClocks={onSetHeroClocks}
            onSetHeroPickers={onSetHeroPickers}
            savingDraftSettings={savingDraftSettings}
            onSetDraftSettings={onSetDraftSettings}
          />
          <Section title={tPoints("label")}>
            <MixPointsLine game={game} onSetPoints={onSetPoints} onLeave={() => onOpenChange(false)} />
          </Section>
          <LobbiesSection
            lobbyCount={game.lobby_count}
            saving={settingLobbyCount}
            onLobbyCountChange={onLobbyCountChange}
          />
          <Section title={tVoice("title")}>{voice}</Section>
          <Section
            title={t("hosts")}
            action={
              <Button type="button" variant="outline" size="sm" onClick={onOpenAccess}>
                {t("change")}
              </Button>
            }
          >
            <p className="text-caption text-[color:var(--aqt-fg-muted)]">{hosts.join(", ")}</p>
          </Section>
        </div>

        <SheetFooter variant="panel" className="sm:justify-between">
          <Button type="button" variant="outline" size="sm" disabled={closingMix} onClick={() => setCloseOpen(true)}>
            {closingMix ? <Spinner /> : <Archive aria-hidden="true" />}
            {tTeams("close")}
          </Button>
          {onDeleteMix ? (
            <Button
              type="button"
              variant="ghost-destructive"
              size="sm"
              disabled={deleting}
              onClick={() => setDeleteOpen(true)}
            >
              {deleting ? <Spinner /> : <Trash2 aria-hidden="true" />}
              {th("delete")}
            </Button>
          ) : null}
        </SheetFooter>

        <ConfirmDialog
          open={closeOpen}
          onOpenChange={setCloseOpen}
          intent={{
            title: tTeams("closeTitle"),
            description: tTeams("closeDescription"),
            confirmLabel: tTeams("closeConfirm"),
            tone: "danger"
          }}
          pending={closingMix}
          onConfirm={() => {
            setCloseOpen(false);
            onOpenChange(false);
            onCloseMix();
          }}
        />
        {onDeleteMix ? (
          <DeleteMixDialog
            open={deleteOpen}
            onOpenChange={setDeleteOpen}
            name={game.name}
            deleting={deleting}
            onDeleteMix={onDeleteMix}
          />
        ) : null}
      </SheetContent>
    </Sheet>
  );
}

function Section({ title, action, children }: Readonly<{ title: string; action?: ReactNode; children?: ReactNode }>) {
  const id = useId();
  return (
    <section
      aria-labelledby={id}
      className="flex flex-col gap-2.5 border-b border-[color:var(--aqt-border)] px-5 py-4 last:border-b-0"
    >
      <div className="flex min-h-8 items-center justify-between gap-3">
        <h3 id={id} className="text-body font-semibold text-[color:var(--aqt-fg)]">
          {title}
        </h3>
        {action}
      </div>
      {children}
    </section>
  );
}

/** One setting: its name at the start of the line, its control at the end. */
function Row({ label, children }: Readonly<{ label: ReactNode; children: ReactNode }>) {
  return (
    <div className="flex min-h-8 flex-wrap items-center justify-between gap-x-3 gap-y-1.5">
      <span className="text-caption text-[color:var(--aqt-fg-muted)]">{label}</span>
      {children}
    </div>
  );
}

/** A two-way choice as a segmented pair, `on` the second one. */
function Choice({
  label,
  value,
  off,
  on,
  disabled,
  onChange
}: Readonly<{
  label: string;
  value: boolean;
  off: string;
  on: string;
  disabled: boolean;
  onChange: (value: boolean) => void;
}>) {
  return (
    <ToggleGroup
      variant="pill"
      aria-label={label}
      value={value ? "on" : "off"}
      onValueChange={(next) => {
        if ((next === "on") !== value) onChange(next === "on");
      }}
    >
      <ToggleGroupItem value="off" disabled={disabled} className="whitespace-nowrap">
        {off}
      </ToggleGroupItem>
      <ToggleGroupItem value="on" disabled={disabled} className="whitespace-nowrap">
        {on}
      </ToggleGroupItem>
    </ToggleGroup>
  );
}

/**
 * Who may sign up. The column has three values but the host thinks in two steps -- may players join by themselves, and
 * if so, are they ticked at once -- so the section asks exactly that.
 */
function SignupSection({
  game,
  showsRoles,
  saving,
  onSetSelfService
}: Readonly<{
  game: CustomGame;
  showsRoles: boolean;
  saving: boolean;
  onSetSelfService: (patch: { self_signup?: MixSelfSignup; self_role_edit?: boolean }) => void;
}>) {
  const t = useTranslations("mixes.self");
  const common = useTranslations("common");
  const mode = game.self_signup;

  return (
    <Section title={t("signupLabel")}>
      <Row label={t("signupSelf")}>
        <Choice
          label={t("signupSelf")}
          value={mode !== "closed"}
          off={common("no")}
          on={common("yes")}
          disabled={saving}
          onChange={(open) => onSetSelfService({ self_signup: open ? "pool" : "closed" })}
        />
      </Row>
      {mode === "closed" ? null : (
        <Row label={t("signupWhere")}>
          <ToggleGroup
            variant="pill"
            aria-label={t("signupWhere")}
            value={mode}
            onValueChange={(value) => {
              if (value !== mode) onSetSelfService({ self_signup: value as MixSelfSignup });
            }}
          >
            {SIGNUP_DESTINATIONS.map((value) => (
              <ToggleGroupItem key={value} value={value} disabled={saving} className="whitespace-nowrap">
                {t(`signup.${value}`)}
              </ToggleGroupItem>
            ))}
          </ToggleGroup>
        </Row>
      )}
      {showsRoles ? (
        <Row label={t("roleEdit")}>
          <Switch
            size="sm"
            checked={game.self_role_edit}
            disabled={saving}
            aria-label={t("roleEdit")}
            onCheckedChange={(checked) => onSetSelfService({ self_role_edit: checked })}
          />
        </Row>
      ) : null}
      <p className="text-label text-[color:var(--aqt-fg-dim)]">{t(`signupHint.${mode}`)}</p>
    </Section>
  );
}

/**
 * When the mix begins. It waits for its button: the day is picked first and lands on noon, which would be refused or
 * plan the wrong reminder.
 */
function StartSection({
  startsAt,
  saving,
  onSetStart
}: Readonly<{ startsAt: string | null; saving: boolean; onSetStart: (startsAt: string | null) => void }>) {
  const t = useTranslations("mixes.start");
  const [draft, setDraft] = useState(startsAt ?? "");
  const [refused, setRefused] = useState(false);
  const [timeInvalid, setTimeInvalid] = useState(false);
  const next = toInstant(draft);
  const changed = next !== toInstant(startsAt ?? "");

  return (
    <Section title={t("label")}>
      <MixStartField
        value={draft}
        saved={!changed}
        disabled={saving}
        error={timeInvalid ? "time" : refused ? "past" : null}
        onChange={(value) => {
          setDraft(value);
          setRefused(false);
        }}
        onInvalidTimeChange={setTimeInvalid}
      />
      {changed ? (
        <Button
          type="button"
          variant="accent"
          size="sm"
          className="self-start"
          disabled={saving}
          onClick={() => {
            if (timeInvalid) document.getElementById("pickup-start-time")?.focus();
            else if (startPassed(draft)) setRefused(true);
            else onSetStart(next);
          }}
        >
          {saving ? <Spinner /> : null}
          {t(next === null ? "clear" : "save")}
        </Button>
      ) : null}
    </Section>
  );
}

const POST_STATUS_TONE: Record<CustomGameDiscordPost["status"], string> = {
  pending: "text-[color:var(--aqt-fg-dim)]",
  deleting: "text-[color:var(--aqt-fg-dim)]",
  posted: "text-[color:var(--aqt-teal)]",
  failed: "text-[color:var(--aqt-rose)]",
  lost: "text-[color:var(--aqt-rose)]"
};

/**
 * Everything this mix has in Discord: where the signup card stands, one button whose label is what it will actually do
 * (post, re-post, or open signup and post), then every post the mix made with a link and a delete. Delete asks first
 * -- the message disappears for everyone.
 *
 * Without a mix channel the section says why the post is not offered: a missing button reads as a bug, a stated reason
 * as an answer.
 */
function DiscordSection({
  game,
  posting,
  onPostSignup,
  deleting,
  onDelete
}: Readonly<{
  game: CustomGame;
  posting: boolean;
  onPostSignup: (selfSignup: "pool" | "benched") => void;
  deleting: boolean;
  onDelete: (postId: number) => void;
}>) {
  const t = useTranslations("mixes.self");
  // Kept after the dialog closes so its text does not flip during the close animation.
  const [asked, setAsked] = useState<CustomGameDiscordPost | null>(null);
  const [asking, setAsking] = useState(false);
  const posts = game.discord_posts ?? [];
  const signupPost = signupPostOf(game);
  const hasChannel = game.settings.workspace_discord_channel_id != null;
  const closed = game.self_signup === "closed";
  const reposts = !closed && isLive(signupPost);

  // What a post is, from its slot: the signup card, or one lineup card -- the
  // lobby letter only when the mix runs more than one lobby, since with one it
  // says nothing. The slot is `lineup:<lobby_index>:<game number>`.
  const labelOf = (post: CustomGameDiscordPost) => {
    if (post.slot === "signup") return t("posts.signup");
    const [prefix, lobby, match] = post.slot.split(":");
    if (prefix !== "lineup") return post.slot;
    return game.lobby_count > 1
      ? t("posts.lineupLobby", { lobby: lobbyLetter(Number(lobby)), match })
      : t("posts.lineup", { match });
  };

  return (
    <Section title={t("discord.label")}>
      {hasChannel ? (
        <>
          <Row label={<DiscordPostStatus post={signupPost} />}>
            <Button
              type="button"
              variant={reposts ? "outline" : "accent"}
              size="sm"
              disabled={posting}
              onClick={() => onPostSignup(postModeOf(game.self_signup))}
            >
              {posting ? <Spinner /> : <Send aria-hidden="true" />}
              {t(closed ? "discord.openAndPost" : reposts ? "discord.repost" : "discord.post")}
            </Button>
          </Row>
          <p className="text-label text-[color:var(--aqt-fg-dim)]">
            {t(closed ? "discord.openHint" : reposts ? "discord.repostHint" : "discord.hint")}
          </p>
        </>
      ) : (
        <p className="text-caption text-[color:var(--aqt-amber)]">{t("noChannel")}</p>
      )}

      {posts.length > 0 ? (
        <ul aria-label={t("discord.allPosts")} className="max-h-60 overflow-y-auto">
          {posts.map((post) => {
            const label = labelOf(post);
            return (
              <li key={post.id} className="flex items-center gap-2 py-1">
                <span className="min-w-0 flex-1 truncate text-caption text-[color:var(--aqt-fg)]">{label}</span>
                {post.status === "posted" ? null : (
                  <span
                    className={cn("shrink-0 text-label", POST_STATUS_TONE[post.status])}
                    title={post.status === "failed" ? (post.error ?? undefined) : undefined}
                  >
                    {t(`post.${post.status}`)}
                  </span>
                )}
                {post.url ? (
                  <a
                    href={post.url}
                    target="_blank"
                    rel="noreferrer"
                    className="flex shrink-0 items-center gap-1 text-caption text-[color:var(--aqt-teal)] hover:underline"
                  >
                    {t("posts.open")}
                    <ExternalLink className="size-3" aria-hidden="true" />
                  </a>
                ) : null}
                <IconTooltip control label={t("posts.delete", { label })} className="shrink-0">
                  <Button
                    type="button"
                    variant="ghost-destructive"
                    size="icon-sm"
                    disabled={post.status === "deleting"}
                    aria-label={t("posts.delete", { label })}
                    onClick={() => {
                      setAsked(post);
                      setAsking(true);
                    }}
                  >
                    <Trash2 aria-hidden="true" />
                  </Button>
                </IconTooltip>
              </li>
            );
          })}
        </ul>
      ) : null}
      <ConfirmDialog
        open={asking}
        onOpenChange={setAsking}
        intent={{
          title: t("posts.deleteTitle"),
          description: t("posts.deleteDescription", { label: asked ? labelOf(asked) : "" }),
          confirmLabel: t("posts.deleteConfirm"),
          tone: "danger"
        }}
        pending={deleting}
        onConfirm={() => {
          if (asked) onDelete(asked.id);
          setAsking(false);
        }}
      />
    </Section>
  );
}

/**
 * What the next Start plays by -- hero bans, Fearless, the room's clocks, who picks, how teams form. A clock or a
 * picker shows only for a step the preset takes; a clock writes when it is left.
 */
function RulesSection({
  game,
  savingBanPreset,
  onSetBanPreset,
  onSetFearless,
  onSetHeroClocks,
  onSetHeroPickers,
  savingDraftSettings,
  onSetDraftSettings
}: Readonly<{
  game: CustomGame;
  savingBanPreset: boolean;
  onSetBanPreset: (preset: string | null) => void;
  onSetFearless: (fearless: boolean) => void;
  onSetHeroClocks: (clocks: HeroClocks) => void;
  onSetHeroPickers: (pickers: HeroPickers) => void;
  savingDraftSettings: boolean;
  onSetDraftSettings: (settings: { team_formation: MixTeamFormation; draft_pick_seconds: number }) => void;
}>) {
  const th = useTranslations("mixes.header");
  const tb = useTranslations("pickBan.mixBans");
  const clocks = useMixPresetClocks(game.discipline, game.hero_ban_preset);
  const pickers = useMixPresetPickers(game.discipline, game.hero_ban_preset);

  return (
    <Section title={th("rules")}>
      <Row label={tb("label")}>
        <BanPresetSelect
          discipline={game.discipline}
          label={tb("label")}
          value={game.hero_ban_preset}
          disabled={savingBanPreset}
          onChange={onSetBanPreset}
        />
      </Row>
      {game.hero_ban_preset == null ? null : (
        <Row label={tb("fearless")}>
          <Switch
            size="sm"
            checked={game.hero_fearless}
            disabled={savingBanPreset}
            aria-label={tb("fearless")}
            onCheckedChange={onSetFearless}
          />
        </Row>
      )}
      {clocks.ban === undefined && clocks.pick === undefined ? null : (
        <>
          {clocks.ban === undefined ? null : (
            <HeroClockField
              label={tb("banSeconds")}
              value={game.hero_ban_seconds}
              presetSeconds={clocks.ban}
              disabled={savingBanPreset}
              onCommit={(seconds) => onSetHeroClocks({ hero_ban_seconds: seconds })}
            />
          )}
          {clocks.pick === undefined ? null : (
            <HeroClockField
              label={tb("pickSeconds")}
              value={game.hero_pick_seconds}
              presetSeconds={clocks.pick}
              disabled={savingBanPreset}
              onCommit={(seconds) => onSetHeroClocks({ hero_pick_seconds: seconds })}
            />
          )}
          <p className="text-label text-[color:var(--aqt-fg-dim)]">{tb("clocksHint")}</p>
        </>
      )}
      {pickers.turns ? (
        <Row label={tb("pickOrder")}>
          <Choice
            label={tb("pickOrder")}
            value={game.hero_free_order}
            off={tb("pickOrderLineup")}
            on={tb("pickOrderFree")}
            disabled={savingBanPreset}
            onChange={(free) => onSetHeroPickers({ hero_free_order: free })}
          />
        </Row>
      ) : null}
      {pickers.players ? (
        <Row label={tb("pickers")}>
          <Choice
            label={tb("pickers")}
            value={game.hero_captains_only}
            off={tb("pickersPlayers")}
            on={tb("pickersCaptains")}
            disabled={savingBanPreset}
            onChange={(captainsOnly) => onSetHeroPickers({ hero_captains_only: captainsOnly })}
          />
        </Row>
      ) : null}
      <Row label={th("formation")}>
        <MixFormationControl
          commitOnBlur
          idPrefix="mix-settings"
          value={{ team_formation: game.team_formation, draft_pick_seconds: game.draft_pick_seconds }}
          disabled={savingDraftSettings}
          onChange={onSetDraftSettings}
        />
      </Row>
    </Section>
  );
}

/**
 * One of the hero room's clocks, in seconds (10..600). Empty is the preset's own, whose seconds the empty field
 * shows; one write when the field is left, not "4" on the way to "45".
 */
function HeroClockField({
  label,
  value,
  presetSeconds,
  disabled,
  onCommit
}: Readonly<{
  label: string;
  value: number | null;
  presetSeconds: number | null;
  disabled: boolean;
  onCommit: (seconds: number | null) => void;
}>) {
  // NumberInput reports the clamped value (or null when emptied) right before its onBlur, so this is never stale there.
  const typed = useRef<number | null>(value);
  return (
    <Row label={label}>
      <NumberInput
        integer
        min={10}
        max={600}
        aria-label={label}
        placeholder={presetSeconds != null ? String(presetSeconds) : undefined}
        disabled={disabled}
        value={value}
        onValueChange={(next) => {
          typed.current = next;
        }}
        onBlur={() => {
          if (typed.current !== value) onCommit(typed.current);
        }}
        size="sm"
        className="w-20"
      />
    </Row>
  );
}

/**
 * How many lobbies the mix runs. Dropping one throws its teams away and clears the pins onto it, so that is the
 * direction that asks; opening one costs nothing. The dialog calls them what their cards do ("Lobby C").
 */
function LobbiesSection({
  lobbyCount,
  saving,
  onLobbyCountChange
}: Readonly<{ lobbyCount: number; saving: boolean; onLobbyCountChange: (lobbyCount: number) => void }>) {
  const t = useTranslations("mixes.lobbies");
  const [asking, setAsking] = useState(false);
  // Kept after the dialog closes so its text does not flip during the close animation.
  const [asked, setAsked] = useState(lobbyCount);
  const letters = Array.from({ length: Math.max(0, lobbyCount - asked) }, (_, index) =>
    t("tab", { letter: lobbyLetter(asked + index) })
  ).join(", ");

  return (
    <Section
      title={t("countLabel")}
      action={
        <ToggleGroup
          variant="pill"
          aria-label={t("countLabel")}
          value={String(lobbyCount)}
          onValueChange={(value) => {
            const next = Number(value);
            if (next === lobbyCount) return;
            if (next > lobbyCount) {
              onLobbyCountChange(next);
              return;
            }
            setAsked(next);
            setAsking(true);
          }}
        >
          {Array.from({ length: MAX_LOBBIES }, (_, index) => (
            <ToggleGroupItem key={index + 1} value={String(index + 1)} disabled={saving}>
              {index + 1}
            </ToggleGroupItem>
          ))}
        </ToggleGroup>
      }
    >
      <ConfirmDialog
        open={asking}
        onOpenChange={setAsking}
        intent={{
          title: t("dropTitle", { letters }),
          description: t("dropDescription", { letters }),
          confirmLabel: t("dropConfirm", { letters }),
          tone: "danger"
        }}
        pending={saving}
        onConfirm={() => {
          setAsking(false);
          onLobbyCountChange(asked);
        }}
      />
    </Section>
  );
}
