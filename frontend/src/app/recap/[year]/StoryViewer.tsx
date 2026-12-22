"use client";

import { Button } from "@craazzzyyfoxx/admin-kit/ui/button";
import { ChevronLeft, ChevronRight, Pause, Play } from "lucide-react";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type PointerEvent,
  type ReactNode
} from "react";

import { Picture } from "./Art";
import { copy } from "./copy";
import s from "./recap.module.css";
import type { Slide } from "./slides";

export type SlideApi = {
  release: () => void;
  restart: () => void;
  next: () => void;
  showMap: (image?: string | null) => void;
  short: boolean;
};

const subscribeVisibility = (onChange: () => void) => {
  document.addEventListener("visibilitychange", onChange);
  return () => document.removeEventListener("visibilitychange", onChange);
};
const isInteractive = (target: EventTarget | null) =>
  target instanceof Element &&
  target.closest(
    "a, button, summary, input, textarea, select, [contenteditable], [data-nav-ignore]"
  ) !== null;

// Global reduced-motion styles shorten CSS animations to 0.01ms. They must not turn pages.
function SlideProgress({
  duration,
  running,
  next
}: Readonly<{ duration: number; running: boolean; next: () => void }>) {
  const remaining = useRef(duration);
  useEffect(() => {
    if (!running) return;
    const start = performance.now();
    const timer = setTimeout(next, remaining.current);
    return () => {
      clearTimeout(timer);
      remaining.current -= performance.now() - start;
    };
  }, [running, next]);
  return (
    <span
      className={s.segmentFill}
      style={{
        animationDuration: `${duration}ms`,
        animationPlayState: running ? "running" : "paused"
      }}
    />
  );
}

export default function StoryViewer({
  title,
  slides,
  background,
  leading,
  trailing,
  suspended,
  renderSlide
}: Readonly<{
  title: string;
  slides: Slide[];
  background?: string | null;
  leading: ReactNode;
  trailing: ReactNode;
  suspended: boolean;
  renderSlide: (slide: Slide, api: SlideApi) => ReactNode;
}>) {
  const hidden = useSyncExternalStore(
    subscribeVisibility,
    () => document.hidden,
    () => false
  );
  const [index, setIndex] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [holding, setHolding] = useState(false);
  const [released, setReleased] = useState(false);
  const [map, showMap] = useState<string | null | undefined>(null);
  const gesture = useRef<{ x: number; y: number; t: number } | null>(null);
  const card = useRef<HTMLDivElement>(null);
  const last = slides.length - 1;
  const slide = slides[index]!;
  const ticking = index < last && (!slide.manual || released);
  const running = playing && !holding && !hidden && !suspended;

  const go = useCallback(
    (target: number) => {
      if (target === index || target < 0 || target > last) return;
      if (target === last || target === 0) setPlaying(false);
      setReleased(false);
      showMap(null);
      setIndex(target);
    },
    [index, last]
  );

  useLayoutEffect(() => {
    const node = card.current;
    if (!node) return;
    node.scrollTop = 0;
    if (index === 0) node.focus({ preventScroll: true });
  }, [index]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (suspended || event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey)
        return;
      if (
        event.target instanceof Element &&
        event.target.closest("input, textarea, select, [contenteditable], [role='dialog']")
      )
        return;
      switch (event.key) {
        case "ArrowRight":
        case "PageDown":
          go(index + 1);
          break;
        case "ArrowLeft":
        case "PageUp":
          go(index - 1);
          break;
        case "Home":
          go(0);
          break;
        case "End":
          go(last);
          break;
        case " ":
        case "k":
          if (isInteractive(event.target) || index === last) return;
          setPlaying((p) => !p);
          break;
        default:
          return;
      }
      event.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [go, index, last, suspended]);

  const onPointerDown = (event: PointerEvent<HTMLDivElement>) => {
    if (isInteractive(event.target) || !event.isPrimary) return;
    gesture.current = { x: event.clientX, y: event.clientY, t: event.timeStamp };
    event.currentTarget.setPointerCapture?.(event.pointerId);
    setHolding(true);
  };
  const onPointerCancel = () => {
    gesture.current = null;
    setHolding(false);
  };
  const onPointerUp = (event: PointerEvent<HTMLDivElement>) => {
    const start = gesture.current;
    onPointerCancel();
    if (!start) return;
    const dx = event.clientX - start.x,
      dy = event.clientY - start.y;
    if (Math.abs(dx) >= 48 && Math.abs(dx) > Math.abs(dy) * 1.5) go(index + (dx < 0 ? 1 : -1));
    else if (event.timeStamp - start.t < 250 && Math.abs(dx) < 10 && Math.abs(dy) < 10) {
      const rect = event.currentTarget.getBoundingClientRect();
      go(index + (event.clientX < rect.left + rect.width * 0.3 ? -1 : 1));
    }
  };
  const api: SlideApi = {
    release: () => setReleased(true),
    restart: () => go(0),
    next: () => go(index + 1),
    showMap,
    short: slides.length <= 4
  };
  const image = map || background;
  return (
    <>
      <div className={s.backdrop} aria-hidden="true">
        {image && <Picture src={image} sizes="100vw" />}
      </div>
      <div
        ref={card}
        className={s.card}
        tabIndex={-1}
        role="region"
        aria-roledescription="карусель"
        aria-label={title}
      >
        <h1 className={s.sr}>{title}</h1>
        <header className={s.chrome}>
          {leading}
          <div className={s.tools}>
            {trailing}
            {index < last && (
              <Button
                variant="ghost"
                className={s.chromeButton}
                aria-pressed={playing}
                aria-label={playing ? copy.pause : copy.play}
                onClick={() => setPlaying(!playing)}
              >
                {playing ? <Pause aria-hidden /> : <Play aria-hidden />}
                <span>{playing ? "Пауза" : copy.play}</span>
              </Button>
            )}
          </div>
        </header>
        <div
          className={s.viewport}
          aria-live={playing ? "off" : "polite"}
          aria-atomic="false"
          onPointerDown={onPointerDown}
          onPointerUp={onPointerUp}
          onPointerCancel={onPointerCancel}
        >
          <p className={s.sr}>{copy.progress(index + 1, slides.length)}</p>
          <div key={slide.kind} className={s.slide} data-kind={slide.kind}>
            {renderSlide(slide, api)}
          </div>
        </div>
        <footer className={s.footer}>
          <Button
            variant="ghost"
            className={s.navButton}
            onClick={() => go(index - 1)}
            disabled={index === 0}
            aria-label={copy.prev}
          >
            <ChevronLeft aria-hidden />
            <span>{copy.prev}</span>
          </Button>
          <div className={s.rail}>
            <p>
              {index + 1} / {slides.length} <span>· {slide.label}</span>
            </p>
            <ol className={s.progress} aria-label="Шаги истории">
              {slides.map((item, i) => (
                <li key={item.kind}>
                  <Button
                    variant="ghost"
                    className={s.segment}
                    aria-label={`Шаг ${i + 1}: ${item.label}`}
                    aria-current={i === index ? "step" : undefined}
                    data-state={i < index ? "done" : i === index ? "active" : "todo"}
                    onClick={() => go(i)}
                  >
                    {i === index && ticking && (
                      <SlideProgress duration={item.duration} running={running} next={api.next} />
                    )}
                  </Button>
                </li>
              ))}
            </ol>
          </div>
          <Button
            variant="ghost"
            className={s.navButton}
            data-side="next"
            onClick={api.next}
            disabled={index === last}
            aria-label={copy.next}
          >
            <span>{copy.next}</span>
            <ChevronRight aria-hidden />
          </Button>
        </footer>
      </div>
    </>
  );
}
