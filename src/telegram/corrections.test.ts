import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { correctionText, isUndoCommand, routeIncoming } from "./corrections.ts";

describe("isUndoCommand", () => {
  it("accepts the short Russian phrases and /undo", () => {
    for (const phrase of ["отмена", "Отмена!", "удали", "удали последнюю запись", "не то", "/undo", "/undo@fatbot"]) {
      assert.equal(isUndoCommand(phrase), true, phrase);
    }
  });

  it("does not treat a meal description as undo", () => {
    assert.equal(isUndoCommand("удали молоко из рецепта, я съел кашу"), false);
    assert.equal(isUndoCommand("яблоко"), false);
  });
});

describe("routeIncoming", () => {
  const base = {
    confirmationMessageId: 50,
    recentPhotoMessageIds: [10],
    recentPhotoAgeMs: 60_000,
    grouperOpen: false,
  };

  it("undo wins over a reply", () => {
    assert.equal(
      routeIncoming({ ...base, kind: "text", text: "отмена", replyToMessageId: 50 }),
      "undo"
    );
  });

  it("a reply to the confirmation replaces the last entry", () => {
    assert.equal(
      routeIncoming({ ...base, kind: "text", text: "нектарин был 80 г", replyToMessageId: 50 }),
      "replace-last"
    );
  });

  it("a reply to the photo reuses the image while it is remembered", () => {
    assert.equal(
      routeIncoming({ ...base, kind: "voice", replyToMessageId: 10 }),
      "clarify-photo"
    );
  });

  it("leaves a photo reply to the grouper while the bundle is still open", () => {
    assert.equal(
      routeIncoming({ ...base, kind: "text", text: "200 г", replyToMessageId: 10, grouperOpen: true }),
      "group"
    );
  });

  it("does not reuse a photo after the memory window", () => {
    assert.equal(
      routeIncoming({ ...base, kind: "text", text: "200 г", replyToMessageId: 10, recentPhotoAgeMs: 16 * 60 * 1000 }),
      "group"
    );
  });
});

describe("correctionText", () => {
  it("includes the previous lines so a partial fix still has the rest of the meal", () => {
    const text = correctionText("✅ нектарин — 120 г\n✅ творог — 50 г", "нектарин был 80 г");
    assert.match(text, /нектарин — 120 г/);
    assert.match(text, /полный список/);
    assert.match(text, /нектарин был 80 г/);
  });
});
