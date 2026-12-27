// @vitest-environment happy-dom
//
// The per-role weights are one knob holding a table, and what leaves the drawer
// is a PARTIAL override: the server merges it field by field over its own
// defaults, so echoing the whole table back would freeze today's numbers onto
// this tournament and silently ignore every later default change.
import { NextIntlClientProvider } from "next-intl";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { beforeEach, describe, expect, it, vi } from "vitest";

import en from "@/i18n/messages/en.json";
import ru from "@/i18n/messages/ru.json";
import type { BalancerConfig, BalancerConfigField } from "@/types/balancer.types";

import { BalancerConfigDrawer, weightLevel } from "./BalancerConfigDrawer";

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean;
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
globalThis.ResizeObserver ??= class {
  observe() {}
  unobserve() {}
  disconnect() {}
} as unknown as typeof ResizeObserver;

const ROLE_FIELD: BalancerConfigField = {
  key: "role_settings",
  label: "Role weights",
  description: "Per-role weights",
  type: "roles",
  group: "Quality weights",
  default: {
    tank: { impact: 1.4, line_gap_weight: 0.8 },
    damage: { impact: 1, line_gap_weight: 0 },
    support: { impact: 1.1, line_gap_weight: 0 },
  },
  limits: null,
  columns: [
    { key: "impact", label: "Impact", description: "d", limits: { min: 0, max: 10000 } },
    { key: "line_gap_weight", label: "Line gap", description: "d", limits: { min: 0, max: 10000 } },
  ],
};

const number = (key: string, value: number, min: number, max: number): BalancerConfigField => ({
  key,
  label: key,
  description: key,
  type: Number.isInteger(value) ? "integer" : "float",
  group: "Strategy",
  default: value,
  limits: { min, max },
});
const PRESETS: Record<string, BalancerConfig> = { DEFAULT: {}, COMBINED: { island_count: 8 } };

const onChange = vi.fn();

async function mount(
  config: BalancerConfig,
  roleCodes: string[] | null = null,
  locale: "en" | "ru" = "en",
  fields: BalancerConfigField[] = [ROLE_FIELD],
  tab: "main" | "even" | "search" = "even",
) {
  const container = document.createElement("div");
  document.body.appendChild(container);
  await act(async () => {
    createRoot(container).render(
      <NextIntlClientProvider locale={locale} messages={locale === "en" ? en : ru}>
        <BalancerConfigDrawer
          open
          onOpenChange={() => {}}
          fields={fields}
          config={config}
          presets={PRESETS}
          presetOptions={["DEFAULT", "COMBINED"]}
          selectedPreset="CUSTOM"
          selectedPresetLabel="Default"
          onSelectPreset={() => {}}
          dirty
          saving={false}
          onChange={onChange}
          onSave={() => {}}
          onReset={() => {}}
          onCancel={() => {}}
          roleCodes={roleCodes}
          divisionGrid={{ tiers: [] }}
          topRank={5000}
        />
      </NextIntlClientProvider>,
    );
  });
  const label = (locale === "en" ? en : ru).balancerTool.playerEdit.config.tabs[tab];
  await act(async () => {
    [...document.querySelectorAll("[role=tab]")]
      .find((node) => node.textContent?.startsWith(label))
      ?.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, button: 0 }));
  });
}

/** The sheet portals into the body, so the cells are not under the container. */
function cell(role: string, column: string) {
  const input = document.querySelector<HTMLInputElement>(`#config-role_settings-${role}-${column}`);
  if (!input) throw new Error(`Expected the ${role}/${column} cell`);
  return input;
}

const nativeValueSetter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;

async function typeInto(input: HTMLInputElement, value: string) {
  await act(async () => {
    nativeValueSetter?.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

beforeEach(() => {
  document.body.innerHTML = "";
  onChange.mockReset();
});

describe("BalancerConfigDrawer role weights", () => {
  it("renders one row per role the backend declares while the shape is unknown", async () => {
    await mount({});

    expect(cell("tank", "impact").value).toBe("1.4");
    expect(cell("damage", "line_gap_weight").value).toBe("0");
    expect(cell("support", "impact").value).toBe("1.1");
    expect(document.querySelector("#config-role_settings-flex-impact")).toBeNull();
  });

  it("offers a row only for the roles the tournament's roster shape fields", async () => {
    await mount({}, ["tank", "damage"]);

    expect(cell("tank", "impact").value).toBe("1.4");
    expect(cell("damage", "impact").value).toBe("1");
    expect(document.querySelector("#config-role_settings-support-impact")).toBeNull();
  });

  it("keeps a stored weight for a role the shape leaves out", async () => {
    await mount({ role_settings: { support: { impact: 2 } } }, ["tank", "damage"]);

    await typeInto(cell("tank", "impact"), "3");

    // The support row is not rendered, so nothing can edit it -- and nothing
    // may quietly drop it either.
    expect(onChange).toHaveBeenLastCalledWith({
      role_settings: { support: { impact: 2 }, tank: { impact: 3 } },
    });
  });

  it("stores only the edited cell, not a copy of the whole table", async () => {
    await mount({ role_settings: ROLE_FIELD.default });

    await typeInto(cell("tank", "line_gap_weight"), "0.25");

    expect(onChange).toHaveBeenLastCalledWith({ role_settings: { tank: { line_gap_weight: 0.25 } } });
  });

  it("drops a cell put back to its default instead of pinning it", async () => {
    await mount({ role_settings: { tank: { line_gap_weight: 0.25 } } });

    await typeInto(cell("tank", "line_gap_weight"), "0.8");

    expect(onChange).toHaveBeenLastCalledWith({ role_settings: undefined });
  });
});

describe("BalancerConfigDrawer copy", () => {
  it("reads Russian under the ru catalog, the knob's label included", async () => {
    await mount({}, null, "ru");
    const text = document.body.textContent ?? "";

    expect(text).toContain("Настройки балансировщика");
    expect(text).toContain("Важность ролей");
    expect(text).toContain("Каждая роль");
    expect(text).toContain("Важность");
    expect(text).toContain("Сохранить");
    expect(text).not.toContain("Balancer settings");
    expect(text).not.toContain("Role weights");
    expect(text).not.toContain("Impact");
  });

  it("keeps the server's copy for a knob the catalog does not know yet", async () => {
    const fresh: BalancerConfigField = {
      key: "brand_new_knob",
      label: "Brand new knob",
      description: "Server-side help text",
      type: "integer",
      group: "Strategy",
      default: 3,
      limits: { min: 0, max: 10 },
    };
    await mount({}, null, "ru", [fresh], "search");
    const text = document.body.textContent ?? "";

    expect(text).toContain("Brand new knob");
    expect(text).toContain("Server-side help text");
  });
});

const press = (name: string) =>
  act(async () => {
    const button = [...document.querySelectorAll<HTMLButtonElement>("button")].find(
      (node) => node.textContent === name || node.getAttribute("aria-label") === name
    );
    if (!button) throw new Error(`Expected the "${name}" button`);
    button.click();
  });

describe("BalancerConfigDrawer settings", () => {
  it("sets a weight by its level, as a share of the default", async () => {
    const weight = { ...number("max_team_gap_weight", 1.5, 0, 10000), group: "Quality weights" as const };
    await mount({ max_team_gap_weight: 1.5 }, null, "en", [weight]);
    await press("High");

    expect(onChange).toHaveBeenLastCalledWith({ max_team_gap_weight: 3 });
  });

  it("reads an exact weight as the nearest level", () => {
    expect([0, 0.5, 0.8, 1.5, 2.5, 6].map((value) => weightLevel(value, 1))).toEqual([
      "off",
      "weak",
      "normal",
      "strong",
      "strong",
      "max",
    ]);
  });

  it("sets the whole search together, and shows it as custom once one number differs", async () => {
    const fields = [number("island_count", 6, 1, 64), number("generation_count", 400, 10, 5000)];
    await mount({ generation_count: 500 }, null, "en", fields, "main");
    expect(document.querySelector("[role=radio][aria-checked=true]")?.textContent).toBe("Custom");
    await press("Thorough");

    expect(onChange).toHaveBeenLastCalledWith({ island_count: 8, generation_count: 400 });
  });

  it("puts one setting back to its default", async () => {
    await mount({ island_count: 9 }, null, "en", [number("island_count", 6, 1, 64)], "search");
    expect(document.body.textContent).toContain("Changed. Default: 6");
    await press("Restore the default: Independent searches");

    expect(onChange).toHaveBeenLastCalledWith({ island_count: 6 });
  });

  it("shows the low-rank threshold in the ranks of the pool, and lets it be typed anew", async () => {
    // The solver scales a pool whose best rank is 5000 down to 3500.
    await mount({ low_rank_threshold: 1400 }, null, "en", [number("low_rank_threshold", 0, 0, 10000)], "main");
    const input = document.querySelector<HTMLInputElement>("#config-low_rank_threshold")!;
    expect(input.value).toBe("2000");
    await typeInto(input, "");
    expect(onChange).not.toHaveBeenCalled();
    await typeInto(input, "1500");

    expect(onChange).toHaveBeenLastCalledWith({ low_rank_threshold: 1050 });
  });

  it("takes the time limit in seconds", async () => {
    await mount({}, null, "en", [number("time_limit_ms", 600000, 100, 600000)], "search");
    const input = document.querySelector<HTMLInputElement>("#config-time_limit_ms")!;
    expect(input.value).toBe("600");
    await typeInto(input, "90.5");

    expect(onChange).toHaveBeenLastCalledWith({ time_limit_ms: 90500 });
  });

  it("does not save limits of the swap rate that contradict each other", async () => {
    const fields = [number("mutation_rate_min", 0.15, 0, 1), number("mutation_rate_max", 0.65, 0, 1)];
    await mount({ mutation_rate_min: 0.9 }, null, "en", fields, "search");
    const save = [...document.querySelectorAll("button")].find((node) => node.textContent === "Save");

    expect(save?.disabled).toBe(true);
    expect(document.body.textContent).toContain(en.balancerTool.playerEdit.config.rateOrder);
  });

  it("finds a setting on any tab", async () => {
    await mount({}, null, "en", [ROLE_FIELD, number("island_count", 6, 1, 64)], "main");
    await typeInto(document.querySelector<HTMLInputElement>("input[type=search], input[placeholder='Find a setting']")!, "independent");

    expect(document.querySelector("#config-island_count")).not.toBeNull();
    expect(document.querySelector("#config-role_settings-tank-impact")).toBeNull();
  });
});
