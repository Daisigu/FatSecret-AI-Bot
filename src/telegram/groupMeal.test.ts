import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  COMPANION_DEBOUNCE_MS,
  MEDIA_GROUP_WINDOW_MS,
  PHOTO_ALONE_WINDOW_MS,
  PHOTO_WITH_CAPTION_WINDOW_MS,
  MealGrouper,
  type InboundMealMessage,
} from "./groupMeal.ts";

const USER = 7;
const CHAT = 9;

function text(at: number, body: string, replyToMessageId?: number): InboundMealMessage {
  return { kind: "text", userId: USER, chatId: CHAT, messageId: at, at, text: body, replyToMessageId };
}

function voice(at: number, replyToMessageId?: number): InboundMealMessage {
  return { kind: "voice", userId: USER, chatId: CHAT, messageId: at, at, fileId: `voice-${at}`, replyToMessageId };
}

function photo(
  at: number,
  extra: Partial<Extract<InboundMealMessage, { kind: "photo" }>> = {}
): InboundMealMessage {
  return {
    kind: "photo",
    userId: USER,
    chatId: CHAT,
    messageId: at,
    at,
    fileId: `photo-${at}`,
    mimeType: "image/jpeg",
    ...extra,
  };
}

describe("MealGrouper", () => {
  it("logs text or voice alone immediately", () => {
    const grouper = new MealGrouper();
    const texts = grouper.push(text(1, "яблоко 150 грамм"));
    assert.equal(texts.length, 1);
    assert.deepEqual(texts[0]?.texts, ["яблоко 150 грамм"]);
    assert.equal(texts[0]?.photos.length, 0);

    const voices = grouper.push(voice(2));
    assert.equal(voices[0]?.voices[0]?.fileId, "voice-2");
    assert.equal(grouper.hasOpen(USER), false);
  });

  it("keeps a caption on the photo and waits only briefly", () => {
    const grouper = new MealGrouper();
    assert.deepEqual(grouper.push(photo(0, { caption: "200 г, половина" })), []);
    assert.equal(grouper.nextDeadline(), PHOTO_WITH_CAPTION_WINDOW_MS);
    assert.deepEqual(grouper.flushDue(PHOTO_WITH_CAPTION_WINDOW_MS - 1), []);
    const [bundle] = grouper.flushDue(PHOTO_WITH_CAPTION_WINDOW_MS);
    assert.deepEqual(bundle?.texts, ["200 г, половина"]);
    assert.equal(bundle?.photos[0]?.fileId, "photo-0");
  });

  it("waits longer for a photo with no caption", () => {
    const grouper = new MealGrouper();
    grouper.push(photo(0));
    assert.equal(grouper.nextDeadline(), PHOTO_ALONE_WINDOW_MS);
    assert.equal(grouper.flushDue(PHOTO_ALONE_WINDOW_MS - 1).length, 0);
    assert.equal(grouper.flushDue(PHOTO_ALONE_WINDOW_MS)[0]?.photos.length, 1);
  });

  it("joins a following text or voice into the open photo", () => {
    const grouper = new MealGrouper();
    grouper.push(photo(0));
    assert.deepEqual(grouper.push(text(2_000, "это гречка с маслом")), []);
    assert.deepEqual(grouper.push(voice(2_100)), []);
    const [bundle] = grouper.flushDue(2_100 + COMPANION_DEBOUNCE_MS);
    assert.deepEqual(bundle?.texts, ["это гречка с маслом"]);
    assert.equal(bundle?.voices.length, 1);
    assert.equal(bundle?.photos.length, 1);
    assert.equal(grouper.push(text(9_000, "яблоко")).length, 1);
  });

  it("splits a late text off an expired photo", () => {
    const grouper = new MealGrouper();
    grouper.push(photo(0));
    const ready = grouper.push(text(PHOTO_ALONE_WINDOW_MS + 10, "яблоко 100 г"));
    assert.equal(ready.length, 2);
    assert.equal(ready[0]?.photos.length, 1);
    assert.equal(ready[0]?.texts.length, 0);
    assert.deepEqual(ready[1]?.texts, ["яблоко 100 г"]);
  });

  it("attaches a reply to the photo even after the quiet window", () => {
    const grouper = new MealGrouper();
    grouper.push(photo(0, { caption: "тарелка" }));
    const ready = grouper.push(text(5_000, "съел половину", 0));
    assert.deepEqual(ready, []);
    const [bundle] = grouper.flushDue(5_000 + COMPANION_DEBOUNCE_MS);
    assert.deepEqual(bundle?.texts, ["тарелка", "съел половину"]);
    assert.equal(bundle?.photos.length, 1);
  });

  it("collects an album and refuses a different album", () => {
    const grouper = new MealGrouper();
    grouper.push(photo(0, { mediaGroupId: "album-1" }));
    grouper.push(photo(100, { mediaGroupId: "album-1", caption: "ужин" }));
    assert.equal(grouper.nextDeadline(), 100 + MEDIA_GROUP_WINDOW_MS);
    const [album] = grouper.flushDue(100 + MEDIA_GROUP_WINDOW_MS);
    assert.equal(album?.photos.length, 2);
    assert.deepEqual(album?.texts, ["ужин"]);

    const other = new MealGrouper();
    other.push(photo(0, { mediaGroupId: "album-1" }));
    const split = other.push(photo(100, { mediaGroupId: "album-2" }));
    assert.equal(split.length, 1);
    assert.equal(split[0]?.photos.length, 1);
    assert.equal(other.flushDue(100 + MEDIA_GROUP_WINDOW_MS)[0]?.photos[0]?.fileId, "photo-100");
  });

  it("joins two loose photos and discard drops the open one", () => {
    const grouper = new MealGrouper();
    grouper.push(photo(0));
    grouper.push(photo(500));
    const [bundle] = grouper.flushDue(500 + PHOTO_ALONE_WINDOW_MS);
    assert.equal(bundle?.photos.length, 2);

    const dropped = new MealGrouper();
    dropped.push(photo(0));
    dropped.discard(USER);
    assert.equal(dropped.hasOpen(USER), false);
    assert.deepEqual(dropped.flushDue(PHOTO_ALONE_WINDOW_MS), []);
  });
});
