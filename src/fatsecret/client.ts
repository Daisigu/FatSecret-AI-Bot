import { createOAuth1, buildSignedApiBody, type Token } from "./oauth1.ts";
import type {
  FoodEntryCreateResponse,
  FoodGetResponse,
  FoodSearchItem,
  FoodSearchResponse,
  FoodServing,
} from "./types.ts";
import {
  buildFoodGetParams,
  buildFoodSearchParams,
  collectFoodCandidates,
  isLocaleRejected,
  localizationProblem,
  type FoodQuery,
  type FoodSearchRun,
  type SearchLocale,
} from "./search.ts";
import type { Meal } from "../utils/date.ts";
import { fetchJson } from "../utils/http.ts";
import { logger } from "../utils/logger.ts";

const API_URL = "https://platform.fatsecret.com/rest/server.api";
const SEARCH_RESULTS = 15;

const DEFAULT_LOCALE: SearchLocale = { region: "RU", language: "ru" };
const DEFAULT_FALLBACK: SearchLocale = { region: "US", language: "en" };

export class FatSecretClient {
  private oauth: ReturnType<typeof createOAuth1>;
  private token: Token;
  private preferred: SearchLocale;
  private fallback: SearchLocale;
  private localeWarned = false;
  private unlocalizedWarned = false;

  constructor(
    consumerKey: string,
    consumerSecret: string,
    accessToken: string,
    accessTokenSecret: string,
    locales?: { preferred?: SearchLocale; fallback?: SearchLocale }
  ) {
    this.oauth = createOAuth1(consumerKey, consumerSecret);
    this.token = { key: accessToken, secret: accessTokenSecret };
    this.preferred = locales?.preferred ?? DEFAULT_LOCALE;
    this.fallback = locales?.fallback ?? DEFAULT_FALLBACK;
  }

  private async call<T>(params: Record<string, string>): Promise<T> {
    const body = buildSignedApiBody(
      this.oauth,
      { format: "json", ...params },
      this.token
    );
    const data = await fetchJson<T & { error?: { code: string; message: string } }>(API_URL, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body,
    });
    if (data.error) {
      throw new Error(`FatSecret API error ${data.error.code}: ${data.error.message}`);
    }
    return data;
  }

  private noteLocaleRejected(region: string | undefined): void {
    if (this.localeWarned) return;
    this.localeWarned = true;
    logger.warn(
      `FatSecret rejected region ${region ?? "RU"} (error 208). Localization is Premier and defaults to the US database when region is omitted. Enable this region on the FatSecret application.`
    );
  }

  private noteUnlocalized(sample: string): void {
    if (this.unlocalizedWarned) return;
    this.unlocalizedWarned = true;
    logger.warn(
      `FatSecret accepted region ${this.preferred.region} language ${this.preferred.language} but returned only Latin food names (${sample}). Error 208 was not returned. Premier localization is not applied, so these are the default US foods. Enable this region on the FatSecret application.`
    );
  }

  /** One search at startup. 208 or Latin-only names are logged once. */
  async probeLocalization(): Promise<void> {
    if (!this.token.key) return;
    try {
      const foods = await this.searchFoods("молоко", 5, this.preferred);
      if (localizationProblem(this.preferred, foods) === "unlocalized") {
        this.noteUnlocalized(foods.slice(0, 3).map((food) => food.food_name).join(", ") || "молоко");
      }
    } catch (error) {
      if (isLocaleRejected(error)) {
        this.noteLocaleRejected(this.preferred.region);
        return;
      }
      logger.warn("[pipeline] FatSecret locale probe failed", {
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  /** foods.search — region and language together, or neither after a 208. */
  async searchFoods(
    query: string,
    maxResults = SEARCH_RESULTS,
    locale?: SearchLocale | null
  ): Promise<FoodSearchItem[]> {
    const data = await this.call<FoodSearchResponse>(buildFoodSearchParams(query, maxResults, locale));
    const food = data.foods?.food;
    const items = !food ? [] : Array.isArray(food) ? food : [food];
    logger.info("[pipeline] FatSecret foods.search", {
      query,
      region: locale?.region ?? null,
      language: locale?.language ?? null,
      maxResults,
      totalResults: data.foods?.total_results ?? null,
      candidates: items.map((item) => ({
        food_id: item.food_id,
        food_name: item.food_name,
        food_type: item.food_type,
        brand_name: item.brand_name ?? null,
        food_description: item.food_description,
      })),
    });
    return items;
  }

  async searchForItem(query: FoodQuery): Promise<FoodSearchRun> {
    const result = await collectFoodCandidates(
      query,
      this.preferred,
      this.fallback,
      SEARCH_RESULTS,
      async ({ query: expression, locale }) => {
        try {
          return await this.searchFoods(expression, SEARCH_RESULTS, locale);
        } catch (error) {
          if (isLocaleRejected(error)) this.noteLocaleRejected(locale?.region);
          throw error;
        }
      }
    );
    logger.info("[pipeline] FatSecret search chosen", {
      queryRu: query.queryRu,
      queryEn: query.queryEn,
      brand: query.brand,
      region: result.locale?.region ?? null,
      language: result.locale?.language ?? null,
      unlocalized: result.unlocalized ?? false,
      sources: result.sources ?? [],
      foodIds: result.foods.map((item) => item.food_id),
    });
    if (result.unlocalized) {
      this.noteUnlocalized(result.foods.slice(0, 3).map((item) => item.food_name).join(", "));
    }
    return result;
  }

  /** food.get.v4 — same region as the search that returned this food_id. */
  async getFood(foodId: string, locale?: SearchLocale | null): Promise<{
    foodId: string;
    foodName: string;
    foodType: string | null;
    brandName: string | null;
    servings: FoodServing[];
  }> {
    try {
      return await this.getFoodOnce(foodId, locale);
    } catch (error) {
      if (locale && isLocaleRejected(error)) {
        this.noteLocaleRejected(locale.region);
        return this.getFoodOnce(foodId, null);
      }
      throw error;
    }
  }

  private async getFoodOnce(foodId: string, locale?: SearchLocale | null): Promise<{
    foodId: string;
    foodName: string;
    foodType: string | null;
    brandName: string | null;
    servings: FoodServing[];
  }> {
    const data = await this.call<FoodGetResponse>(buildFoodGetParams(foodId, locale));
    const raw = data.food?.servings?.serving;
    const servings = raw ? (Array.isArray(raw) ? raw : [raw]) : [];
    const result = {
      foodId: data.food?.food_id ?? foodId,
      foodName: data.food?.food_name ?? "",
      foodType: data.food?.food_type ?? null,
      brandName: data.food?.brand_name ?? null,
      servings,
    };
    logger.info("[pipeline] FatSecret food.get.v4", {
      requestedFoodId: foodId,
      region: locale?.region ?? null,
      language: locale?.language ?? null,
      foodId: result.foodId,
      foodName: result.foodName,
      foodType: result.foodType,
      brandName: result.brandName,
      servings: servings.map((s) => ({
        serving_id: s.serving_id,
        serving_description: s.serving_description,
        metric_serving_amount: s.metric_serving_amount ?? null,
        metric_serving_unit: s.metric_serving_unit ?? null,
        number_of_units: s.number_of_units ?? null,
        measurement_description: s.measurement_description ?? null,
        calories: s.calories ?? null,
      })),
    });
    return result;
  }

  /** food_entry.delete — removes one diary row for the authorized user. */
  async deleteFoodEntry(foodEntryId: string): Promise<void> {
    logger.info("[pipeline] FatSecret food_entry.delete request", { foodEntryId });
    await this.call({ method: "food_entry.delete", food_entry_id: foodEntryId });
  }

  /** food_entry.create — logs a diary entry for the currently authorized user. */
  async createFoodEntry(args: {
    foodId: string;
    servingId: string;
    numberOfUnits: number;
    meal: Meal;
    dayInt: number;
    entryName?: string;
  }): Promise<string> {
    const payload = {
      method: "food_entry.create",
      food_id: args.foodId,
      food_entry_name: args.entryName ?? "",
      serving_id: args.servingId,
      number_of_units: String(args.numberOfUnits),
      meal: args.meal,
      date: String(args.dayInt),
    };
    logger.info("[pipeline] FatSecret food_entry.create request", payload);
    const data = await this.call<FoodEntryCreateResponse>(payload);
    const id = data.food_entry_id?.value;
    if (!id) {
      logger.error("[pipeline] Unexpected food_entry.create response", data);
      throw new Error("FatSecret did not return a food_entry_id");
    }
    logger.info("[pipeline] FatSecret food_entry.create response", {
      food_entry_id: id,
      raw: data,
    });
    return id;
  }
}
