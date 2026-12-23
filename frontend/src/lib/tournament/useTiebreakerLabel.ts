import { useTranslations } from "next-intl";

import {
  FFA_STAT_PREFIX,
  tiebreakerLabel,
  type TiebreakerColumn,
  type TiebreakerMetricId
} from "./tiebreakers";

export function useTiebreakerLabel(columns?: readonly TiebreakerColumn[]) {
  const t = useTranslations();
  return (id: string) => {
    if (id.startsWith(FFA_STAT_PREFIX)) {
      const key = id.slice(FFA_STAT_PREFIX.length);
      const column = columns?.find((candidate) => candidate.key === key);
      return t("common.tiebreakerMetrics.ffa_stat", { label: column?.label || key });
    }
    const key = `common.tiebreakerMetrics.${id as TiebreakerMetricId}` as const;
    const label = t(key);
    return label === key ? tiebreakerLabel(id) : label;
  };
}
