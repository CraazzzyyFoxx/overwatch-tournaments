import {
  useEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type SyntheticEvent,
  type ReactNode
} from "react";
import { Copy, Download, Link2, Link2Off } from "lucide-react";

import { Button } from "@craazzzyyfoxx/admin-kit/ui/button";
import { Input } from "@craazzzyyfoxx/admin-kit/ui/input";
import { Spinner } from "@craazzzyyfoxx/admin-kit/ui/spinner";
import { SITE_NAME } from "@/config/site";
import type { RecapCard, RecapCardKind, RecapStory } from "@/types/recap.types";

import { publishRecapCard, recapShareErrorMessage, revokeRecapCard } from "./RecapCardApi";
import { renderRecapCardPng, saveRecapCardPng } from "./RecapCardArt";
import { RecapCardCanvas } from "./RecapCardCanvas";
import {
  RECAP_CARD_KINDS,
  RECAP_CARD_LABEL,
  buildStoryCards,
  recapCardUrl
} from "./RecapCardModel";
import styles from "./RecapCards.module.css";

type Op = "download" | "publish" | "revoke";
type Notice = { kind: RecapCardKind; tone: "ok" | "error"; text: string };
type ShareState = {
  key: string;
  busy: { kind: RecapCardKind; op: Op } | null;
  notice: Notice | null;
};

/** Swipe, tap and wheel on the slide mean "turn the page"; inside the card panel they mean nothing of the sort. */
const GESTURES = [
  "pointerdown",
  "pointermove",
  "pointerup",
  "mousedown",
  "mouseup",
  "touchstart",
  "touchmove",
  "touchend",
  "wheel"
] as const;
const SLIDE_KEYS = new Set([
  "ArrowLeft",
  "ArrowRight",
  "ArrowUp",
  "ArrowDown",
  "PageUp",
  "PageDown",
  "Home",
  "End",
  " ",
  "Enter"
]);

const hold = (event: Event) => event.stopPropagation();
const holdsEvent = (event: SyntheticEvent) => event.stopPropagation();
const holdsKey = (event: KeyboardEvent) => {
  if (SLIDE_KEYS.has(event.key)) event.stopPropagation();
};

/** Keep the value while it is equal by content, so a parent that rebuilds its props does not repaint the canvases. */
function useStableValue<T>(value: T): T {
  const [stable, setStable] = useState(value);
  if (stable !== value && JSON.stringify(stable) !== JSON.stringify(value)) setStable(value);
  return stable;
}

async function copyText(value: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(value);
    return true;
  } catch {
    return false;
  }
}

/**
 * The final slide's postcards: pick one of three, download it as a PNG, and, only when the owner asks, switch a
 * public link for it on and off. Nothing is published by looking at or downloading a card. A link is one switch
 * per card kind: "create" publishes and copies the address, "revoke" kills that address.
 */
export default function RecapCards({
  story,
  canPublish,
  onSharesChange,
  children
}: {
  children?: ReactNode;
  story: RecapStory;
  canPublish: boolean;
  onSharesChange: (shares: RecapStory["shares"]) => void;
}) {
  const cards = useStableValue(buildStoryCards(story));
  const [picked, setPicked] = useState<RecapCardKind>("personal");
  const available = RECAP_CARD_KINDS.filter((kind) => cards[kind]);
  const kind = available.includes(picked) ? picked : "personal";
  const card = cards[kind] as RecapCard;

  // Tokens live with the story so that replaying the finale cannot restore a revoked link.
  const { shares } = story;
  const key = `${story.year}|${story.scope.id}|${story.player.id}`;
  const [state, setState] = useState<ShareState>({
    key,
    busy: null,
    notice: null
  });
  let current = state;
  if (state.key !== key) {
    current = { key, busy: null, notice: null };
    setState(current);
  }
  const { busy } = current;
  const token = shares[kind];
  const notice = current.notice?.kind === kind ? current.notice : null;

  const session = useRef<AbortController | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    session.current = controller;
    return () => controller.abort();
  }, [key]);

  const rootRef = useRef<HTMLElement>(null);
  const linkRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    for (const type of GESTURES) root.addEventListener(type, hold, { passive: true });
    return () => {
      for (const type of GESTURES) root.removeEventListener(type, hold);
    };
  }, []);

  const run = async (op: Op) => {
    const signal = session.current?.signal;
    if (!signal || signal.aborted || busy) return;
    const apply = (change: (prev: ShareState) => ShareState) => {
      if (!signal.aborted) setState((prev) => (prev.key === key ? change(prev) : prev));
    };
    const say = (tone: Notice["tone"], text: string) =>
      apply((prev) => ({ ...prev, notice: { kind, tone, text } }));
    apply((prev) => ({ ...prev, busy: { kind, op }, notice: null }));
    try {
      if (op === "download") {
        const blob = await renderRecapCardPng(card, signal, SITE_NAME);
        if (blob && !signal.aborted) {
          saveRecapCardPng(card, blob);
          say("ok", "Картинка сохранена.");
        }
      } else if (op === "publish") {
        const created = await publishRecapCard(story.year, story.scope.id, kind, signal);
        if (signal.aborted) return;
        onSharesChange({ ...shares, [kind]: created });
        const copied = await copyText(recapCardUrl(window.location.origin, created));
        say(
          "ok",
          copied ? "Ссылка создана и скопирована." : "Ссылка создана. Скопируйте её из поля ниже."
        );
      } else {
        const revoked = await revokeRecapCard(story.year, story.scope.id, kind, signal);
        if (signal.aborted) return;
        onSharesChange({ ...shares, [kind]: undefined });
        say(
          "ok",
          revoked
            ? "Ссылка отозвана: старый адрес больше не открывается."
            : "Эта ссылка уже была отозвана."
        );
      }
    } catch (error) {
      if (op === "download") say("error", "Не удалось собрать картинку. Попробуйте ещё раз.");
      else say("error", recapShareErrorMessage(error));
    } finally {
      apply((prev) => ({ ...prev, busy: null }));
    }
  };

  const copyLink = async () => {
    if (!token) return;
    const copied = await copyText(recapCardUrl(window.location.origin, token));
    if (session.current?.signal.aborted) return;
    if (!copied) linkRef.current?.select();
    setState((prev) => ({
      ...prev,
      notice: {
        kind,
        tone: copied ? "ok" : "error",
        text: copied
          ? "Ссылка скопирована."
          : "Не удалось скопировать сама. Ссылка выделена: нажмите Ctrl+C."
      }
    }));
  };

  const working = (op: Op) => busy?.kind === kind && busy.op === op;

  return (
    <section
      ref={rootRef}
      className={styles.root}
      aria-label="Карточки итогов"
      data-noswipe=""
      data-no-swipe=""
      onClick={holdsEvent}
      onKeyDown={holdsKey}
    >
      <div className={styles.panel}>
        <h2>
          <em>Карточка</em> года
        </h2>
        <p>Сохрани открытку для друзей.</p>
        <div role="group" aria-label="Тип карточки" className={styles.kinds}>
          {RECAP_CARD_KINDS.map((option) => (
            <Button
              key={option}
              type="button"
              size="sm"
              variant={option === kind ? "default" : "outline"}
              aria-pressed={option === kind}
              disabled={!cards[option]}
              title={
                cards[option]
                  ? undefined
                  : option === "awards"
                    ? "В этом году наград нет"
                    : "Нет постоянного напарника"
              }
              onClick={() => setPicked(option)}
            >
              {RECAP_CARD_LABEL[option]}
              {shares[option] ? <Link2 aria-label="Есть публичная ссылка" /> : null}
            </Button>
          ))}
        </div>

        <div className={styles.actions}>
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={working("download")}
            onClick={() => void run("download")}
          >
            {working("download") ? <Spinner /> : <Download aria-hidden />}
            Скачать PNG
          </Button>

          {canPublish && !token ? (
            <Button
              type="button"
              size="sm"
              disabled={busy !== null}
              onClick={() => void run("publish")}
            >
              {working("publish") ? <Spinner /> : <Link2 aria-hidden />}
              Создать ссылку
            </Button>
          ) : null}
          {canPublish && token ? (
            <>
              <Button
                type="button"
                size="sm"
                disabled={busy !== null}
                onClick={() => void copyLink()}
              >
                <Copy aria-hidden />
                Скопировать ссылку
              </Button>
              <Button
                type="button"
                size="sm"
                variant="ghost-destructive"
                disabled={busy !== null}
                onClick={() => void run("revoke")}
              >
                {working("revoke") ? <Spinner /> : <Link2Off aria-hidden />}
                Отозвать
              </Button>
            </>
          ) : null}
        </div>

        {canPublish ? (
          <p className={styles.hint}>
            {token
              ? "Ссылка открыта: любой, у кого она есть, увидит эту карточку. Больше ничего."
              : "Пока карточка видна только вам. Ссылка нужна, чтобы показать её другим: она откроет только то, что на картинке."}
          </p>
        ) : null}
        {canPublish && token ? (
          <Input
            ref={linkRef}
            readOnly
            value={recapCardUrl(window.location.origin, token)}
            aria-label="Ссылка на карточку"
            onFocus={(event) => event.currentTarget.select()}
          />
        ) : null}

        <p
          role={notice?.tone === "error" ? "alert" : "status"}
          aria-live="polite"
          className={styles.notice}
          data-tone={notice?.tone}
        >
          {notice?.text}
        </p>
        {children}
      </div>
      <RecapCardCanvas card={card} className={styles.preview} />
    </section>
  );
}
