// @vitest-environment happy-dom
// The balancer page's run panel, setup checklist, variant strip, stats line and operation dialog read
// their copy from `balancerTool.page`, so a Russian reader sees Russian rather than English literals.
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { NextIntlClientProvider } from "next-intl";
import { describe, expect, it, vi } from "vitest";

import ru from "@/i18n/messages/ru.json";
import type { BalanceVariant } from "@/components/balancer/workspace-helpers";
import type { InternalBalancePayload, InternalBalanceTeam } from "@/types/balancer-admin.types";

import { BalanceStatsRow } from "./BalanceStatsRow";
import { BalancerOperationDialog } from "./BalancerOperationDialog";
import { BalancerSetupChecklist } from "./BalancerSetupChecklist";
import { createOperationSteps } from "./operation-steps";
import { PresetRunPanel } from "./PresetRunPanel";
import { TeamDistribution } from "./TeamDistribution";
import { EXPORT_TO_TOURNAMENT_STEPS } from "./useBalancerLayout";
import { VariantSelector } from "./VariantSelector";

vi.mock("@craazzzyyfoxx/admin-kit/ui/dialog", () => {
  const Part = ({ children }: { children?: ReactNode }) => <div>{children}</div>;
  return { Dialog: Part, DialogContent: Part, DialogDescription: Part, DialogFooter: Part, DialogHeader: Part, DialogTitle: Part };
});

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean;
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const inRussian = (node: ReactNode) =>
  renderToStaticMarkup(
    <NextIntlClientProvider locale="ru" messages={ru}>
      {node}
    </NextIntlClientProvider>
  );

const noop = () => {};

/** A team of one, so its average is that player's rating. */
const team = (id: number, rating: number) =>
  ({ id, name: `Team ${id}`, average_mmr: rating, roster: { tank: [{ uuid: String(id), assigned_rating: rating }] } }) as unknown as InternalBalanceTeam;

describe("balancer page in Russian", () => {
  it("words the run controls and the running job", async () => {
    // The run controls portal into the tool top-bar's slot.
    const slot = document.createElement("div");
    slot.id = "balancer-header-slot";
    const container = document.createElement("div");
    document.body.append(slot, container);
    const root = createRoot(container);

    await act(async () => {
      root.render(
        <NextIntlClientProvider locale="ru" messages={ru}>
          <PresetRunPanel
            tournamentId={80}
            presetOptions={["DEFAULT"]}
            selectedPreset="DEFAULT"
            onSelectPreset={noop}
            invalidPlayerCount={2}
            excludeInvalidPlayers={false}
            onExcludeInvalidPlayersChange={noop}
            onOpenSettings={noop}
            settingsDirty={false}
            canRunBalance
            onRunBalance={noop}
            isRunPending={false}
            onImportBalance={noop}
            isImportPending={false}
            onExportPlayers={noop}
            isExportPlayersPending={false}
            jobStatus="running"
            jobMessage={null}
            jobProgress={null}
          />
        </NextIntlClientProvider>
      );
    });

    const text = document.body.textContent ?? "";
    expect(text).toContain(ru.balancerTool.page.run.runBalance);
    expect(text).toContain("Пропустить с ошибками: 2");
    expect(document.querySelector("[role=progressbar]")?.getAttribute("aria-label")).toBe(ru.balancerTool.page.run.job);
    expect(document.querySelector("[role=status]")?.textContent).toBe(ru.balancerTool.page.job.status.running);
    expect(document.querySelector(`button[aria-label="${ru.balancerTool.page.run.settings}"]`)).not.toBeNull();
    for (const english of ["Run balance", "Settings", "Files and ranks", "Balance job"]) {
      expect(document.body.innerHTML).not.toContain(english);
    }

    act(() => root.unmount());
    slot.remove();
    container.remove();
  });

  it("words the setup checklist", () => {
    const html = inRussian(
      <BalancerSetupChecklist
        poolPlayerCount={5}
        invalidPlayerCount={3}
        canRunBalance={false}
        isRunPending={false}
        onBrowseExcluded={noop}
        onReviewConflicts={noop}
        onRunBalance={noop}
      />
    );

    expect(html).toContain("5 игроков в пуле");
    expect(html).toContain("3 игроков нужно исправить");
    expect(html).toContain(ru.balancerTool.page.checklist.reviewConflicts);
    expect(html).not.toContain("Add players to pool");
    expect(html).not.toContain("Review conflicts");
  });

  it("names variants from their source, not the English fallback label", () => {
    const payload = { teams: [], statistics: null } as unknown as BalanceVariant["payload"];
    const html = inRussian(
      <VariantSelector
        variants={[
          { id: "saved-12", label: "Saved balance #12", labelSource: { kind: "saved", id: 12 }, payload, source: "saved" },
          { id: "generated-1", label: "Balance 1", labelSource: { kind: "generated", index: 1 }, payload, source: "generated" }
        ]}
        activeVariantId="saved-12"
        onSelectVariant={noop}
        onDeleteVariant={noop}
      />
    );

    expect(html).toContain("Сохранённый баланс #12");
    expect(html).toContain("Баланс 1");
    expect(html).toContain(ru.balancerTool.page.variantSelector.compare);
    expect(html).not.toContain("Saved balance");
    expect(html).not.toContain("Compare");
  });

  it("says how good the balance is, with the solver's score only where it has one", () => {
    const stats = (composite_score: number | null) =>
      inRussian(
        <BalanceStatsRow
          payload={
            {
              teams: [team(1, 2000), team(2, 2400)],
              statistics: { mmr_std_dev: 200, off_role_count: 3, off_role_above_minimum: 2, composite_score }
            } as unknown as InternalBalancePayload
          }
        />
      );

    expect(stats(0.94)).toContain(ru.balancerTool.page.stats.quality);
    expect(stats(null)).not.toContain(ru.balancerTool.page.stats.quality);
    for (const figure of ["2200", "400", "(+2)"]) expect(stats(null)).toContain(figure);
  });

  it.each([1, 100])("puts teams of near averages on separate lines, at any width of the chart, numbered from %i", (first) => {
    const html = inRussian(<TeamDistribution teams={[1000, 1000, 1008, 1080, 1100, 2000].map((rating, i) => team(first + i, rating))} />);
    // Places and widths are all shares of the chart: a badge of fixed pixels ran over its neighbour on a phone.
    const badges = [...html.matchAll(/left:([\d.]+)%;top:([\d.]+)(?:rem)?;width:([\d.]+)%/g)].map(([, left, top, width]) => ({
      from: Number(left),
      to: Number(left) + Number(width),
      top
    }));

    expect(badges).toHaveLength(6);
    for (const [i, a] of badges.entries()) {
      expect(a.to).toBeLessThanOrEqual(100);
      // Its number fits it on a 320px phone: the scale is some 250px there, a digit 7px.
      expect((a.to - a.from) * 2.5).toBeGreaterThan(String(first).length * 7);
      for (const b of badges.slice(i + 1)) if (a.top === b.top) expect(b.from).toBeGreaterThanOrEqual(a.to);
    }
    expect(html).not.toMatch(/min-w-/);
  });

  it("names the export steps and their status", () => {
    const html = inRussian(
      <BalancerOperationDialog
        open
        onOpenChange={noop}
        title="Экспорт в турнир"
        description="—"
        steps={createOperationSteps(EXPORT_TO_TOURNAMENT_STEPS)}
        isRunning={false}
        summary={null}
        error="boom"
        onRetry={noop}
      />
    );

    expect(html).toContain(ru.balancerTool.page.operation.steps.validate.label);
    expect(html).toContain(ru.balancerTool.page.operation.stepStatus.pending);
    expect(html).toContain(ru.common.retry);
    expect(html).toContain(ru.common.close);
    for (const english of ["Validate selected balance", "Pending", "Retry", "Close"]) {
      expect(html).not.toContain(english);
    }
  });
});
