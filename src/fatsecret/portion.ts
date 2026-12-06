import type { FoodServing } from "./types.ts";

export interface PortionChoice {
  servingId: string;
  numberOfUnits: number;
  amount: number;
  unit: "g" | "ml";
  calories: number | null;
  protein: number | null;
  fat: number | null;
  carbs: number | null;
}

function gramsPerApiUnit(serving: FoodServing): number | null {
  const metric = Number.parseFloat(serving.metric_serving_amount ?? "");
  const units = Number.parseFloat(serving.number_of_units ?? "1");
  if (!(metric > 0) || !(units > 0)) return null;
  return metric / units;
}

function roundUnits(value: number): number {
  return Math.round(value * 10_000) / 10_000;
}

function scale(raw: string | undefined, factor: number, decimals: number): number | null {
  if (raw == null || raw.trim() === "") return null;
  const value = Number(raw);
  if (!Number.isFinite(value)) return null;
  const places = 10 ** decimals;
  return Math.round(value * factor * places) / places;
}

/**
 * Prefer a gram serving. If the food is only published in millilitres, log the
 * requested grams as millilitres (1 g ≈ 1 ml) so drinks still land in the diary.
 *
 * FatSecret's diary weight is
 * `number_of_units * (metric_serving_amount / serving.number_of_units)`.
 * A "100 g" row is often `{ metric: 100, number_of_units: 100 }`, so 120 g is
 * 120 units, not 1.2. Nutrient fields on the serving describe that full serving,
 * so they scale by `sentUnits / serving.number_of_units`.
 */
export function choosePortion(servings: FoodServing[], grams: number): PortionChoice | null {
  if (!(grams > 0)) return null;
  const metric = servings.filter((serving) => {
    const unit = serving.metric_serving_unit;
    return (unit === "g" || unit === "ml") && gramsPerApiUnit(serving) !== null;
  });
  const gramsOnly = metric.filter((serving) => serving.metric_serving_unit === "g");
  const pool = gramsOnly.length > 0 ? gramsOnly : metric.filter((s) => s.metric_serving_unit === "ml");
  const unit: "g" | "ml" = gramsOnly.length > 0 ? "g" : "ml";
  const chosen =
    pool.find((serving) => serving.measurement_description === unit) ?? pool[0];
  if (!chosen) return null;
  const perUnit = gramsPerApiUnit(chosen);
  if (perUnit == null) return null;
  const numberOfUnits = roundUnits(grams / perUnit);
  const baseline = Number.parseFloat(chosen.number_of_units ?? "1");
  const factor = baseline > 0 ? numberOfUnits / baseline : numberOfUnits;
  return {
    servingId: chosen.serving_id,
    numberOfUnits,
    amount: grams,
    unit,
    calories: scale(chosen.calories, factor, 0),
    protein: scale(chosen.protein, factor, 1),
    fat: scale(chosen.fat, factor, 1),
    carbs: scale(chosen.carbohydrate, factor, 1),
  };
}
