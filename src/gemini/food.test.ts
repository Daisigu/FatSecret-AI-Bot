import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { buildMealParts, buildMatchPrompt, mealInputLabel, parseExtractedMeal } from "./food.ts";

describe("parseExtractedMeal", () => {
  it("keeps several items, the brand, and a named meal", () => {
    const parsed = parseExtractedMeal(
      JSON.stringify({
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
            food_query_ru: "творог Простоквашино 5%",
            food_query_en: "prostokvashino cottage cheese 5%",
            food_name_ru: "творог Простоквашино",
            brand: "Простоквашино",
            grams: 50,
            portion_note: "полпачки",
          },
        ],
        meal: "breakfast",
        clarification_needed: null,
      })
    );
    assert.equal(parsed.items.length, 2);
    assert.equal(parsed.items[1]?.brand, "Простоквашино");
    assert.equal(parsed.items[1]?.portion_note, "полпачки");
    assert.equal(parsed.meal, "breakfast");
  });

  it("drops an unknown meal instead of failing the parse", () => {
    const parsed = parseExtractedMeal(
      JSON.stringify({
        items: [
          {
            food_query_ru: "яблоко",
            food_query_en: "apple",
            food_name_ru: "яблоко",
            brand: "  ",
            grams: 150,
            portion_note: "",
          },
        ],
        meal: "brunch",
        clarification_needed: null,
      })
    );
    assert.equal(parsed.meal, null);
    assert.equal(parsed.items[0]?.brand, null);
  });

  it("rejects a non-positive weight", () => {
    assert.throws(
      () =>
        parseExtractedMeal(
          JSON.stringify({
            items: [{ food_query_ru: "яблоко", food_query_en: "apple", food_name_ru: "яблоко", grams: 0 }],
          })
        ),
      /unexpected shape/
    );
  });
});

describe("buildMealParts", () => {
  it("puts the photo and the user's words in one request", () => {
    const image = Buffer.from("image-bytes");
    const audio = Buffer.from("audio-bytes");
    const parts = buildMealParts({
      images: [{ data: image, mimeType: "image/jpeg" }],
      audios: [audio],
      text: "200 г, половина тарелки, Простоквашино",
    });
    assert.equal(parts[0]?.type, "text");
    assert.equal(parts.filter((part) => part.type === "image").length, 1);
    assert.equal(parts.filter((part) => part.type === "audio").length, 1);
    const note = parts.find((part) => part.type === "text" && part.text.includes("200 г, половина тарелки"));
    assert.ok(note && note.type === "text");
    assert.match(note.text, /важнее оценки по фото/);
    assert.match(note.text, /Простоквашино/);
    const photo = parts.find((part) => part.type === "image");
    assert.ok(photo && photo.type === "image");
    assert.equal(photo.data, image.toString("base64"));
    assert.equal(mealInputLabel({ images: [{ data: image, mimeType: "image/jpeg" }], text: "200г" }), "photo+text");
  });
});

describe("buildMatchPrompt", () => {
  it("tells the matcher to prefer the Russian brand over a US product", () => {
    const prompt = buildMatchPrompt([{ name_ru: "творог", brand: "Простоквашино" }]);
    assert.match(prompt, /Простоквашино/);
    assert.match(prompt, /US-бренд/);
  });

  it("tells the matcher to log a generic when the brand is absent", () => {
    const prompt = buildMatchPrompt([{ name_ru: "йогурт", brand: "Dalat Milk" }]);
    assert.match(prompt, /ближайший/);
    assert.match(prompt, /null только если/);
  });
});
