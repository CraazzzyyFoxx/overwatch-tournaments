"use client";

import type { ComponentProps } from "react";
import { Button } from "@craazzzyyfoxx/admin-kit/ui/button";

import { cn } from "@/lib/utils";
import type { CastUpdate } from "@/types/cast.types";

import { useCastUpdate } from "./hooks";

/** A caster presses with one hand while talking: 40px, 44px under a finger, and a long label wraps instead of cutting. */
export const targetClass = "h-auto min-h-10 whitespace-normal px-3 py-2 pointer-coarse:min-h-11";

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
  return (
    <Button
      variant={variant}
      loading={isPending}
      onClick={() => mutate(update)}
      className={cn(targetClass, className)}
      {...props}
    />
  );
}
