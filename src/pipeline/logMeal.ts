import type { FoodQuery, FoodSearchRun, SearchLocale } from "../fatsecret/search.ts";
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

  const chosenFoodIds = await gemini.matchBestCandidates(
    extracted.items.map((item) => ({
      queryRu: item.food_query_ru,
      queryEn: item.food_query_en,
      nameRu: item.food_name_ru,
      brand: item.brand,
      grams: item.grams,
      portionNote: item.portion_note,
    })),
    found.map((hit) => hit.foods)
  );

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
