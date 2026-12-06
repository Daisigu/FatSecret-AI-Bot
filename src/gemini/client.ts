import { GoogleGenAI } from "@google/genai";
import type { FoodSearchItem } from "../fatsecret/types.ts";
import { logger } from "../utils/logger.ts";
import {
  EXTRACT_RESPONSE_FORMAT,
  MATCH_RESPONSE_FORMAT,
  buildMatchPrompt,
  buildMealParts,
  matchPayload,
  mealInputLabel,
  parseExtractedMeal,
  parseMatchSelections,
  type MatchRequestItem,
  type MealContentPart,
  type MealInput,
  type ParsedResponse,
} from "./food.ts";

function getOutputText(interaction: { output_text?: string }): string {
  return interaction.output_text ?? "";
}

/**
 * v1 Interactions steps are turns. A bare `{type:"text"|"image"|"audio"}` is a
 * content part inside `user_input`, and the API rejects it as a step (400).
 */
function userInput(content: MealContentPart[]): [{ type: "user_input"; content: MealContentPart[] }] {
  return [{ type: "user_input", content }];
}

/** A 400 is the request, not the model. The next model would fail the same way. */
function isRejectedRequest(err: unknown): boolean {
  if (typeof err !== "object" || err === null || !("status" in err)) return false;
  return err.status === 400;
}

const MODEL_TIMEOUT_MS = 20_000;

/** Gemini 3 and 4 accept thinking_level. Older names are left unset so a 400 cannot stop the pool. */
function thinkingOptions(model: string): { generation_config?: { thinking_level: "low" } } {
  if (/^gemini-[34]/.test(model)) return { generation_config: { thinking_level: "low" } };
  return {};
}

export class GeminiClient {
  private ai: GoogleGenAI;
  private models: string[];
  private timeoutMs: number;

  constructor(apiKey: string, models: string[], options?: { timeoutMs?: number }) {
    if (models.length === 0) {
      throw new Error("Gemini model pool is empty");
    }
    this.models = [...models];
    this.timeoutMs = options?.timeoutMs ?? MODEL_TIMEOUT_MS;
    this.ai = new GoogleGenAI({ apiKey });
  }

  private requestOptions(): { timeout_ms: number; retries: { strategy: "none" }; retry_codes: string[] } {
    return { timeout_ms: this.timeoutMs, retries: { strategy: "none" }, retry_codes: [] };
  }

  private async runBounded<T>(model: string, run: () => Promise<T>): Promise<T> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([
        run(),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => {
            reject(new Error(`Gemini ${model} timed out after ${this.timeoutMs}ms`));
          }, this.timeoutMs);
        }),
      ]);
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  /** Next call starts with the model that just worked, so we don't re-hit a depleted quota. */
  private preferModel(model: string): void {
    this.models = [model, ...this.models.filter((item) => item !== model)];
  }

  private async withModelFallback<T>(label: string, run: (model: string) => Promise<T>): Promise<T> {
    let lastError: unknown;
    for (let i = 0; i < this.models.length; i++) {
      const model = this.models[i]!;
      try {
        logger.info(`[pipeline] Gemini ${label} trying`, { model, attempt: i + 1, of: this.models.length });
        const result = await this.runBounded(model, () => run(model));
        this.preferModel(model);
        logger.info(`[pipeline] Gemini ${label} ok`, { model, attempt: i + 1 });
        return result;
      } catch (err) {
        lastError = err;
        logger.warn(`[pipeline] Gemini ${label} failed`, {
          model,
          attempt: i + 1,
          of: this.models.length,
          error: err instanceof Error ? err.message : String(err),
        });
        if (isRejectedRequest(err)) throw err;
      }
    }
    throw lastError instanceof Error ? lastError : new Error(`Gemini ${label} failed on all models`);
  }

  /** One recognition call. Image, voice, and text in `input` are sent together. */
  async extractMeal(input: MealInput): Promise<ParsedResponse> {
    const label = mealInputLabel(input);
    return this.withModelFallback(label, async (model) => {
      const interaction = await this.ai.interactions.create({
        model,
        input: userInput(buildMealParts(input)),
        response_format: EXTRACT_RESPONSE_FORMAT,
        ...thinkingOptions(model),
      }, this.requestOptions());
      const parsed = parseExtractedMeal(getOutputText(interaction));
      logger.info("[pipeline] Gemini extractMeal", { source: label, ...parsed });
      return parsed;
    });
  }

  /**
   * Pick a food_id per item. Empty candidate lists stay null with no Gemini call.
   * Prefer the named brand, otherwise a generic, and skip a US product when a
   * Russian one is in the list.
   */
  async matchBestCandidates(
    items: MatchRequestItem[],
    candidatesByItem: FoodSearchItem[][]
  ): Promise<(string | null)[]> {
    const result: (string | null)[] = new Array(items.length).fill(null);
    const matchIndexes: number[] = [];
    for (let i = 0; i < items.length; i++) {
      if ((candidatesByItem[i]?.length ?? 0) > 0) matchIndexes.push(i);
    }
    if (matchIndexes.length === 0) {
      logger.info("[pipeline] Gemini matchBestCandidates skipped", { reason: "no candidates" });
      return result;
    }

    const payload = matchPayload(
      items.filter((_, index) => matchIndexes.includes(index)),
      candidatesByItem.filter((_, index) => matchIndexes.includes(index))
    ).map((row, position) => ({ ...row, index: matchIndexes[position] }));

    const interaction = await this.withModelFallback("matchBestCandidates", (model) =>
      this.ai.interactions.create({
        model,
        input: userInput([{ type: "text", text: buildMatchPrompt(payload) }]),
        response_format: MATCH_RESPONSE_FORMAT,
        ...thinkingOptions(model),
      }, this.requestOptions())
    );

    const selections = parseMatchSelections(getOutputText(interaction));
    for (const selection of selections) {
      if (selection.index >= 0 && selection.index < result.length) {
        result[selection.index] = selection.food_id;
      }
    }
    logger.info("[pipeline] Gemini matchBestCandidates", { selections, chosenFoodIds: result });
    return result;
  }
}
