# Changelog

## Unreleased

A missing brand is logged as the closest generic of the same food, and the
reply says the brand was not found. Search records which query and region
produced each candidate list. A Russian request that comes back in Latin is
logged once: FatSecret accepted the region and did not return error 208, so
the key is not applying RU localization.

Each Gemini model has a 20s limit. 503, 429, and timeouts move on to the next
model without the SDK retrying them. Match uses thinking level low on Gemini
3 and 4. Model order stays `GEMINI_MODELS`.

Interactions requests on Gemini API v1 send one `user_input` step. Content
parts (`text`, `image`, `audio`) sit inside that step. A bare `text` step is
rejected with 400, and that 400 is not retried on the next model.

## 2.0.0

### Search

FatSecret treats a missing `region` as the United States and ignores `language`
unless `region` is set. 1.0 never sent either, and Gemini searched in English
only, so US generics and US brands won over Russian foods.

2.0 sends `region=RU` and `language=ru` (override with `FATSECRET_REGION` /
`FATSECRET_LANGUAGE`). The Russian query runs first, then the English query in
the same region. The US database is used only when that region returns nothing.
Error 208 (invalid region — localization is Premier and may be off for the
key) drops region and language for the rest of the process and logs a warning.
`food.get.v4` uses the same region as the search that returned the `food_id`.
Candidates are ranked toward the named brand, otherwise a generic, with
Cyrillic names ahead of unrelated brands.

### Recognition and the diary reply

Gemini now returns a Russian search query, a brand, a portion note, and an
optional meal (`на завтрак` and the rest). The prompt treats a photo plus
caption, text, or voice as one meal, uses metric household measures, and
applies «половину» / «полпачки» to the labelled weight. The reply shows
kilocalories and protein / fat / carbs, plus a total. Millilitre-only servings
are logged as millilitres.

`отмена`, `/undo`, or a reply to the bot's message deletes the last rows
(`food_entry.delete`). A reply can include a correction; a reply to the photo
within 15 minutes is parsed again with that image.

### Combined messages

A photo waits for a caption companion (about 1.5s), a following text or voice
(about 8s if the photo has no caption, then a short pause after the companion),
a reply to that photo, or the rest of a Telegram album. One Gemini call then
sees the image and the words together. Text or voice alone is still immediate.

### Dependencies

| Package | Was | Now |
| --- | --- | --- |
| Node.js | 24 (Maintenance LTS) | 26 (Active LTS) |
| TypeScript | 7.0.2 | 7.0.2 (already current) |
| `@google/genai` | 2.21.0 | 3.7.0 |
| `grammy` | 1.46.0 | 1.48.0 |
| `zod` | 4.5.4 | 4.6.7 |
| `@types/node` | 26.5.0 | 26.6.11 |
| `oauth-1.0a` | 2.2.6 | 2.2.6 (still the latest; still used) |

Default models are `gemini-4-hydrogen` (low thinking), then `gemini-3.8-flash`
and `gemini-3.5-flash-lite`. `@google/genai` 3.x defaults the Gemini Developer
API to `v1`. The Interactions API (`output_text`, `response_format`) is unchanged.
Transitive `ws` is 8.23.1.

Deploy uses the system `node` on PATH and refuses anything older than 26.
It does not call nvm.

## 1.0.0

Voice, text, or a photo with an optional caption. Gemini extracts foods, FatSecret
search and a second Gemini call pick a product, a gram serving is written to the
diary.
