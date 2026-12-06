import {
  brandFound,
  pickPlausibleCandidate,
  type FoodQuery,
  type FoodSearchRun,
  type SearchLocale,
} from "../fatsecret/search.ts";
import { choosePortion } from "../fatsecret/portion.ts";
import type { FoodSearchItem, FoodServing } from "../fatsecret/types.ts";
import type { MatchRequestItem, MealInput, ParsedResponse } from "../gemini/food.ts";
import { fatsecretDayInt, guessMeal, type Meal } from "../utils/date.ts";
import { logger } from "../utils/logger.ts";

export type ItemResult =
  | {
      status: "logged";
      nameRu: string;
      grams: number;
      unit: "g" | "ml";
      matchedFoodName: string;
      brandName: string | null;
      entryId: string;
      calories: number | null;
      protein: number | null;
      fat: number | null;
      carbs: number | null;
      /** Named brand was not in FatSecret; the row is the closest generic. */
      substitute?: boolean;
    }
  | { status: "no_match"; nameRu: string; grams: number }
  | { status: "no_gram_serving"; nameRu: string; grams: number; matchedFoodName: string }
  | { status: "error"; nameRu: string; grams: number; errorMessage: string };

export interface LogMealResult {
  items: ItemResult[];
  meal?: Meal;
  clarificationNeeded?: string;
}

export interface DiaryFood {
  foodName: string;
  brandName: string | null;
  servings: FoodServing[];
}

export interface DiaryClient {
  searchForItem(query: FoodQuery): Promise<FoodSearchRun>;
  getFood(foodId: string, locale: SearchLocale | null): Promise<DiaryFood>;
  createFoodEntry(args: {
    foodId: string;
    servingId: string;
    numberOfUnits: number;
    meal: Meal;
    dayInt: number;
    entryName?: string;
  }): Promise<string>;
  deleteFoodEntry(foodEntryId: string): Promise<void>;
}

export interface MealParser {
  extractMeal(input: MealInput): Promise<ParsedResponse>;
  matchBestCandidates(
    items: MatchRequestItem[],
    candidatesByItem: FoodSearchItem[][]
  ): Promise<(string | null)[]>;
}

export interface LogMealOptions {
  timezone: string;
  now?: Date;
}

export async function logMeal(
  input: MealInput,
  gemini: MealParser,
  fatsecret: DiaryClient,
  options: LogMealOptions
): Promise<LogMealResult> {
  const extracted = await gemini.extractMeal(input);
  if (extracted.items.length === 0) {
    logger.info("[pipeline] no food items extracted", {
      clarificationNeeded: extracted.clarification_needed,
    });
    return { items: [], clarificationNeeded: extracted.clarification_needed ?? undefined };
  }

  const found = await Promise.all(
    extracted.items.map((item) =>
      fatsecret
        .searchForItem({
          queryRu: item.food_query_ru,
          queryEn: item.food_query_en,
          brand: item.brand,
        })
        .catch((err: unknown) => {
          logger.error(`[pipeline] foods.search failed for "${item.food_query_ru}"`, err);
          return { foods: [], locale: null } satisfies FoodSearchRun;
        })
    )
  );

  const queries = extracted.items.map(
    (item): FoodQuery => ({
      queryRu: item.food_query_ru,
      queryEn: item.food_query_en,
      brand: item.brand,
    })
  );
  const chosenFoodIds: (string | null)[] = queries.map((query, index) => {
    const foods = found[index]?.foods ?? [];
    if (!query.brand || brandFound(foods, query.brand)) return null;
    return pickPlausibleCandidate(foods, query)?.food_id ?? null;
  });
  const pending = queries.flatMap((query, index) => {
    const foods = found[index]?.foods ?? [];
    if (chosenFoodIds[index] || foods.length === 0) return [];
    return [{ index, query, foods }];
  });
  if (pending.length > 0) {
    try {
      const matched = await gemini.matchBestCandidates(
        pending.map((row) => ({
          queryRu: row.query.queryRu,
          queryEn: row.query.queryEn,
          nameRu: extracted.items[row.index]!.food_name_ru,
          brand: row.query.brand,
          grams: extracted.items[row.index]!.grams,
          portionNote: extracted.items[row.index]!.portion_note,
        })),
        pending.map((row) => row.foods)
      );
      pending.forEach((row, position) => {
        chosenFoodIds[row.index] = matched[position] ?? null;
      });
    } catch (err) {
      logger.warn("[pipeline] Gemini match failed, using a local food choice", {
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }
  for (let i = 0; i < queries.length; i++) {
    if (chosenFoodIds[i]) continue;
    chosenFoodIds[i] = pickPlausibleCandidate(found[i]?.foods ?? [], queries[i]!)?.food_id ?? null;
  }

  const meal = extracted.meal ?? guessMeal(options.timezone, options.now);
  const dayInt = fatsecretDayInt(options.timezone, options.now);
  logger.info("[pipeline] diary target", { meal, dayInt, timezone: options.timezone });

  const results: ItemResult[] = [];
  for (let i = 0; i < extracted.items.length; i++) {
    const item = extracted.items[i]!;
    const foodId = chosenFoodIds[i];
    if (!foodId) {
      logger.warn("[pipeline] no food_id chosen", {
        nameRu: item.food_name_ru,
        queryRu: item.food_query_ru,
        grams: item.grams,
      });
      results.push({ nameRu: item.food_name_ru, grams: item.grams, status: "no_match" });
      continue;
    }

    try {
      const food = await fatsecret.getFood(foodId, found[i]?.locale ?? null);
      const portion = choosePortion(food.servings, item.grams);
      if (!portion) {
        logger.warn("[pipeline] choosePortion found no gram or ml serving", {
          nameRu: item.food_name_ru,
          grams: item.grams,
          servingUnits: food.servings.map((serving) => serving.metric_serving_unit ?? null),
        });
        results.push({
          nameRu: item.food_name_ru,
          grams: item.grams,
          status: "no_gram_serving",
          matchedFoodName: food.foodName,
        });
        continue;
      }

      logger.info("[pipeline] choosePortion", {
        nameRu: item.food_name_ru,
        grams: item.grams,
        servingId: portion.servingId,
        numberOfUnits: portion.numberOfUnits,
        unit: portion.unit,
        calories: portion.calories,
      });
      const entryId = await fatsecret.createFoodEntry({
        foodId,
        servingId: portion.servingId,
        numberOfUnits: portion.numberOfUnits,
        meal,
        dayInt,
        entryName: item.food_name_ru,
      });
      const substitute = Boolean(item.brand && !brandFound(
        [{
          food_id: foodId,
          food_name: food.foodName,
          food_type: "Generic",
          food_description: "",
          brand_name: food.brandName ?? undefined,
        }],
        item.brand
      ));
      results.push({
        nameRu: item.food_name_ru,
        grams: item.grams,
        unit: portion.unit,
        status: "logged",
        matchedFoodName: food.foodName,
        brandName: food.brandName,
        entryId,
        calories: portion.calories,
        protein: portion.protein,
        fat: portion.fat,
        carbs: portion.carbs,
        ...(substitute ? { substitute: true } : {}),
      });
    } catch (err) {
      logger.error(`[pipeline] Failed to log "${item.food_name_ru}"`, err);
      results.push({
        nameRu: item.food_name_ru,
        grams: item.grams,
        status: "error",
        errorMessage: err instanceof Error ? err.message : String(err),
      });
    }
  }

  logger.info("[pipeline] done", { items: results });
  return { items: results, meal };
}
