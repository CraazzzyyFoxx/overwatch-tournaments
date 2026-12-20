"use client";

import { useEffect, useRef } from "react";

import { useReducedMotion } from "./hooks";
import s from "./recap.module.css";

type Flake = {
  x: number;
  y: number;
  r: number;
  speed: number;
  drift: number;
  phase: number;
};

function populate(width: number, height: number): Flake[] {
  const count = Math.max(36, Math.min(140, Math.round((width * height) / 12000)));
  return Array.from({ length: count }, () => ({
    x: Math.random() * width,
    y: Math.random() * height,
    r: 0.8 + Math.random() * 2.4,
    speed: 20 + Math.random() * 36,
    phase: Math.random() * Math.PI * 2,
    drift: 0.5 + Math.random()
  }));
}

/**
 * One canvas for the whole story. It lives outside the slides, so a slide change, a scope switch or a pause never
 * restarts it. With reduced motion it paints a single still frame and never schedules another one.
 */
export default function Snow() {
  const reduced = useReducedMotion();
  const canvas = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const node = canvas.current;
    const context = node?.getContext("2d");
    if (!node || !context) return;

    let width = 0;
    let height = 0;
    let flakes: Flake[] = [];
    let frame = 0;
    let last = 0;

    const draw = () => {
      context.clearRect(0, 0, width, height);
      context.fillStyle = "white";
      for (const flake of flakes) {
        context.globalAlpha = 0.35 + flake.r / 5;
        context.beginPath();
        context.arc(flake.x, flake.y, flake.r, 0, Math.PI * 2);
        context.fill();
      }
    };

    const resize = () => {
      const ratio = Math.min(window.devicePixelRatio || 1, 2);
      const nextWidth = node.clientWidth;
      const nextHeight = node.clientHeight;
      // A resize (a phone's address bar, a rotation) rescales the snow already in the air instead of re-seeding it.
      if (flakes.length > 0 && width > 0 && height > 0) {
        for (const flake of flakes) {
          flake.x *= nextWidth / width;
          flake.y *= nextHeight / height;
        }
      }
      width = nextWidth;
      height = nextHeight;
      node.width = Math.round(width * ratio);
      node.height = Math.round(height * ratio);
      context.setTransform(ratio, 0, 0, ratio, 0, 0);
      if (flakes.length === 0) flakes = populate(width, height);
      draw();
    };

    const step = (now: number) => {
      const dt = last ? Math.min(0.05, (now - last) / 1000) : 0;
      last = now;
      for (const flake of flakes) {
        flake.y += flake.speed * (0.5 + flake.r / 3) * dt;
        flake.x += Math.sin(now / 1700 + flake.phase) * 14 * flake.drift * dt;
        if (flake.y > height + 10) flake.y = -10;
        if (flake.x > width + 10) flake.x = -10;
        if (flake.x < -10) flake.x = width + 10;
      }
      draw();
      frame = requestAnimationFrame(step);
    };

    const start = () => {
      if (reduced || frame) return;
      last = 0;
      frame = requestAnimationFrame(step);
    };
    const stop = () => {
      cancelAnimationFrame(frame);
      frame = 0;
    };
    const onVisibility = () => (document.hidden ? stop() : start());

    resize();
    start();
    window.addEventListener("resize", resize);
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      stop();
      window.removeEventListener("resize", resize);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [reduced]);

  return <canvas ref={canvas} className={s.snow} aria-hidden="true" />;
}
