import type { ItemResult, LogMealResult } from "../pipeline/logMeal.ts";
import type { Meal } from "../utils/date.ts";

const MEAL_LABELS_RU: Record<Meal, string> = {
  breakfast: "завтрак",
  lunch: "обед",
  dinner: "ужин",
  other: "перекус",
};

function formatAmount(value: number): string {
  const rounded = Math.round(value * 10) / 10;
  return Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(1).replace(".", ",");
}

function unitLabel(unit: "g" | "ml"): string {
  return unit === "ml" ? "мл" : "г";
}

function matchedLabel(name: string, brand: string | null): string {
  if (!brand) return name;
  if (name.toLowerCase().includes(brand.toLowerCase())) return name;
  return `${brand} ${name}`;
}

export function formatItem(item: ItemResult): string {
  switch (item.status) {
    case "logged": {
      const macros =
        item.calories == null
          ? ""
          : `\n   ${item.calories} ккал · Б ${formatAmount(item.protein ?? 0)} · Ж ${formatAmount(item.fat ?? 0)} · У ${formatAmount(item.carbs ?? 0)}`;
      const substitute = item.substitute
        ? `\n   бренд не нашёл, записал ближайший: ${matchedLabel(item.matchedFoodName, item.brandName)}`
        : "";
      return `✅ ${item.nameRu} — ${formatAmount(item.grams)} ${unitLabel(item.unit)} (${matchedLabel(item.matchedFoodName, item.brandName)})${substitute}${macros}`;
    }
    case "no_match":
      return `❓ ${item.nameRu} — ${formatAmount(item.grams)} г: не нашёл подходящий продукт в базе FatSecret`;
    case "no_gram_serving":
      return `⚠️ ${item.nameRu} — ${formatAmount(item.grams)} г: нашёл «${item.matchedFoodName}», но у него нет порции в граммах или миллилитрах`;
    case "error":
      return `⚠️ ${item.nameRu} — ${formatAmount(item.grams)} г: ошибка при записи (${item.errorMessage})`;
    default: {
      const exhaustive: never = item;
      return exhaustive;
    }
  }
}

export function formatItemLines(result: LogMealResult): string {
  return result.items.map(formatItem).join("\n");
}

export function formatMealReply(result: LogMealResult): string {
  if (result.items.length === 0) {
    return result.clarificationNeeded
      ? `🤔 ${result.clarificationNeeded}`
      : "🤔 Не удалось разобрать еду в сообщении. Попробуй ещё раз, назвав продукт и вес в граммах.";
  }
  const lines = formatItemLines(result);
  const logged = result.items.filter((item) => item.status === "logged");
  const header = logged.length > 0 && result.meal ? `Записал в ${MEAL_LABELS_RU[result.meal]}:\n` : "";
  const known = logged.filter((item) => item.calories != null);
  const total =
    known.length > 0
      ? `\nИтого: ${known.reduce((sum, item) => sum + (item.calories ?? 0), 0)} ккал`
      : "";
  const hint =
    logged.length > 0
      ? "\n\nЕсли ошибся — напиши «отмена» или ответь на это сообщение с уточнением."
      : "";
  return `${header}${lines}${total}${hint}`;
}
