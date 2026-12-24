"use client";

import { Button } from "@craazzzyyfoxx/admin-kit/ui/button";
import { ChevronDown, LogIn, Snowflake } from "lucide-react";
import Link from "next/link";
import { useMemo, useRef, useState, type ReactNode } from "react";

import { formatAsOf, recapMapImage } from "@/components/recap/RecapCardModel";
import { BRAND_NAME } from "@/config/site";
import { safeReturnPath } from "@/lib/auth/return-to";
import { useAuthModalStore } from "@/stores/auth-modal.store";

import SettingsPanel, { type Whose } from "./SettingsPanel";
import Snow from "./Snow";
import { LoadingCard, StateScreen } from "./StateScreen";
import StoryViewer from "./StoryViewer";
import { CommunitySlide, PersonalSlide, type FinaleProps } from "./SlideViews";
import { fetchCatalog, fetchCommunity, fetchStory } from "./api";
import { copy } from "./copy";
import { communityPath, recapPath, type RecapQuery } from "./format";
import { useResource, type Resource } from "./hooks";
import s from "./recap.module.css";
import { communitySlides, personalSlides } from "./slides";

type Props = { year: number; initial: RecapQuery };

/**
 * The whole recap as one client mount. Year, scope and "mine / community" are state mirrored into the URL with
 * `history.replaceState`, not route navigations: a navigation would remount the stage, and the snow must not restart
 * when the viewer switches scope. Reloading or sharing the URL lands on the same view.
 */
export default function RecapExperience({ year: initialYear, initial }: Readonly<Props>) {
  const [year, setYear] = useState(initialYear);
  const [view, setView] = useState<RecapQuery>(initial);
  const [sheet, setSheet] = useState(false);
  const [snow, setSnow] = useState(true);
  const menuButton = useRef<HTMLButtonElement>(null);
  const openLogin = useAuthModalStore((state) => state.open);

  const catalog = useResource("catalog", fetchCatalog);
  const data = catalog.resource.status === "ready" ? catalog.resource.data : null;
  const season = data?.years.find((item) => item.year === year) ?? null;
  // The preview-as-player id means something only to a superuser: for everyone else it is dropped before any request.
  const playerId = data?.admin ? view.playerId : null;
  const authenticated = data?.authenticated ?? false;
  const canPersonal = season !== null && (playerId !== null || (authenticated && season.personal));
  const showGate = season !== null && !view.community && !canPersonal;
  const whose: Whose = view.community || !canPersonal ? "community" : "personal";

  const scopes = useMemo(() => {
    if (!season) return [];
    return whose === "personal" && playerId === null
      ? season.scopes.filter((scope) => scope.personal)
      : season.scopes;
  }, [season, whose, playerId]);
  const scopeId =
    scopes.find((scope) => scope.id === view.scope)?.id ??
    scopes.find((scope) => scope.id === "all")?.id ??
    scopes[0]?.id ??
    null;

  const ask = season !== null && !showGate && scopeId !== null;
  const story = useResource(
    ask && whose === "personal" ? `story|${year}|${scopeId}|${playerId ?? ""}` : null,
    (signal) => fetchStory(year, scopeId as string, playerId, signal)
  );
  const community = useResource(
    ask && whose === "community" ? `community|${year}|${scopeId}` : null,
    (signal) => fetchCommunity(year, scopeId as string, signal)
  );

  const move = (nextYear: number, next: RecapQuery) => {
    setYear(nextYear);
    setView(next);
    window.history.replaceState(null, "", recapPath(nextYear, next));
  };
  const changeYear = (next: number) => {
    const target = data?.years.find((item) => item.year === next);
    move(next, {
      ...view,
      scope: target?.scopes.some((scope) => scope.id === view.scope) ? view.scope : null
    });
  };
  const changeWhose = (next: Whose) => move(year, { ...view, community: next === "community" });
  const changeScope = (id: string) => move(year, { ...view, scope: id });
  // After sign-in the viewer comes back to their own story, never to a half-chosen state of someone else's.
  const login = () =>
    openLogin(
      safeReturnPath(recapPath(year, { scope: view.scope, community: false, playerId: null }), "/")
    );

  const closeSheet = () => {
    setSheet(false);
    menuButton.current?.focus();
  };

  const phase = season?.phase ?? "open";
  const viewingOther = playerId !== null;
  const communityLink = (label: string): ReactNode => (
    <Button variant="ghost" className={s.cta} data-primary onClick={() => changeWhose("community")}>
      {label}
    </Button>
  );
  const loginButton = (
    <Button variant="ghost" className={s.cta} data-primary onClick={login}>
      <LogIn aria-hidden="true" />
      {copy.login}
    </Button>
  );

  const scopeName = scopes.find((scope) => scope.id === scopeId)?.name ?? "";
  const backLink = (
    <Link href="/" className={s.brand} aria-label={copy.back} prefetch={false}>
      <Snowflake aria-hidden="true" /> {BRAND_NAME}
      {season ? (
        <span>
          {year} · {copy.asOf(formatAsOf(season.asOf))}
        </span>
      ) : null}
    </Link>
  );
  const playerPreview = viewingOther && whose === "personal";
  const tags =
    playerPreview || phase === "preview" ? (
      <span className={s.tag}>{playerPreview ? copy.viewingTag : copy.preview}</span>
    ) : null;
  const menu = data ? (
    <Button
      ref={menuButton}
      variant="ghost"
      className={s.scope}
      aria-label={copy.menu}
      aria-haspopup="dialog"
      aria-expanded={sheet}
      onClick={() => setSheet(true)}
    >
      <span>{scopeName || copy.menu}</span>
      <ChevronDown aria-hidden="true" />
    </Button>
  ) : null;

  const tools = (
    <>
      <div className={s.scopeWrap}>
        <span>Выборка</span>
        {menu}
      </div>
      {tags}
      <Button
        variant="ghost"
        className={s.chromeButton}
        aria-label="Снег"
        aria-pressed={snow}
        onClick={() => setSnow(!snow)}
      >
        <Snowflake aria-hidden="true" />
        <span>Снег</span>
      </Button>
    </>
  );
  const renderState = (node: ReactNode) => (
    <div className={s.stateWrap}>
      <header className={s.stateChrome}>
        {backLink}
        <span className={s.chromeSpacer} />
        {tags}
        {menu}
      </header>
      {node}
    </div>
  );

  const failure = (
    resource: Resource<unknown>,
    retry: () => void,
    personal: boolean
  ): ReactNode | null => {
    switch (resource.status) {
      case "idle":
      case "loading":
        return <LoadingCard />;
      case "login":
        return renderState(
          <StateScreen
            title={copy.loginTitle}
            text={copy.loginText}
            actions={
              <>
                {loginButton}
                {communityLink(copy.seeCommunity)}
              </>
            }
          />
        );
      case "forbidden":
        return renderState(
          <StateScreen role="alert" title={copy.forbiddenTitle} text={copy.forbiddenText} />
        );
      case "absent":
        return renderState(
          personal ? (
            <StateScreen
              title={copy.noPersonalTitle}
              text={copy.noPersonalScope}
              actions={communityLink(copy.seeCommunity)}
            />
          ) : (
            <StateScreen title={copy.absentScope} text={copy.absentText} />
          )
        );
      case "error":
        return renderState(
          <StateScreen
            role="alert"
            title={copy.errorTitle}
            text={copy.errorText}
            actions={
              <Button variant="ghost" className={s.cta} data-primary onClick={retry}>
                {copy.retry}
              </Button>
            }
          />
        );
      default:
        return null;
    }
  };

  let content: ReactNode;
  if (catalog.resource.status !== "ready") {
    content = failure(catalog.resource, catalog.reload, false);
  } else if (!season) {
    const latest = data?.years[0];
    content = renderState(
      <StateScreen
        title={copy.absentTitle(year)}
        text={copy.absentText}
        actions={
          latest ? (
            <Button
              variant="ghost"
              className={s.cta}
              data-primary
              onClick={() => changeYear(latest.year)}
            >
              {copy.openLatest(latest.year)}
            </Button>
          ) : undefined
        }
      />
    );
  } else if (showGate) {
    content = renderState(
      authenticated ? (
        <StateScreen
          title={copy.noPersonalTitle}
          text={copy.noPersonalText}
          actions={communityLink(copy.seeCommunity)}
        />
      ) : (
        <StateScreen
          title={copy.loginTitle}
          text={copy.loginText}
          actions={
            <>
              {loginButton}
              {communityLink(copy.seeCommunity)}
            </>
          }
        />
      )
    );
  } else if (scopeId === null) {
    content = renderState(
      <StateScreen
        title={whose === "personal" ? copy.noPersonalTitle : copy.absentScope}
        text={whose === "personal" ? copy.noPersonalScope : copy.absentText}
        actions={whose === "personal" ? communityLink(copy.seeCommunity) : undefined}
      />
    );
  } else {
    const active = whose === "personal" ? story : community;
    const sharePath = phase === "preview" ? null : communityPath(year, scopeId);
    const resetKey = `${year}|${scopeId}|${whose}|${playerId ?? ""}`;

    if (active.resource.status !== "ready") {
      content = failure(active.resource, active.reload, whose === "personal");
    } else if (whose === "personal" && "player" in active.resource.data) {
      const body = active.resource.data;
      const finale: FinaleProps = {
        sharePath,
        canPublish: phase !== "preview" && !viewingOther,
        switchTo: { label: copy.seeCommunity, run: () => changeWhose("community") },
        onReplay: () => undefined
      };
      content = (
        <StoryViewer
          title={`${copy.brand} ${body.year}`}
          key={resetKey}
          slides={personalSlides(body)}
          background={recapMapImage(body.player)}
          leading={backLink}
          trailing={tools}
          suspended={sheet}
          renderSlide={(slide, api) => (
            <PersonalSlide
              story={body}
              showMap={api.showMap}
              short={api.short}
              onSharesChange={(shares) => story.update({ ...body, shares })}
              slide={slide}
              finale={{ ...finale, onReplay: api.restart }}
              onRelease={api.release}
              onStart={api.next}
            />
          )}
        />
      );
    } else if ("community" in active.resource.data) {
      const body = active.resource.data;
      const finale: FinaleProps = {
        sharePath,
        canPublish: false,
        switchTo: canPersonal
          ? { label: copy.seeMine, run: () => changeWhose("personal") }
          : authenticated
            ? null
            : { label: copy.loginToSee, run: login },
        onReplay: () => undefined
      };
      content = (
        <StoryViewer
          title={`${copy.brand} ${body.year}`}
          key={resetKey}
          slides={communitySlides(body.community)}
          background={body.community.arena?.image}
          leading={backLink}
          trailing={tools}
          suspended={sheet}
          renderSlide={(slide, api) => (
            <CommunitySlide
              community={body.community}
              slide={slide}
              year={body.year}
              scopeName={scopeName || body.scope.name}
              finale={{ ...finale, onReplay: api.restart }}
              onRelease={api.release}
              onStart={api.next}
            />
          )}
        />
      );
    } else {
      content = failure({ status: "error" }, active.reload, false);
    }
  }

  return (
    <main className={s.stage} lang="ru">
      {snow ? <Snow /> : null}
      {content}
      {sheet && data ? (
        <SettingsPanel
          years={data.years}
          year={year}
          whose={whose}
          canPersonal={canPersonal}
          authenticated={authenticated}
          scopes={scopes}
          scopeId={scopeId ?? ""}
          phase={phase}
          viewingOther={viewingOther}
          onYear={changeYear}
          onWhose={changeWhose}
          onScope={changeScope}
          onLogin={login}
          onClose={closeSheet}
        />
      ) : null}
    </main>
  );
}
