"use client";

import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";

import { PageStateCard } from "@/components/ui/page-state-card";

export default function TournamentShellError({ error }: Readonly<{ error: unknown }>) {
  const router = useRouter();
  const t = useTranslations();

  return (
    <div className="text-body">
      <PageStateCard
        state="error"
        headingLevel={1}
        title={t("common.loadError")}
        error={error}
        onAction={() => router.refresh()}
      />
    </div>
  );
}
