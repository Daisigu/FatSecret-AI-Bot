import type { FoodSearchItem } from "./types.ts";

/**
 * FatSecret treats a missing `region` as US and ignores `language` unless
 * `region` is set (foods.search and food.get, localization guide).
 * Russian and CIS foods are returned for region RU with language ru.
 */
export interface SearchLocale {
  region: string;
  language: string;
}

export interface FoodQuery {
  queryRu: string;
  queryEn: string;
  brand: string | null;
}

export interface PlannedSearch {
  query: string;
  locale: SearchLocale;
  phase: "region" | "fallback";
}

export function normalizeFoodText(value: string): string {
  return value
    .toLowerCase()
    .replace(/ё/g, "е")
    .replace(/[^a-zа-я0-9]+/gi, " ")
    .trim()
    .replace(/\s+/g, " ");
}

export function isLocaleRejected(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return /\b208\b/.test(message) || /invalid region/i.test(message);
}

export function planFoodSearches(
  query: FoodQuery,
  preferred: SearchLocale,
  fallback: SearchLocale
): PlannedSearch[] {
  const steps: PlannedSearch[] = [];
  const ru = query.queryRu.trim();
  const en = query.queryEn.trim();
  if (ru) steps.push({ query: ru, locale: preferred, phase: "region" });
  if (en && normalizeFoodText(en) !== normalizeFoodText(ru)) {
    steps.push({ query: en, locale: preferred, phase: "region" });
  }
  const fallbackQuery = en || ru;
  const sameLocale =
    fallback.region.toUpperCase() === preferred.region.toUpperCase() &&
    fallback.language.toLowerCase() === preferred.language.toLowerCase();
  if (fallbackQuery && !sameLocale) {
    steps.push({ query: fallbackQuery, locale: fallback, phase: "fallback" });
  }
  return steps;
}

export function buildFoodSearchParams(
  query: string,
  maxResults: number,
  locale?: SearchLocale | null
): Record<string, string> {
  return withLocale(
    {
      method: "foods.search",
      search_expression: query,
      max_results: String(maxResults),
    },
    locale
  );
}

export function buildFoodGetParams(
  foodId: string,
  locale?: SearchLocale | null
): Record<string, string> {
  return withLocale({ method: "food.get.v4", food_id: foodId }, locale);
}

function withLocale(
  params: Record<string, string>,
  locale?: SearchLocale | null
): Record<string, string> {
  if (!locale?.region || !locale.language) return params;
  return { ...params, region: locale.region, language: locale.language };
}

function tokens(value: string): string[] {
  return normalizeFoodText(value)
    .split(" ")
    .filter((token) => token.length > 1);
}

function scoreCandidate(
  item: FoodSearchItem,
  query: FoodQuery
): number {
  const brand = normalizeFoodText(query.brand ?? "");
  const wantsBrand = brand.length > 0;
  const haystack = normalizeFoodText(`${item.food_name} ${item.brand_name ?? ""}`);
  const nameTokens = new Set(haystack.split(" ").filter(Boolean));
  let score = 0;
  if (wantsBrand) {
    if (haystack.includes(brand)) score += 50;
    if (item.food_type === "Brand") score += 8;
  } else if (item.food_type === "Generic") {
    score += 12;
  } else if (item.food_type === "Brand") {
    score -= 6;
  }
  for (const token of tokens(query.queryRu)) {
    if (nameTokens.has(token)) score += 5;
  }
  for (const token of tokens(query.queryEn)) {
    if (nameTokens.has(token)) score += 3;
  }
  if (/[а-я]/i.test(item.food_name) && tokens(query.queryRu).length > 0) score += 4;
  return score;
}

export function rankFoodCandidates(items: FoodSearchItem[], query: FoodQuery): FoodSearchItem[] {
  return items
    .map((item, index) => ({ item, index, score: scoreCandidate(item, query) }))
    .sort((a, b) => b.score - a.score || a.index - b.index)
    .map((row) => row.item);
}

export interface FoodSearchRun {
  foods: FoodSearchItem[];
  /** Locale that produced the hits. Null means the API default (US, no language). */
  locale: SearchLocale | null;
}

/**
 * Russian query first, English query in the same region next.
 * The fallback locale runs only when the preferred region produced nothing.
 * A 208 / invalid-region error drops region for the rest of the run.
 */
export async function collectFoodCandidates(
  query: FoodQuery,
  preferred: SearchLocale,
  fallback: SearchLocale,
  maxResults: number,
  search: (args: { query: string; locale: SearchLocale | null }) => Promise<FoodSearchItem[]>
): Promise<FoodSearchRun> {
  const collected: FoodSearchItem[] = [];
  const seen = new Set<string>();
  let rejected = false;
  let used: SearchLocale | null = null;

  const add = (foods: FoodSearchItem[], locale: SearchLocale | null) => {
    if (foods.length > 0) used = locale;
    for (const food of foods) {
      if (seen.has(food.food_id)) continue;
      seen.add(food.food_id);
      collected.push(food);
    }
  };

  for (const step of planFoodSearches(query, preferred, fallback)) {
    if (step.phase === "region" && rejected) continue;
    if (step.phase === "fallback" && collected.length > 0) continue;

    const locale = rejected ? null : step.locale;
    try {
      add(await search({ query: step.query, locale }), locale);
    } catch (error) {
      if (!locale || !isLocaleRejected(error)) throw error;
      rejected = true;
      if (step.phase === "fallback") {
        add(await search({ query: step.query, locale: null }), null);
      }
    }
  }

  return {
    foods: rankFoodCandidates(collected, query).slice(0, maxResults),
    locale: used,
  };
}
