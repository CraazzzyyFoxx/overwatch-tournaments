"use client";

import dynamic from "next/dynamic";
import { MonitorPlay } from "lucide-react";
import { useTranslations } from "next-intl";
import { Button } from "@craazzzyyfoxx/admin-kit/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger
} from "@craazzzyyfoxx/admin-kit/ui/dialog";
import { Skeleton } from "@craazzzyyfoxx/admin-kit/ui/skeleton";

import { useAuthProfile } from "@/hooks/useAuthProfile";

/** The broadcast renderer comes with it, and few open this dialog. */
const StreamOverlaySetup = dynamic(() => import("./StreamOverlaySetup").then((m) => m.StreamOverlaySetup), {
  ssr: false,
  loading: () => <Skeleton className="h-80 w-full" />
});

/** The player's match as a browser source for their own stream; only the account's own profile offers it. */
export function StreamOverlay({ playerId }: Readonly<{ playerId: number }>) {
  const t = useTranslations("cast.strip.setup");
  const { user, status } = useAuthProfile();
  if (status !== "authenticated" || user?.primaryLinkedPlayer?.playerId !== playerId) return null;
  return (
    <Dialog>
      <DialogTrigger asChild>
        <Button variant="outline" size="sm">
          <MonitorPlay aria-hidden />
          {t("action")}
        </Button>
      </DialogTrigger>
      <DialogContent className="max-w-[680px]">
        <DialogHeader>
          <DialogTitle>{t("action")}</DialogTitle>
          <DialogDescription>{t("description")}</DialogDescription>
        </DialogHeader>
        <StreamOverlaySetup playerId={playerId} />
      </DialogContent>
    </Dialog>
  );
}
