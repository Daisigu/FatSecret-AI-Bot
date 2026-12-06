import * as z from "zod";
import type { Meal } from "../utils/date.ts";
import type { FoodSearchItem } from "../fatsecret/types.ts";

const ParsedItemSchema = z.object({
  food_query_ru: z.string().min(1),
  food_query_en: z.string().min(1),
  food_name_ru: z.string().min(1),
  brand: z.string().nullable().optional(),
  grams: z.number().positive(),
  portion_note: z.string().nullable().optional(),
});

const ParsedResponseSchema = z.object({
  items: z.array(ParsedItemSchema),
  meal: z.string().nullable().optional(),
  clarification_needed: z.string().nullable().optional(),
});

const MatchSelectionSchema = z.object({
  index: z.number().int(),
  food_id: z.string().nullable(),
});

const MatchResponseSchema = z.object({
  selections: z.array(MatchSelectionSchema),
});

export interface ParsedFoodItem {
  food_query_ru: string;
  food_query_en: string;
  food_name_ru: string;
  brand: string | null;
  grams: number;
  portion_note: string | null;
}

export interface ParsedResponse {
  items: ParsedFoodItem[];
  meal: Meal | null;
  clarification_needed: string | null;
}

export interface MealImage {
  data: Buffer;
  mimeType: string;
}

export interface MealInput {
  text?: string;
  audios?: Buffer[];
  images?: MealImage[];
}

export type MealContentPart =
  | { type: "text"; text: string }
  | { type: "audio"; data: string; mime_type: string }
  | { type: "image"; data: string; mime_type: string };

export interface MatchRequestItem {
  queryRu: string;
  queryEn: string;
  nameRu: string;
  brand: string | null;
  grams: number;
  portionNote: string | null;
}

function jsonSchema(schema: Record<string, unknown>): {
  type: "text";
  mime_type: "application/json";
  schema: Record<string, unknown>;
} {
  return { type: "text", mime_type: "application/json", schema };
}

export const EXTRACT_RESPONSE_FORMAT = jsonSchema({
  type: "object",
  properties: {
    items: {
      type: "array",
      items: {
        type: "object",
        properties: {
          food_query_ru: {
            type: "string",
            description:
              "Short Russian search query for a RU food database, including brand and fat % when known.",
          },
          food_query_en: {
            type: "string",
            description: "English fallback query. Transliterate the brand only if it is known.",
          },
          food_name_ru: { type: "string", description: "Russian name to show the user." },
          brand: { type: ["string", "null"], description: "Brand, or null if none was stated or visible." },
          grams: { type: "number", description: "Amount eaten, in grams." },
          portion_note: {
            type: ["string", "null"],
            description: "Short note when the weight was estimated, otherwise null.",
          },
        },
        required: ["food_query_ru", "food_query_en", "food_name_ru", "brand", "grams", "portion_note"],
      },
    },
    meal: {
      type: ["string", "null"],
      description: "breakfast, lunch, dinner, or other when the user named the meal; otherwise null.",
    },
    clarification_needed: {
      type: ["string", "null"],
      description: "Russian explanation when the message has no identifiable food; otherwise null.",
    },
  },
  required: ["items", "meal", "clarification_needed"],
});

export const MATCH_RESPONSE_FORMAT = jsonSchema({
  type: "object",
  properties: {
    selections: {
      type: "array",
      items: {
        type: "object",
        properties: {
          index: { type: "integer" },
          food_id: { type: ["string", "null"] },
        },
        required: ["index", "food_id"],
      },
    },
  },
  required: ["selections"],
});

export const EXTRACT_PROMPT = `Ты — парсер дневника питания. Пользователь живёт в России и пишет по-русски.
Сообщение может быть текстом, голосом, фото еды или сразу несколькими из этих частей.
Если вместе с фото есть подпись, текст или голос — это одно описание приёма пищи:
уточнение пользователя (вес, бренд, «съел половину», масло, соус, сахар) важнее догадки по картинке.
Если в тексте есть уже разобранная запись и уточнение — поправь запись и верни полный список продуктов, не только изменённую строку.

Для каждого продукта:
- food_query_ru: короткий запрос в российскую базу на русском. Если бренд назван или виден на упаковке — включи бренд и жирность или вкус («творог Простоквашино 5%»). Не выдумывай бренд.
- food_query_en: тот же продукт по-английски для запасного поиска («cottage cheese 5%», «boiled buckwheat»). Бренд транслитерируй только если он известен.
- food_name_ru: как показать пользователю, по-русски.
- brand: бренд или null.
- grams: сколько съедено, в граммах. Напитки и молоко ≈ 1 г/мл, растительное масло ≈ 0,9 г/мл.
- portion_note: короткая пометка, если вес оценён («полпачки», «1 стакан»), иначе null.

meal: breakfast, lunch, dinner или other, если человек назвал приём пищи (перекус = other), иначе null.
clarification_needed: по-русски, если еды нет; иначе null.

Вес:
- Явные граммы и «половину» / «полпачки» от веса на этикетке считай, а не оценивай на глаз.
- Если веса нет: стакан 250 мл, столовая ложка 15 мл, чайная ложка 5 мл, кусок хлеба 30 г, среднее яйцо 55 г, порция варёной каши или супа 250 г, яблоко 150 г, банан 120 г.
- Несколько продуктов — несколько items, веса не смешивай.`;

export function buildMatchPrompt(payload: unknown): string {
  return `Для каждого элемента выбери food_id из его candidates — продукт, который человек реально съел.
Ориентиры по важности: brand, name_ru, query_ru, затем query_en.
База в приоритете российская: не выбирай американский ресторан или US-бренд, если есть обычный продукт или названный бренд.
Если бренд указан и он есть среди candidates — нужен этот бренд.
Если названного бренда нет — выбери ближайший Generic того же продукта (обычный йогурт, не соевый, не шоколадный, не замороженный и не чипсы). Не отказывайся из-за бренда.
Если бренда в запросе нет — предпочитай food_type Generic, а не случайную марку.
Сверь способ приготовления и основу (молоко или вода, варёное или жареное).
Сверь food_description (ккал на 100 г или порцию) с типичной калорийностью блюда.
food_id null только если ни один кандидат не является этим продуктом.

${JSON.stringify(payload, null, 2)}`;
}

export function mealInputLabel(input: MealInput): string {
  const parts: string[] = [];
  if ((input.images?.length ?? 0) > 0) parts.push("photo");
  if ((input.audios?.length ?? 0) > 0) parts.push("voice");
  if (input.text?.trim()) parts.push("text");
  return parts.length > 0 ? parts.join("+") : "empty";
}

export function buildMealParts(input: MealInput): MealContentPart[] {
  const parts: MealContentPart[] = [{ type: "text", text: EXTRACT_PROMPT }];
  for (const image of input.images ?? []) {
    parts.push({ type: "image", data: image.data.toString("base64"), mime_type: image.mimeType });
  }
  for (const audio of input.audios ?? []) {
    parts.push({ type: "audio", data: audio.toString("base64"), mime_type: "audio/ogg" });
  }
  const text = input.text?.trim();
  if (text) {
    parts.push({
      type: "text",
      text: `Подпись и уточнения пользователя (вес, бренд, «съел половину», скрытые ингредиенты — важнее оценки по фото):\n${text}`,
    });
  }
  return parts;
}

function blankToNull(value: string | null | undefined): string | null {
  const trimmed = value?.trim();
  return trimmed ? trimmed : null;
}

function asMeal(value: string | null | undefined): Meal | null {
  if (value === "breakfast" || value === "lunch" || value === "dinner" || value === "other") return value;
  return null;
}

export function parseExtractedMeal(raw: string): ParsedResponse {
  let json: unknown;
  try {
    json = JSON.parse(raw || "{}");
  } catch {
    throw new Error("Gemini returned invalid JSON");
  }
  const parsed = ParsedResponseSchema.safeParse(json);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((issue) => `${issue.path.join(".")}: ${issue.message}`).join("; ");
    throw new Error(`Gemini returned an unexpected shape for food extraction (${issues})`);
  }
  return {
    items: parsed.data.items.map((item) => ({
      food_query_ru: item.food_query_ru.trim(),
      food_query_en: item.food_query_en.trim(),
      food_name_ru: item.food_name_ru.trim(),
      brand: blankToNull(item.brand),
      grams: item.grams,
      portion_note: blankToNull(item.portion_note),
    })),
    meal: asMeal(parsed.data.meal),
    clarification_needed: blankToNull(parsed.data.clarification_needed),
  };
}

export function parseMatchSelections(raw: string): { index: number; food_id: string | null }[] {
  let json: unknown;
  try {
    json = JSON.parse(raw || "{}");
  } catch {
    throw new Error("Gemini returned invalid JSON");
  }
  const parsed = MatchResponseSchema.safeParse(json);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((issue) => `${issue.path.join(".")}: ${issue.message}`).join("; ");
    throw new Error(`Gemini returned an unexpected shape for candidate matching (${issues})`);
  }
  return parsed.data.selections;
}

export function matchPayload(items: MatchRequestItem[], candidatesByItem: FoodSearchItem[][]) {
  return items.map((item, index) => ({
    index,
    query_ru: item.queryRu,
    query_en: item.queryEn,
    name_ru: item.nameRu,
    brand: item.brand,
    grams: item.grams,
    portion_note: item.portionNote,
    candidates: (candidatesByItem[index] ?? []).map((candidate) => ({
      food_id: candidate.food_id,
      food_name: candidate.food_name,
      food_type: candidate.food_type,
      brand_name: candidate.brand_name ?? null,
      food_description: candidate.food_description,
    })),
  }));
}
