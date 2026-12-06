import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { FoodServing } from "./types.ts";
import { choosePortion } from "./portion.ts";

function serving(partial: Partial<FoodServing> & Pick<FoodServing, "serving_id">): FoodServing {
  return {
    serving_description: "100 g",
    metric_serving_amount: "100",
    metric_serving_unit: "g",
    number_of_units: "100",
    measurement_description: "g",
    calories: "39",
    protein: "1",
    fat: "0.30",
    carbohydrate: "9",
    ...partial,
  };
}

describe("choosePortion", () => {
  it("sends 120 units for a 100 g serving stored as 100 units", () => {
    const choice = choosePortion([serving({ serving_id: "s1" })], 120);
    assert.ok(choice);
    assert.equal(choice.servingId, "s1");
    assert.equal(choice.numberOfUnits, 120);
    assert.equal(choice.unit, "g");
    assert.equal(choice.calories, 47);
    assert.equal(choice.protein, 1.2);
    assert.equal(choice.fat, 0.4);
    assert.equal(choice.carbs, 10.8);
  });

  it("scales a cup serving by grams and prefers the plain gram row", () => {
    const choice = choosePortion(
      [
        serving({
          serving_id: "cup",
          serving_description: "1 cup",
          metric_serving_amount: "240",
          number_of_units: "1",
          measurement_description: "cup",
          calories: "200",
        }),
        serving({ serving_id: "grams", calories: "80" }),
      ],
      120
    );
    assert.equal(choice?.servingId, "grams");
    assert.equal(choice?.numberOfUnits, 120);
  });

  it("uses millilitres when no gram serving exists", () => {
    const choice = choosePortion(
      [
        serving({
          serving_id: "ml",
          serving_description: "100 ml",
          metric_serving_unit: "ml",
          measurement_description: "ml",
          calories: "40",
        }),
      ],
      250
    );
    assert.equal(choice?.unit, "ml");
    assert.equal(choice?.numberOfUnits, 250);
    assert.equal(choice?.calories, 100);
  });

  it("returns null when the food cannot be logged in grams or millilitres", () => {
    assert.equal(
      choosePortion(
        [serving({ serving_id: "oz", metric_serving_unit: "oz", metric_serving_amount: "1", number_of_units: "1" })],
        30
      ),
      null
    );
    assert.equal(choosePortion([], 30), null);
  });
});
