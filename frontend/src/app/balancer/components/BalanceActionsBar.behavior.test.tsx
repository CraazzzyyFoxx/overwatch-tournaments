// The balance actions speak the reader's language: their words come from the
// message catalogs, not from English literals in the component.
import { NextIntlClientProvider } from "next-intl";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import en from "@/i18n/messages/en.json";
import ru from "@/i18n/messages/ru.json";

import { BalanceActionsBar } from "./BalanceActionsBar";

const noop = () => {};

function render(messages: typeof en, locale: string, state: { saved?: boolean; exported?: boolean } = {}) {
  return renderToStaticMarkup(
    <NextIntlClientProvider locale={locale} messages={messages}>
      <BalanceActionsBar
        isSavePending={false}
        isExportPending={false}
        isBalanceSaved={state.saved ?? false}
        isBalanceExported={state.exported ?? false}
        canExportRanks
        isExportRanksPending={false}
        onSaveBalance={noop}
        onExportBalance={noop}
        onExportRanks={noop}
        onDownloadJson={noop}
        onCopyNames={noop}
        onScreenshot={noop}
      />
    </NextIntlClientProvider>
  );
}

describe("BalanceActionsBar", () => {
  it("names every action in Russian for a Russian reader", () => {
    const html = render(ru, "ru");
    const actions = ru.balancerTool.actions;

    for (const label of [actions.save, actions.export, actions.advanced]) {
      expect(html).toContain(label);
    }
    for (const english of [">Save<", "Export to tournament", "More actions"]) {
      expect(html).not.toContain(english);
    }
  });

  it("keeps the export's full name for a screen reader where only the short word fits", () => {
    expect(render(en, "en").match(/aria-label="Export to tournament"/g)).toHaveLength(1);
  });

  it("says a saved and exported balance is done, and why the button is off", () => {
    const html = render(ru, "ru", { saved: true, exported: true });
    const actions = ru.balancerTool.actions;

    expect(html).toContain(actions.saved);
    expect(html).toContain(actions.exported);
    expect(html).toContain(`title="${actions.savedHint}"`);
    expect(html).toContain(`title="${actions.exportedHint}"`);
  });
});
