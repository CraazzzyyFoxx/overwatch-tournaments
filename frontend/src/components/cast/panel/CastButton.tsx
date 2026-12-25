"use client";

import { createContext, useContext, type ComponentProps, type RefObject } from "react";
import { Button } from "@craazzzyyfoxx/admin-kit/ui/button";

import { cn } from "@/lib/utils";
import type { CastUpdate } from "@/types/cast.types";

import { useCastUpdate } from "./hooks";

/** A caster presses with one hand while talking: 40px, 44px under a finger, and a long label wraps instead of cutting. */
export const targetClass = "h-auto min-h-10 whitespace-normal px-3 py-2 pointer-coarse:min-h-11";

/**
 * The press that changes the match on air. It redraws the panel around the button,
 * so whoever stays remembers it for the step that takes the focus over.
 */
export const AirPressContext = createContext<RefObject<CastUpdate | null>>({ current: null });

/** Whatever had the focus is gone from the page; nobody loses his place when it is taken. */
export const isFocusLost = () => document.activeElement === null || document.activeElement === document.body;

/** A button that is one change of the broadcast. */
export function CastButton({
  workspaceId,
  update,
  className,
  variant = "outline",
  ...props
}: Readonly<
  Omit<ComponentProps<typeof Button>, "onClick" | "loading"> & { workspaceId: number; update: CastUpdate }
>) {
  const { mutate, isPending } = useCastUpdate(workspaceId);
  const airPressRef = useContext(AirPressContext);
  const press = () => {
    if (update.encounter_id === undefined) return mutate(update);
    airPressRef.current = update;
    mutate(update, { onError: () => (airPressRef.current = null) });
  };
  return (
    <Button
      variant={variant}
      loading={isPending}
      onClick={press}
      className={cn(targetClass, className)}
      {...props}
    />
  );
}
