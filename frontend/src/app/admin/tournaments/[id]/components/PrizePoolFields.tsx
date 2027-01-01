"use client";

import { Plus, X } from "lucide-react";
import { useTranslations } from "next-intl";

import { Button } from "@craazzzyyfoxx/admin-kit/ui/button";
import { Input } from "@craazzzyyfoxx/admin-kit/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from "@craazzzyyfoxx/admin-kit/ui/select";
import { SettingRow } from "@/components/kit/SettingRow";
import { NumberInput } from "@/components/ui/number-input";
import { useFormatter } from "@/lib/datetime/client";
import { PRIZE_CURRENCIES, prizeAmount, repeatedPlace, splitTotal } from "@/lib/tournament/prizes";
import type { PrizeCurrency } from "@/types/tournament.types";
import { normalizePrizePool, type PrizePlaceForm, type PrizePoolForm } from "./tournamentWorkspace.helpers";

// The bounds of `src/schemas/prize.py`.
const MAX_AMOUNT = 1_000_000_000;
const MAX_PLACE = 1000;
const MAX_ROWS = 32;
const MAX_TEXT = 120;

/** The pool's total and its split by place; the split is optional and may disagree with the total. */
export function PrizePoolFields({
  pool,
  disabled,
  onChange
}: Readonly<{
  pool: PrizePoolForm;
  disabled: boolean;
  onChange: (next: PrizePoolForm) => void;
}>) {
  const t = useTranslations("adminTournament.prizes");
  const format = useFormatter();
  const money = (amount: number) => prizeAmount(format, amount, pool.currency);

  const patchPlace = (index: number, next: Partial<PrizePlaceForm>) =>
    onChange({
      ...pool,
      places: pool.places.map((row, i) => (i === index ? { ...row, ...next } : row))
    });

  const nextPlace = Math.max(0, ...pool.places.map((row) => row.place_to)) + 1;
  const filled = normalizePrizePool(pool)?.places ?? [];
  const repeated = repeatedPlace(filled);
  const split = splitTotal(filled);
  const left = pool.amount !== null && split > 0 ? pool.amount - split : null;

  return (
    <>
      <SettingRow htmlFor="settings-prize-amount" label={t("total")} hint={t("totalHint")}>
        <div className="flex w-full gap-2">
          <NumberInput
            id="settings-prize-amount"
            value={pool.amount}
            min={1}
            max={MAX_AMOUNT}
            integer
            disabled={disabled}
            className="min-w-0 flex-1"
            onValueChange={(amount) => onChange({ ...pool, amount })}
          />
          <Select
            value={pool.currency}
            disabled={disabled}
            onValueChange={(currency) =>
              onChange({ ...pool, currency: currency as PrizeCurrency })
            }
          >
            <SelectTrigger aria-label={t("currency")} className="w-24">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {PRIZE_CURRENCIES.map((currency) => (
                <SelectItem key={currency} value={currency}>
                  {currency}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      </SettingRow>

      <SettingRow
        anchor="settings-prize-split"
        label={t("split")}
        hint={t("splitHint")}
        stacked
        error={repeated === null ? undefined : t("repeated", { place: repeated })}
      >
        <div className="flex w-full flex-col gap-3">
          {pool.places.length > 0 ? (
            <ul className="flex flex-col gap-3 @md:gap-2">
              {pool.places.map((row, index) => (
                <li key={index} className="flex flex-wrap items-center gap-2">
                  <NumberInput
                    aria-label={t("placeFrom")}
                    value={row.place_from}
                    min={1}
                    max={MAX_PLACE}
                    integer
                    disabled={disabled}
                    className="w-16"
                    onValueChange={(value) => {
                      const from = value ?? 1;
                      patchPlace(index, {
                        place_from: from,
                        // A single place stays single; a range never ends before it starts.
                        place_to: row.place_to === row.place_from ? from : Math.max(from, row.place_to)
                      });
                    }}
                  />
                  <span aria-hidden className="text-muted-foreground">
                    –
                  </span>
                  <NumberInput
                    aria-label={t("placeTo")}
                    value={row.place_to}
                    min={row.place_from}
                    max={MAX_PLACE}
                    integer
                    disabled={disabled}
                    className="w-16"
                    onValueChange={(value) => patchPlace(index, { place_to: value ?? row.place_from })}
                  />
                  <NumberInput
                    aria-label={t("amount", { currency: pool.currency })}
                    placeholder={t("amount", { currency: pool.currency })}
                    value={row.amount}
                    min={1}
                    max={MAX_AMOUNT}
                    integer
                    disabled={disabled}
                    className="w-32"
                    onValueChange={(amount) => patchPlace(index, { amount })}
                  />
                  <Input
                    aria-label={t("text")}
                    placeholder={t("textPlaceholder")}
                    value={row.text}
                    maxLength={MAX_TEXT}
                    disabled={disabled}
                    className="min-w-40 flex-1"
                    onChange={(event) => patchPlace(index, { text: event.target.value })}
                  />
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    disabled={disabled}
                    aria-label={t("removePlace")}
                    title={t("removePlace")}
                    onClick={() =>
                      onChange({ ...pool, places: pool.places.filter((_, i) => i !== index) })
                    }
                  >
                    <X aria-hidden />
                  </Button>
                </li>
              ))}
            </ul>
          ) : null}
          <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={disabled || pool.places.length >= MAX_ROWS || nextPlace > MAX_PLACE}
              onClick={() =>
                onChange({
                  ...pool,
                  places: [
                    ...pool.places,
                    { place_from: nextPlace, place_to: nextPlace, amount: null, text: "" }
                  ]
                })
              }
            >
              <Plus aria-hidden />
              {t("addPlace")}
            </Button>
            {left ? (
              <p role="status" className="aqt-tnum text-caption text-muted-foreground">
                {left > 0
                  ? t("left", { amount: money(left) })
                  : t("over", { amount: money(-left) })}
              </p>
            ) : null}
          </div>
        </div>
      </SettingRow>
    </>
  );
}
