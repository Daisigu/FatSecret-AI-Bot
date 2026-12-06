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

/** Drop brand tokens so a second search can find the plain food. */
export function withoutBrand(query: FoodQuery): FoodQuery | null {
  const brandTokens = new Set(tokens(query.brand ?? ""));
  if (brandTokens.size === 0) return null;
  const strip = (value: string) => tokens(value).filter((token) => !brandTokens.has(token)).join(" ");
  const queryRu = strip(query.queryRu);
  const queryEn = strip(query.queryEn);
  if (!queryRu && !queryEn) return null;
  if (
    normalizeFoodText(queryRu) === normalizeFoodText(query.queryRu) &&
    normalizeFoodText(queryEn) === normalizeFoodText(query.queryEn)
  ) {
    return null;
  }
  return { queryRu: queryRu || queryEn, queryEn: queryEn || queryRu, brand: null };
}

export function brandFound(foods: FoodSearchItem[], brand: string): boolean {
  const needle = normalizeFoodText(brand);
  if (!needle) return false;
  return foods.some((item) => normalizeFoodText(`${item.food_name} ${item.brand_name ?? ""}`).includes(needle));
}

/** Language ru was sent, but the names are the English catalog. */
export function localizationProblem(locale: SearchLocale, foods: FoodSearchItem[]): "unlocalized" | null {
  if (foods.length === 0) return null;
  if (!locale.language.toLowerCase().startsWith("ru")) return null;
  const names = foods.map((item) => `${item.food_name} ${item.brand_name ?? ""}`).join("\n");
  if (/[а-яё]/i.test(names)) return null;
  return "unlocalized";
}

const CONFLICT_WORDS = ["soy", "соев", "chocolate", "шоколад", "frozen", "заморож", "chip", "чипс"];
const PLAIN_WORDS = ["plain", "whole", "натуральн", "классическ", "обычн"];

/**
 * Same food, not a different product that merely shares a word.
 * Plain yogurt beats soy, chocolate, frozen yogurt, and yogurt chips.
 */
export function pickPlausibleCandidate(foods: FoodSearchItem[], query: FoodQuery): FoodSearchItem | null {
  const brandTokens = new Set(tokens(query.brand ?? ""));
  const foodTokens = [...tokens(query.queryRu), ...tokens(query.queryEn)].filter((token) => !brandTokens.has(token));
  if (foodTokens.length === 0) return null;
  const asked = normalizeFoodText(`${query.queryRu} ${query.queryEn} ${query.brand ?? ""}`);
  let best: { item: FoodSearchItem; score: number } | null = null;
  for (const item of foods) {
    const name = normalizeFoodText(`${item.food_name} ${item.brand_name ?? ""}`);
    const nameTokens = name.split(" ").filter(Boolean);
    if (!foodTokens.some((token) => nameTokens.includes(token))) continue;
    let score = 10;
    if (item.food_type === "Generic") score += 8;
    if (brandTokens.size > 0 && [...brandTokens].every((token) => nameTokens.includes(token))) score += 100;
    for (const word of CONFLICT_WORDS) {
      if (name.includes(word) && !asked.includes(word)) score -= 40;
    }
    for (const word of PLAIN_WORDS) {
      if (name.includes(word)) score += 6;
    }
    score -= Math.max(0, nameTokens.length - 2);
    if (!best || score > best.score) best = { item, score };
  }
  if (!best || best.score < 10) return null;
  return best.item;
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

export interface SearchSource {
  query: string;
  region: string | null;
  language: string | null;
  foodIds: string[];
}

export interface FoodSearchRun {
  foods: FoodSearchItem[];
  /** Locale that produced the hits. Null means the API default (US, no language). */
  locale: SearchLocale | null;
  /** Every search that ran, including empty ones, in order. */
  sources?: SearchSource[];
  /**
   * True when language ru was requested and every returned name is still Latin.
   * FatSecret accepted the region (no error 208) but did not localize.
   */
  unlocalized?: boolean;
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
  const sources: SearchSource[] = [];
  let rejected = false;
  let used: SearchLocale | null = null;
  let unlocalized = false;

  const add = (foods: FoodSearchItem[], locale: SearchLocale | null, expression: string) => {
    sources.push({
      query: expression,
      region: locale?.region ?? null,
      language: locale?.language ?? null,
      foodIds: foods.map((food) => food.food_id),
    });
    if (locale && localizationProblem(locale, foods) === "unlocalized") unlocalized = true;
    if (foods.length > 0) used = locale;
    for (const food of foods) {
      if (seen.has(food.food_id)) continue;
      seen.add(food.food_id);
      collected.push(food);
    }
  };

  const execute = async (planQuery: FoodQuery) => {
    for (const step of planFoodSearches(planQuery, preferred, fallback)) {
      if (step.phase === "region" && rejected) continue;
      if (step.phase === "fallback" && collected.length > 0) continue;

      const locale = rejected ? null : step.locale;
      try {
        add(await search({ query: step.query, locale }), locale, step.query);
      } catch (error) {
        if (!locale || !isLocaleRejected(error)) throw error;
        rejected = true;
        if (step.phase === "fallback") {
          add(await search({ query: step.query, locale: null }), null, step.query);
        }
      }
    }
  };

  await execute(query);
  const generic = withoutBrand(query);
  if (generic && query.brand && !brandFound(collected, query.brand)) {
    await execute(generic);
  }

  const rankQuery = query.brand && !brandFound(collected, query.brand) ? { ...query, brand: null } : query;
  return {
    foods: rankFoodCandidates(collected, rankQuery).slice(0, maxResults),
    locale: used,
    sources,
    unlocalized,
  };
}
