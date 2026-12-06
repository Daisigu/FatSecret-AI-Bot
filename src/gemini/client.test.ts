import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { GeminiClient } from "./client.ts";

const mealJson = JSON.stringify({
  items: [
    {
      food_query_ru: "йогурт Dalat",
      food_query_en: "dalat yogurt",
      food_name_ru: "йогурт Dalat",
      brand: "Dalat",
      grams: 150,
      portion_note: null,
    },
  ],
  meal: null,
  clarification_needed: null,
});

interface SentRequest {
  url: string;
  body: {
    model?: string;
    input?: Array<{
      type?: string;
      text?: string;
      content?: Array<{ type?: string; text?: string; data?: string; mime_type?: string }>;
    }>;
    response_format?: { type?: string };
  };
}

function interactionResponse(text: string, status = 200): Response {
  return new Response(
    JSON.stringify({
      id: "interaction-1",
      status: "completed",
      steps: [{ type: "model_output", content: [{ type: "text", text }] }],
    }),
    { status, headers: { "content-type": "application/json" } }
  );
}

async function withFetch(
  handler: (request: Request, calls: SentRequest[]) => Response | Promise<Response>,
  run: (calls: SentRequest[]) => Promise<void>
): Promise<void> {
  const calls: SentRequest[] = [];
  const original = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    const request = input instanceof Request ? input : new Request(input, init);
    const raw = await request.clone().text();
    calls.push({ url: request.url, body: JSON.parse(raw) as SentRequest["body"] });
    return handler(request, calls);
  };
  try {
    await run(calls);
  } finally {
    globalThis.fetch = original;
  }
}

function userStep(body: SentRequest["body"]) {
  assert.ok(Array.isArray(body.input), "input is an array of steps");
  assert.equal(body.input.length, 1, "one user turn, not a list of raw content parts");
  const step = body.input[0];
  assert.ok(step);
  assert.equal(step.type, "user_input");
  assert.ok(Array.isArray(step.content));
  assert.equal(step.text, undefined);
  return step.content;
}

describe("Gemini Interactions request on API v1", { concurrency: 1 }, () => {
  it("sends a text message as one user_input step", async () => {
    await withFetch(
      () => interactionResponse(mealJson),
      async (calls) => {
        const client = new GeminiClient("test-key", ["gemini-4-hydrogen"]);
        await client.extractMeal({ text: "Dalat milk йогурт, 150 гр" });
        assert.equal(calls.length, 1);
        const call = calls[0];
        assert.ok(call);
        assert.match(call.url, /\/v1\/interactions(\?|$)/);
        assert.doesNotMatch(call.url, /v1beta/);
        const content = userStep(call.body);
        assert.ok(content.some((part) => part.type === "text" && part.text?.includes("Dalat milk йогурт, 150 гр")));
        assert.ok(content.some((part) => part.type === "text" && part.text?.includes("парсер дневника")));
        assert.ok(content.every((part) => part.type === "text"));
        assert.equal(call.body.response_format?.type, "text");
        assert.equal(call.body.model, "gemini-4-hydrogen");
      }
    );
  });

  it("sends a photo inside the same user_input content", async () => {
    const image = Buffer.from("jpeg-bytes");
    await withFetch(
      () => interactionResponse(mealJson),
      async (calls) => {
        const client = new GeminiClient("test-key", ["gemini-4-hydrogen"]);
        await client.extractMeal({ images: [{ data: image, mimeType: "image/jpeg" }] });
        const content = userStep(calls[0]?.body ?? {});
        const photo = content.find((part) => part.type === "image");
        assert.ok(photo);
        assert.equal(photo.data, image.toString("base64"));
        assert.equal(photo.mime_type, "image/jpeg");
        assert.equal(content.filter((part) => part.type === "text").length, 1);
      }
    );
  });

  it("sends a voice note inside the same user_input content", async () => {
    const audio = Buffer.from("ogg-bytes");
    await withFetch(
      () => interactionResponse(mealJson),
      async (calls) => {
        const client = new GeminiClient("test-key", ["gemini-4-hydrogen"]);
        await client.extractMeal({ audios: [audio] });
        const content = userStep(calls[0]?.body ?? {});
        const voice = content.find((part) => part.type === "audio");
        assert.ok(voice);
        assert.equal(voice.data, audio.toString("base64"));
        assert.equal(voice.mime_type, "audio/ogg");
      }
    );
  });

  it("sends a photo, voice, and caption in one user_input", async () => {
    const image = Buffer.from("jpeg-bytes");
    const audio = Buffer.from("ogg-bytes");
    await withFetch(
      () => interactionResponse(mealJson),
      async (calls) => {
        const client = new GeminiClient("test-key", ["gemini-4-hydrogen"]);
        await client.extractMeal({
          images: [{ data: image, mimeType: "image/jpeg" }],
          audios: [audio],
          text: "150 г, половина",
        });
        const content = userStep(calls[0]?.body ?? {});
        assert.equal(content.filter((part) => part.type === "image").length, 1);
        assert.equal(content.filter((part) => part.type === "audio").length, 1);
        assert.ok(content.some((part) => part.type === "text" && part.text?.includes("150 г, половина")));
      }
    );
  });

  it("sends candidate matching as user_input too", async () => {
    await withFetch(
      () => interactionResponse(JSON.stringify({ selections: [{ index: 0, food_id: "42" }] })),
      async (calls) => {
        const client = new GeminiClient("test-key", ["gemini-4-hydrogen"]);
        const chosen = await client.matchBestCandidates(
          [
            {
              queryRu: "йогурт Dalat",
              queryEn: "dalat yogurt",
              nameRu: "йогурт Dalat",
              brand: "Dalat",
              grams: 150,
              portionNote: null,
            },
          ],
          [
            [
              {
                food_id: "42",
                food_name: "Йогурт Dalat",
                food_type: "Brand",
                brand_name: "Dalat",
                food_description: "Per 100g - Calories: 60kcal",
              },
            ],
          ]
        );
        assert.deepEqual(chosen, ["42"]);
        const content = userStep(calls[0]?.body ?? {});
        assert.ok(content.some((part) => part.type === "text" && part.text?.includes("йогурт Dalat")));
      }
    );
  });

  it("does not try the next model after a 400", async () => {
    await withFetch(
      () =>
        new Response(JSON.stringify({ error: { message: "input type is not supported in v1" } }), {
          status: 400,
          headers: { "content-type": "application/json" },
        }),
      async (calls) => {
        const client = new GeminiClient("test-key", ["gemini-4-hydrogen", "gemini-3.8-flash", "gemini-3.5-flash-lite"]);
        await assert.rejects(
          () => client.extractMeal({ text: "яблоко" }),
          (err: unknown) => typeof err === "object" && err !== null && "status" in err && err.status === 400
        );
        assert.equal(calls.length, 1);
        assert.equal(calls[0]?.body.model, "gemini-4-hydrogen");
      }
    );
  });

  it("still tries the next model when the first one is missing", async () => {
    await withFetch(
      (_request, calls) =>
        calls.length === 1
          ? new Response(JSON.stringify({ error: { message: "model not found" } }), {
              status: 404,
              headers: { "content-type": "application/json" },
            })
          : interactionResponse(mealJson),
      async (calls) => {
        const client = new GeminiClient("test-key", ["missing-model", "gemini-3.8-flash"]);
        const parsed = await client.extractMeal({ text: "яблоко" });
        assert.equal(parsed.items[0]?.food_name_ru, "йогурт Dalat");
        assert.equal(calls.length, 2);
        assert.equal(calls[1]?.body.model, "gemini-3.8-flash");
      }
    );
  });

  it("sends a low thinking level on the match call for gemini 3", async () => {
    await withFetch(
      () => interactionResponse(JSON.stringify({ selections: [{ index: 0, food_id: "42" }] })),
      async (calls) => {
        const client = new GeminiClient("test-key", ["gemini-3.8-flash"]);
        await client.matchBestCandidates(
          [
            {
              queryRu: "йогурт",
              queryEn: "yogurt",
              nameRu: "йогурт",
              brand: null,
              grams: 150,
              portionNote: null,
            },
          ],
          [
            [
              {
                food_id: "42",
                food_name: "Plain Yogurt",
                food_type: "Generic",
                food_description: "Per 100g",
              },
            ],
          ]
        );
        const body = calls[0]?.body as { generation_config?: { thinking_level?: string } };
        assert.equal(body.generation_config?.thinking_level, "low");
      }
    );
  });

  it("does not retry a 503 on the same model", async () => {
    await withFetch(
      (_request, calls) =>
        calls.length === 1
          ? new Response(JSON.stringify({ error: { message: "high demand" } }), {
              status: 503,
              headers: { "content-type": "application/json" },
            })
          : interactionResponse(mealJson),
      async (calls) => {
        const client = new GeminiClient("test-key", ["gemini-4-hydrogen", "gemini-3.8-flash"]);
        const parsed = await client.extractMeal({ text: "яблоко" });
        assert.equal(parsed.items[0]?.food_name_ru, "йогурт Dalat");
        assert.equal(calls.length, 2);
        assert.equal(calls[1]?.body.model, "gemini-3.8-flash");
      }
    );
  });

  it("abandons a model that exceeds the per-model timeout", { timeout: 2000 }, async () => {
    await withFetch(
      (_request, calls) =>
        calls.length === 1 ? new Promise(() => undefined) : interactionResponse(mealJson),
      async (calls) => {
        const client = new GeminiClient("test-key", ["gemini-4-hydrogen", "gemini-3.8-flash"], { timeoutMs: 40 });
        const parsed = await client.extractMeal({ text: "яблоко" });
        assert.equal(parsed.items[0]?.food_name_ru, "йогурт Dalat");
        assert.equal(calls.length, 2);
        assert.equal(calls[1]?.body.model, "gemini-3.8-flash");
      }
    );
  });
});
