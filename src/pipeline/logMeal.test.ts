import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { FoodSearchItem, FoodServing } from "../fatsecret/types.ts";
import type { MealInput, ParsedResponse } from "../gemini/food.ts";
import { logMeal, type DiaryClient, type MealParser } from "./logMeal.ts";

const gramServing: FoodServing = {
  serving_id: "grams",
  serving_description: "100 g",
  metric_serving_amount: "100",
  metric_serving_unit: "g",
  number_of_units: "100",
  measurement_description: "g",
  calories: "44",
  protein: "1.1",
  fat: "0.3",
  carbohydrate: "10",
};

function parser(response: ParsedResponse, seen: MealInput[]): MealParser {
  return {
    async extractMeal(input) {
      seen.push(input);
      return response;
    },
    async matchBestCandidates(_items, candidates) {
      return candidates.map((list) => list[0]?.food_id ?? null);
    },
  };
}

function diary(foods: FoodSearchItem[]): { client: DiaryClient; created: string[]; queries: string[] } {
  const created: string[] = [];
  const queries: string[] = [];
  const client: DiaryClient = {
    async searchForItem(query) {
      queries.push(query.queryRu);
      const needle = query.queryRu.toLowerCase();
      const hit = foods.filter((food) => food.food_name.toLowerCase().includes(needle));
      return { foods: hit, locale: { region: "RU", language: "ru" } };
    },
    async getFood(foodId) {
      const food = foods.find((item) => item.food_id === foodId);
      return {
        foodName: food?.food_name ?? foodId,
        brandName: food?.brand_name ?? null,
        servings: [gramServing],
      };
    },
    async createFoodEntry(args) {
      created.push(`${args.foodId}:${args.numberOfUnits}:${args.meal}`);
      return `entry-${created.length}`;
    },
    async deleteFoodEntry() {},
  };
  return { client, created, queries };
}

const image = Buffer.from("photo");

describe("logMeal", () => {
  it("logs every item from one combined photo and text call and reports macros", async () => {
    const seen: MealInput[] = [];
    const foods: FoodSearchItem[] = [
      { food_id: "1", food_name: "Нектарин", food_type: "Generic", food_description: "Per 100g" },
      {
        food_id: "2",
        food_name: "Творог",
        food_type: "Brand",
        brand_name: "Простоквашино",
        food_description: "Per 100g",
      },
    ];
    const store = diary(foods);
    const result = await logMeal(
      { images: [{ data: image, mimeType: "image/jpeg" }], text: "120 г нектарина и 50 г творога" },
      parser(
        {
          items: [
            {
              food_query_ru: "нектарин",
              food_query_en: "nectarine",
              food_name_ru: "нектарин",
              brand: null,
              grams: 120,
              portion_note: null,
            },
            {
              food_query_ru: "творог",
              food_query_en: "cottage cheese",
              food_name_ru: "творог",
              brand: "Простоквашино",
              grams: 50,
              portion_note: null,
            },
          ],
          meal: "breakfast",
          clarification_needed: null,
        },
        seen
      ),
      store.client,
      { timezone: "Europe/Moscow", now: new Date("2026-06-15T20:30:00.000Z") }
    );

    assert.equal(seen.length, 1);
    assert.equal(seen[0]?.images?.length, 1);
    assert.match(seen[0]?.text ?? "", /120 г/);
    assert.deepEqual(store.queries, ["нектарин", "творог"]);
    assert.equal(result.meal, "breakfast");
    assert.deepEqual(store.created, ["1:120:breakfast", "2:50:breakfast"]);
    assert.equal(result.items[0]?.status, "logged");
    if (result.items[0]?.status === "logged") {
      assert.equal(result.items[0].calories, 53);
      assert.equal(result.items[0].entryId, "entry-1");
      assert.equal(result.items[0].unit, "g");
    }
    if (result.items[1]?.status === "logged") {
      assert.equal(result.items[1].brandName, "Простоквашино");
      assert.equal(result.items[1].calories, 22);
    }
  });

  it("does not write a diary row when nothing matches", async () => {
    const store = diary([]);
    const result = await logMeal(
      { text: "что-то непонятное" },
      parser(
        {
          items: [
            {
              food_query_ru: "неизвестно",
              food_query_en: "unknown",
              food_name_ru: "неизвестно",
              brand: null,
              grams: 100,
              portion_note: null,
            },
          ],
          meal: null,
          clarification_needed: null,
        },
        []
      ),
      store.client,
      { timezone: "Europe/Moscow", now: new Date("2026-06-15T07:00:00.000Z") }
    );
    assert.deepEqual(store.created, []);
    assert.equal(result.items[0]?.status, "no_match");
    assert.equal(result.meal, "breakfast");
  });

  it("logs a generic yogurt when the brand is missing and the matcher gives up", async () => {
    let matched = false;
    const foods: FoodSearchItem[] = [
      { food_id: "soy", food_name: "Soy Yogurt", food_type: "Generic", food_description: "Per 100g" },
      { food_id: "plain", food_name: "Plain Yogurt", food_type: "Generic", food_description: "Per 100g" },
      { food_id: "chips", food_name: "Yogurt Chips", food_type: "Generic", food_description: "Per 100g" },
    ];
    const created: string[] = [];
    const result = await logMeal(
      { text: "Dalat milk йогурт, 150 гр" },
      {
        async extractMeal() {
          return {
            items: [
              {
                food_query_ru: "йогурт Dalat milk",
                food_query_en: "Dalat Milk yogurt",
                food_name_ru: "йогурт Dalat milk",
                brand: "Dalat Milk",
                grams: 150,
                portion_note: null,
              },
            ],
            meal: null,
            clarification_needed: null,
          };
        },
        async matchBestCandidates() {
          matched = true;
          return [null];
        },
      },
      {
        async searchForItem() {
          return { foods, locale: { region: "RU", language: "ru" } };
        },
        async getFood(foodId) {
          const food = foods.find((item) => item.food_id === foodId);
          return { foodName: food?.food_name ?? foodId, brandName: null, servings: [gramServing] };
        },
        async createFoodEntry(args) {
          created.push(args.foodId);
          return "entry-yogurt";
        },
        async deleteFoodEntry() {},
      },
      { timezone: "Europe/Moscow", now: new Date("2026-12-06T08:43:00.000Z") }
    );
    assert.equal(matched, false);
    assert.deepEqual(created, ["plain"]);
    assert.equal(result.items[0]?.status, "logged");
    if (result.items[0]?.status === "logged") {
      assert.equal(result.items[0].substitute, true);
      assert.equal(result.items[0].matchedFoodName, "Plain Yogurt");
    }
  });

  it("stays no_match when no candidate is that food", async () => {
    const result = await logMeal(
      { text: "Dalat milk йогурт, 150 гр" },
      {
        async extractMeal() {
          return {
            items: [
              {
                food_query_ru: "йогурт Dalat milk",
                food_query_en: "Dalat Milk yogurt",
                food_name_ru: "йогурт Dalat milk",
                brand: "Dalat Milk",
                grams: 150,
                portion_note: null,
              },
            ],
            meal: null,
            clarification_needed: null,
          };
        },
        async matchBestCandidates() {
          return [null];
        },
      },
      {
        async searchForItem() {
          return {
            foods: [{ food_id: "chicken", food_name: "Chicken Breast", food_type: "Generic", food_description: "" }],
            locale: { region: "RU", language: "ru" },
          };
        },
        async getFood() {
          throw new Error("should not load a food");
        },
        async createFoodEntry() {
          throw new Error("should not write");
        },
        async deleteFoodEntry() {},
      },
      { timezone: "Europe/Moscow", now: new Date("2026-12-06T08:43:00.000Z") }
    );
    assert.equal(result.items[0]?.status, "no_match");
  });
});
