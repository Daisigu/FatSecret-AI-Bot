import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { LogMealResult } from "../pipeline/logMeal.ts";
import { formatMealReply } from "./formatReply.ts";

describe("formatMealReply", () => {
  it("shows calories, macros, the total, and how to fix a mistake", () => {
    const result: LogMealResult = {
      meal: "lunch",
      items: [
        {
          status: "logged",
          nameRu: "нектарин",
          grams: 120,
          unit: "g",
          matchedFoodName: "Нектарин",
          brandName: null,
          entryId: "1",
          calories: 53,
          protein: 1.2,
          fat: 0.4,
          carbs: 10.8,
        },
        {
          status: "logged",
          nameRu: "кефир",
          grams: 200,
          unit: "ml",
          matchedFoodName: "Кефир 1%",
          brandName: "Домик в деревне",
          entryId: "2",
          calories: 80,
          protein: 6,
          fat: 2,
          carbs: 8,
        },
      ],
    };
    const text = formatMealReply(result);
    assert.match(text, /Записал в обед/);
    assert.match(text, /нектарин — 120 г \(Нектарин\)/);
    assert.match(text, /53 ккал · Б 1,2 · Ж 0,4 · У 10,8/);
    assert.match(text, /кефир — 200 мл \(Домик в деревне Кефир 1%\)/);
    assert.match(text, /Итого: 133 ккал/);
    assert.match(text, /напиши «отмена»/);
  });

  it("does not claim a write when nothing was logged", () => {
    const text = formatMealReply({
      meal: "dinner",
      items: [{ status: "no_match", nameRu: "загадка", grams: 10 }],
    });
    assert.doesNotMatch(text, /Записал/);
    assert.match(text, /не нашёл подходящий продукт/);
  });
});
