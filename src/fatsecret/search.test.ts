import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { FoodSearchItem } from "./types.ts";
import {
  brandFound,
  buildFoodGetParams,
  buildFoodSearchParams,
  collectFoodCandidates,
  isLocaleRejected,
  localizationProblem,
  pickPlausibleCandidate,
  planFoodSearches,
  rankFoodCandidates,
  withoutBrand,
  type FoodQuery,
  type SearchLocale,
} from "./search.ts";

const RU: SearchLocale = { region: "RU", language: "ru" };
const US: SearchLocale = { region: "US", language: "en" };

function food(partial: Partial<FoodSearchItem> & Pick<FoodSearchItem, "food_id" | "food_name">): FoodSearchItem {
  return {
    food_type: "Generic",
    food_description: "Per 100g - Calories: 100kcal",
    ...partial,
  };
}

const tvorog: FoodQuery = {
  queryRu: "творог Простоквашино 5%",
  queryEn: "prostokvashino cottage cheese 5%",
  brand: "Простоквашино",
};

describe("food search params", () => {
  it("sends region and language together", () => {
    assert.deepEqual(buildFoodSearchParams("творог", 15, RU), {
      method: "foods.search",
      search_expression: "творог",
      max_results: "15",
      region: "RU",
      language: "ru",
    });
  });

  it("omits both when the locale was rejected", () => {
    const params = buildFoodSearchParams("cottage cheese", 15, null);
    assert.equal(params.region, undefined);
    assert.equal(params.language, undefined);
  });

  it("passes the same locale to food.get", () => {
    assert.equal(buildFoodGetParams("42", RU).region, "RU");
    assert.equal(buildFoodGetParams("42", RU).language, "ru");
    assert.equal(buildFoodGetParams("42", null).region, undefined);
  });
});

describe("planFoodSearches", () => {
  it("searches Russian first, then English, in the preferred region", () => {
    const plan = planFoodSearches(tvorog, RU, US);
    assert.deepEqual(
      plan.map((step) => `${step.phase}:${step.locale.region}:${step.query}`),
      [
        "region:RU:творог Простоквашино 5%",
        "region:RU:prostokvashino cottage cheese 5%",
        "fallback:US:prostokvashino cottage cheese 5%",
      ]
    );
  });

  it("does not repeat a query that is the same in both languages", () => {
    const plan = planFoodSearches(
      { queryRu: "Nectarine", queryEn: "nectarine", brand: null },
      RU,
      US
    );
    assert.equal(plan.filter((step) => step.phase === "region").length, 1);
  });
});

describe("isLocaleRejected", () => {
  it("recognises FatSecret error 208", () => {
    const error = new Error("FatSecret API error 208: Invalid region: 'RU'");
    assert.equal(isLocaleRejected(error), true);
    assert.equal(isLocaleRejected(new Error("FatSecret API error 9: Invalid access token")), false);
  });
});

describe("collectFoodCandidates", () => {
  it("queries Russian then English in RU and does not touch US when RU hit", async () => {
    const calls: string[] = [];
    const result = await collectFoodCandidates(tvorog, RU, US, 15, async ({ query, locale }) => {
      calls.push(`${locale?.region ?? "default"}:${query}`);
      if (query.startsWith("творог")) {
        return [food({ food_id: "ru-1", food_name: "Творог", food_type: "Brand", brand_name: "Простоквашино" })];
      }
      return [food({ food_id: "ru-2", food_name: "Cottage cheese" })];
    });
    assert.deepEqual(calls, [
      "RU:творог Простоквашино 5%",
      "RU:prostokvashino cottage cheese 5%",
    ]);
    assert.equal(result.locale?.region, "RU");
    assert.equal(result.foods[0]?.food_id, "ru-1");
  });

  it("falls back to US only when the preferred region is empty", async () => {
    const calls: string[] = [];
    const result = await collectFoodCandidates(
      { queryRu: "нектарин", queryEn: "nectarine", brand: null },
      RU,
      US,
      15,
      async ({ query, locale }) => {
        calls.push(`${locale?.region ?? "default"}:${query}`);
        if (locale?.region === "US") return [food({ food_id: "us-1", food_name: "Nectarine" })];
        return [];
      }
    );
    assert.deepEqual(calls, ["RU:нектарин", "RU:nectarine", "US:nectarine"]);
    assert.equal(result.locale?.region, "US");
    assert.equal(result.foods[0]?.food_id, "us-1");
  });

  it("drops region after invalid-region and does not send RU again", async () => {
    const calls: Array<string | null> = [];
    const result = await collectFoodCandidates(tvorog, RU, US, 15, async ({ query, locale }) => {
      calls.push(locale?.region ?? null);
      if (locale?.region === "RU") {
        throw new Error("FatSecret API error 208: Invalid region: 'RU'");
      }
      assert.equal(locale, null);
      return [food({ food_id: "us-fallback", food_name: query })];
    });
    assert.ok(calls.includes("RU"));
    assert.equal(calls.filter((region) => region === "RU").length, 1);
    assert.ok(calls.includes(null));
    assert.equal(result.locale, null);
    assert.equal(result.foods[0]?.food_id, "us-fallback");
  });

  it("dedupes food ids and keeps a non-region error", async () => {
    const dup = food({ food_id: "1", food_name: "Гречка" });
    const result = await collectFoodCandidates(
      { queryRu: "гречка", queryEn: "buckwheat", brand: null },
      RU,
      US,
      15,
      async ({ query }) => (query === "гречка" ? [dup, dup] : [dup])
    );
    assert.equal(result.foods.length, 1);

    await assert.rejects(
      () =>
        collectFoodCandidates(tvorog, RU, US, 15, async () => {
          throw new Error("FatSecret API error 9: Invalid access token");
        }),
      /Invalid access token/
    );
  });
});

const dalat: FoodQuery = {
  queryRu: "йогурт Dalat milk",
  queryEn: "Dalat Milk yogurt",
  brand: "Dalat Milk",
};

describe("withoutBrand", () => {
  it("drops the brand and keeps the food", () => {
    assert.deepEqual(withoutBrand(dalat), {
      queryRu: "йогурт",
      queryEn: "yogurt",
      brand: null,
    });
  });
});

describe("collectFoodCandidates generic retry", () => {
  it("searches again without the brand when no hit contains it", async () => {
    const calls: string[] = [];
    const result = await collectFoodCandidates(dalat, RU, US, 15, async ({ query, locale }) => {
      calls.push(`${locale?.region ?? "default"}:${query}`);
      if (query === "йогурт" || query === "yogurt") {
        return [food({ food_id: "plain", food_name: "Plain Yogurt", food_type: "Generic" })];
      }
      return [
        food({ food_id: "soy", food_name: "Soy Yogurt", food_type: "Generic" }),
        food({ food_id: "chips", food_name: "Yogurt Chips", food_type: "Generic" }),
      ];
    });
    assert.ok(calls.includes("RU:йогурт Dalat milk"));
    assert.ok(calls.includes("RU:йогурт"));
    assert.ok(calls.includes("RU:yogurt"));
    assert.equal(result.foods.some((item) => item.food_id === "plain"), true);
    const branded = result.sources?.find((source) => source.query === "йогурт Dalat milk");
    assert.equal(branded?.region, "RU");
    assert.equal(branded?.language, "ru");
    assert.deepEqual(branded?.foodIds, ["soy", "chips"]);
  });

  it("does not search again when the brand is already in the list", async () => {
    const calls: string[] = [];
    await collectFoodCandidates(tvorog, RU, US, 15, async ({ query, locale }) => {
      calls.push(`${locale?.region ?? "default"}:${query}`);
      return [food({ food_id: "ru-1", food_name: "Творог", food_type: "Brand", brand_name: "Простоквашино" })];
    });
    assert.equal(calls.some((call) => call.endsWith(":творог")), false);
  });
});

describe("pickPlausibleCandidate", () => {
  const yogurts = [
    food({ food_id: "soy", food_name: "Soy Yogurt" }),
    food({ food_id: "choc", food_name: "Chocolate Yogurt" }),
    food({ food_id: "frozen", food_name: "Frozen Yogurt" }),
    food({ food_id: "chips", food_name: "Yogurt Chips" }),
    food({ food_id: "whole", food_name: "Whole Milk Yogurt" }),
    food({ food_id: "plain", food_name: "Plain Yogurt" }),
  ];

  it("picks plain yogurt when the brand is missing", () => {
    assert.equal(brandFound(yogurts, "Dalat Milk"), false);
    assert.equal(pickPlausibleCandidate(yogurts, dalat)?.food_id, "plain");
  });

  it("returns null when nothing is the same food", () => {
    const chicken = [food({ food_id: "chicken", food_name: "Chicken Breast" })];
    assert.equal(pickPlausibleCandidate(chicken, dalat), null);
  });

  it("returns null when the only yogurt is a different food", () => {
    assert.equal(pickPlausibleCandidate([food({ food_id: "soy", food_name: "Soy Yogurt" })], dalat), null);
  });
});

describe("localizationProblem", () => {
  it("flags a Russian request whose names are all Latin", () => {
    assert.equal(
      localizationProblem(RU, [food({ food_id: "845", food_name: "Plain Yogurt" })]),
      "unlocalized"
    );
  });

  it("stays quiet when a name is Cyrillic", () => {
    assert.equal(localizationProblem(RU, [food({ food_id: "1", food_name: "Йогурт" })]), null);
  });
});

describe("rankFoodCandidates", () => {
  it("puts the named Russian brand ahead of a US generic", () => {
    const ranked = rankFoodCandidates(
      [
        food({ food_id: "usda", food_name: "Cottage Cheese", food_type: "Generic" }),
        food({
          food_id: "ru",
          food_name: "Творог 5%",
          food_type: "Brand",
          brand_name: "Простоквашино",
        }),
      ],
      tvorog
    );
    assert.equal(ranked[0]?.food_id, "ru");
  });

  it("prefers a generic when the user named no brand", () => {
    const ranked = rankFoodCandidates(
      [
        food({ food_id: "brand", food_name: "Творог", food_type: "Brand", brand_name: "Домик в деревне" }),
        food({ food_id: "generic", food_name: "Творог", food_type: "Generic" }),
      ],
      { queryRu: "творог", queryEn: "cottage cheese", brand: null }
    );
    assert.equal(ranked[0]?.food_id, "generic");
  });
});
