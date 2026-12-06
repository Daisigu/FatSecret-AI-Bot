# Meal logging flow

The bot turns one thing the user ate into FatSecret diary rows. Version 1.0 did
that for a single voice note, text message, or photo. The weak spots below are
from that version. The 2.0 section is what the code does now.

## Path

1. **Telegram.** grammY long-polling. Only `TELEGRAM_ALLOWED_USER_IDS` get past
   the first middleware. `/start` and `/id` are local. A voice note, text, photo,
   or image document is a meal.
2. **Download.** Voice and photos are fetched from `api.telegram.org` as bytes.
   Voice stays OGG/Opus. The largest photo size is used. A photo caption was
   read, but only from that same message.
3. **Gemini extract.** One Interactions API call with a JSON schema. The model
   returns `food_query_en`, `food_name_ru`, and `grams` per item. Voice, text,
   and photo each had their own entry point, so a follow-up message could not
   join the photo.
4. **FatSecret search.** `foods.search` (v1) with the English query and
   `max_results=15`. No `region`, no `language`.
5. **Gemini match.** A second call picks a `food_id` from those candidates, or
   null. Empty candidate lists skip the call. The prompt prefers `Generic`.
6. **Portion.** `food.get.v4` loads servings. A gram serving is required.
   Diary units are `grams / (metric_serving_amount / number_of_units)`.
7. **Write.** `food_entry.create` for today in `TIMEZONE` (default
   `Europe/Moscow`). Meal comes only from the clock: 05–11 breakfast, 11–16
   lunch, 16–22 dinner, otherwise a snack.
8. **Reply.** The status message is edited into a Russian list: logged, no
   match, no gram serving, or an error. Calories are not shown. Nothing can
   undo a row.

## Weak spots in 1.0

- **Search is the US database.** FatSecret's own docs: omitting `region`
  defaults to `US`, and `language` is ignored unless `region` is set. Both
  params exist on `foods.search` and `food.get` (Premier localization). The
  client never sent them, and Gemini was told to search in English and to drop
  brands. Russian packs (Простоквашино, Мистраль, and the rest) lose to US
  generics and US brands. The matcher then prefers `Generic`, which in that
  result set is USDA-style food, not a CIS product.
- **The reply hides a bad match.** Name and grams only. A wrong product with
  similar grams looks successful.
- **No correction.** A bad row stays until the user deletes it in the FatSecret
  app. `food_entry.delete` was unused.
- **Photo caption is the only combined input.** A voice or text sent just after
  a photo is a second meal. The in-flight lock answers "still processing" and
  drops it. Reply-to the photo is ignored. Telegram albums (`media_group_id`)
  are logged as separate meals.
- **Portions.** Household measures are a rough model guess. Servings that are
  only millilitres fail with "no gram serving". "Ate half" / "полпачки" is not
  called out. The user cannot name the meal ("на завтрак"); the clock decides.
- **One English query.** A Russian dish name is translated before it ever hits
  a database that is indexed in Russian when `language=ru`.
- **No tests** around search params, portion math, or message grouping.
- **Stack.** `@google/genai` 2.x while 3.x is current (Interactions stays the
  right API; the SDK default moved to Gemini API `v1`). Node 24 is Maintenance
  LTS; Node 26 is Active LTS. Default models were `gemini-3.8-flash`,
  `gemini-3.7-flash`, `gemini-3.6-flash`. 3.7 is routed to 3.8. Google's
  current general model is `gemini-4-hydrogen`.

## What 2.0 changes

- Search sends `region` and `language` together (default `RU` / `ru`). The
  Russian query runs first, then the English query in the same region. US
  (`FATSECRET_FALLBACK_REGION`, default `US` / `en`) runs only when the region
  returned nothing. If FatSecret answers `208 Invalid region`, later calls omit
  region and language (the API then defaults to US) and a warning is logged
  once. Candidates are ranked toward the named brand, otherwise toward a
  generic, with Cyrillic names ahead of unrelated brands.
- `food.get.v4` uses the same region as the search that produced the `food_id`.
- The extract schema also asks for a Russian query, brand, portion note, and an
  optional meal. The prompt treats photo + caption/text/voice as one meal,
  uses metric household measures, and applies "half a pack" to the label weight.
- The reply shows kilocalories and protein / fat / carbs, plus a total.
  `отмена`, `/undo`, or a reply to the bot's message fixes a mistake
  (`food_entry.delete`, then a new parse if they replied with a correction).
  A reply to the photo within 15 minutes is parsed again with that image.
- Photos wait briefly for a caption companion, a following text or voice, or
  the rest of an album, then one Gemini call sees the image and the words
  together. Text or voice alone is still immediate.
- Millilitre-only servings are accepted at 1 g ≈ 1 ml and labelled `мл`.
- Runtime is Node 26. Dependencies are the current stable releases. Default
  model is `gemini-4-hydrogen` (low thinking) with `gemini-3.8-flash` and
  `gemini-3.5-flash-lite` behind it.

Localization is Premier on the FatSecret key. Without Russia enabled, search
falls back to the US database and the log line says so. That path needs the
owner's credentials to confirm.
