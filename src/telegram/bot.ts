import { Bot, type Context } from "grammy";
import { config } from "../config.ts";
import { FatSecretClient } from "../fatsecret/client.ts";
import { GeminiClient } from "../gemini/client.ts";
import type { MealInput } from "../gemini/food.ts";
import { logMeal, type LogMealResult } from "../pipeline/logMeal.ts";
import { fetchBuffer } from "../utils/http.ts";
import { logger } from "../utils/logger.ts";
import { correctionText, routeIncoming, type IncomingRoute } from "./corrections.ts";
import { formatItemLines, formatMealReply } from "./formatReply.ts";
import { MealGrouper, type InboundMealMessage, type MealBundle, type MealMessageBase } from "./groupMeal.ts";

const MAX_IMAGES = 4;

interface RecentMeal {
  confirmationMessageId: number;
  entryIds: string[];
  photos: MealBundle["photos"];
  summary: string;
  at: number;
}

interface LogJob {
  userId: number;
  chatId: number;
  bundle: MealBundle;
  epoch: number;
  replaceEntryIds: string[];
  previousSummary?: string;
}

function pendingText(bundle: MealBundle): string {
  const photo = bundle.photos.length > 0;
  const voice = bundle.voices.length > 0;
  const note = bundle.texts.length > 0;
  if (photo && voice) return "📷🎧 Смотрю фото, слушаю уточнение и записываю...";
  if (photo && note) return "📷 Смотрю фото с уточнением и записываю...";
  if (photo) return "📷 Смотрю фото и записываю в дневник...";
  if (voice) return "🎧 Слушаю и записываю в дневник...";
  return "📝 Читаю и записываю в дневник...";
}

function failureText(bundle: MealBundle): string {
  if (bundle.photos.length > 0) return "❌ Что-то пошло не так при обработке фото. Попробуй ещё раз.";
  if (bundle.voices.length > 0) return "❌ Что-то пошло не так при обработке голосового сообщения. Попробуй ещё раз.";
  return "❌ Что-то пошло не так при обработке сообщения. Попробуй ещё раз.";
}

function loggedIds(result: LogMealResult): string[] {
  return result.items.flatMap((item) => (item.status === "logged" ? [item.entryId] : []));
}

export function createBot() {
  const bot = new Bot(config.telegram.botToken);
  const gemini = new GeminiClient(config.gemini.apiKey, config.gemini.models);
  const fatsecret = new FatSecretClient(
    config.fatsecret.consumerKey,
    config.fatsecret.consumerSecret,
    config.fatsecret.accessToken,
    config.fatsecret.accessTokenSecret,
    {
      preferred: { region: config.fatsecret.region, language: config.fatsecret.language },
      fallback: {
        region: config.fatsecret.fallbackRegion,
        language: config.fatsecret.fallbackLanguage,
      },
    }
  );
  void fatsecret.probeLocalization();
  const grouper = new MealGrouper();
  const recent = new Map<number, RecentMeal>();
  const epochs = new Map<number, number>();
  const jobs: LogJob[] = [];
  let draining = false;
  let activeJob: LogJob | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;

  function epochOf(userId: number): number {
    return epochs.get(userId) ?? 0;
  }

  function stale(job: LogJob): boolean {
    return epochOf(job.userId) !== job.epoch;
  }

  async function download(fileId: string): Promise<Buffer> {
    const file = await bot.api.getFile(fileId);
    if (!file.file_path) throw new Error("Telegram did not return a file_path");
    const url = `https://api.telegram.org/file/bot${config.telegram.botToken}/${file.file_path}`;
    return fetchBuffer(url);
  }

  async function toMealInput(bundle: MealBundle, previousSummary?: string): Promise<MealInput> {
    const images = [];
    for (const photo of bundle.photos.slice(0, MAX_IMAGES)) {
      images.push({ data: await download(photo.fileId), mimeType: photo.mimeType });
    }
    const audios = [];
    for (const voice of bundle.voices) audios.push(await download(voice.fileId));
    const spoken = bundle.texts.map((line) => line.trim()).filter(Boolean).join("\n");
    let text: string | undefined;
    if (previousSummary) {
      text = correctionText(previousSummary, spoken || "Уточнение в голосовом сообщении.");
    } else if (spoken) {
      text = spoken;
    }
    return { images, audios, text };
  }

  async function deleteEntries(ids: string[]): Promise<{ deleted: number; remaining: string[] }> {
    const remaining: string[] = [];
    let deleted = 0;
    for (const id of ids) {
      try {
        await fatsecret.deleteFoodEntry(id);
        deleted += 1;
      } catch (error) {
        remaining.push(id);
        logger.error("[pipeline] food_entry.delete failed", error);
      }
    }
    return { deleted, remaining };
  }

  async function runJob(job: LogJob): Promise<void> {
    activeJob = job;
    const pending = await bot.api.sendMessage(job.chatId, pendingText(job.bundle));
    const edit = (text: string) => bot.api.editMessageText(job.chatId, pending.message_id, text);
    try {
      if (stale(job)) {
        await edit("Отменил, в дневник ничего не записывал.");
        return;
      }
      if (job.replaceEntryIds.length > 0) {
        const removed = await deleteEntries(job.replaceEntryIds);
        if (removed.remaining.length > 0) {
          recent.set(job.userId, {
            confirmationMessageId: pending.message_id,
            entryIds: removed.remaining,
            photos: job.bundle.photos,
            summary: job.previousSummary ?? "",
            at: Date.now(),
          });
          await edit("❌ Не смог удалить предыдущую запись, новую не добавлял — иначе в дневнике будет дубль.");
          return;
        }
      }
      const result = await logMeal(await toMealInput(job.bundle, job.previousSummary), gemini, fatsecret, {
        timezone: config.timezone,
      });
      if (stale(job)) {
        await deleteEntries(loggedIds(result));
        recent.delete(job.userId);
        await edit("Отменил, в дневнике ничего не оставил.");
        return;
      }
      await edit(formatMealReply(result));
      recent.set(job.userId, {
        confirmationMessageId: pending.message_id,
        entryIds: loggedIds(result),
        photos: job.bundle.photos,
        summary: formatItemLines(result),
        at: Date.now(),
      });
    } catch (error) {
      logger.error("Failed to process meal message", error);
      await edit(failureText(job.bundle));
    } finally {
      activeJob = undefined;
    }
  }

  async function drain(): Promise<void> {
    if (draining) return;
    draining = true;
    try {
      while (jobs.length > 0) {
        const job = jobs.shift();
        if (job) await runJob(job);
      }
    } finally {
      draining = false;
    }
  }

  function enqueue(job: LogJob): void {
    jobs.push(job);
    void drain();
  }

  function enqueueBundle(
    bundle: MealBundle,
    extra?: { replaceEntryIds?: string[]; previousSummary?: string }
  ): void {
    logger.info("[pipeline] meal bundle", {
      userId: bundle.userId,
      photos: bundle.photos.length,
      voices: bundle.voices.length,
      texts: bundle.texts,
    });
    enqueue({
      userId: bundle.userId,
      chatId: bundle.chatId,
      bundle,
      epoch: epochOf(bundle.userId),
      replaceEntryIds: extra?.replaceEntryIds ?? [],
      previousSummary: extra?.previousSummary,
    });
  }

  function armTimer(): void {
    if (timer) clearTimeout(timer);
    const deadline = grouper.nextDeadline();
    if (deadline == null) {
      timer = undefined;
      return;
    }
    timer = setTimeout(() => {
      const ready = grouper.flushDue(Date.now());
      for (const bundle of ready) enqueueBundle(bundle);
      armTimer();
    }, Math.max(0, deadline - Date.now()));
  }

  async function undo(userId: number, chatId: number): Promise<void> {
    const hadOpen = grouper.hasOpen(userId);
    const pendingJobs = [
      ...jobs.filter((job) => job.userId === userId),
      ...(activeJob?.userId === userId ? [activeJob] : []),
    ];
    grouper.discard(userId);
    armTimer();
    if (pendingJobs.length > 0) epochs.set(userId, epochOf(userId) + 1);
    const last = recent.get(userId);
    const ids = [
      ...new Set([
        ...(last?.entryIds ?? []),
        ...pendingJobs.flatMap((job) => job.replaceEntryIds),
      ]),
    ];
    if (ids.length === 0 && !hadOpen && pendingJobs.length === 0) {
      await bot.api.sendMessage(chatId, "Нечего отменять.");
      return;
    }
    recent.delete(userId);
    const removed = await deleteEntries(ids);
    if (removed.remaining.length > 0 && last) {
      recent.set(userId, { ...last, entryIds: removed.remaining, at: Date.now() });
    }
    const lines: string[] = [];
    if (removed.deleted > 0) lines.push(`Удалил последнюю запись (${removed.deleted}).`);
    if (removed.remaining.length > 0) lines.push(`Не удалось удалить ${removed.remaining.length}.`);
    if (hadOpen || pendingJobs.length > 0) lines.push("Текущее сообщение не записываю.");
    if (lines.length === 0) lines.push("Нечего отменять.");
    await bot.api.sendMessage(chatId, lines.join(" "));
  }

  async function accept(message: InboundMealMessage): Promise<void> {
    const last = recent.get(message.userId);
    const route: IncomingRoute = routeIncoming({
      kind: message.kind,
      text: message.kind === "text" ? message.text : undefined,
      replyToMessageId: message.replyToMessageId,
      confirmationMessageId: last?.confirmationMessageId,
      recentPhotoMessageIds: last?.photos.map((photo) => photo.messageId) ?? [],
      recentPhotoAgeMs: last ? Date.now() - last.at : undefined,
      grouperOpen: grouper.hasOpen(message.userId),
    });

    switch (route) {
      case "undo":
        await undo(message.userId, message.chatId);
        return;
      case "replace-last":
      case "clarify-photo": {
        const text = message.kind === "text" ? message.text : "";
        const bundle: MealBundle = {
          userId: message.userId,
          chatId: message.chatId,
          photos: route === "clarify-photo" ? (last?.photos ?? []) : [],
          voices: message.kind === "voice" ? [{ fileId: message.fileId }] : [],
          texts: text ? [text] : [],
          messageIds: [message.messageId],
        };
        recent.delete(message.userId);
        enqueueBundle(bundle, {
          replaceEntryIds: last?.entryIds ?? [],
          previousSummary: last?.summary,
        });
        return;
      }
      case "group": {
        for (const bundle of grouper.push(message)) enqueueBundle(bundle);
        armTimer();
        return;
      }
      default: {
        const exhaustive: never = route;
        return exhaustive;
      }
    }
  }

  function base(ctx: Context): MealMessageBase | null {
    const userId = ctx.from?.id;
    const chatId = ctx.chat?.id;
    const message = ctx.message;
    if (userId == null || chatId == null || !message) return null;
    return {
      userId,
      chatId,
      messageId: message.message_id,
      at: Date.now(),
      replyToMessageId: message.reply_to_message?.message_id,
    };
  }

  bot.use(async (ctx, next) => {
    const userId = ctx.from?.id;
    if (config.telegram.allowedUserIds.length > 0 && !config.telegram.allowedUserIds.includes(userId ?? -1)) {
      await ctx.reply(`Доступ запрещён. Твой Telegram ID: ${userId}`);
      return;
    }
    await next();
  });

  bot.command("start", async (ctx) => {
    await ctx.reply(
      "Привет! Напиши, надиктуй или пришли фото того, что съел.\n" +
        "Можно вместе: фото с подписью, или фото и сразу текст или голосовое " +
        "(«200 г, половина, Простоквашино»).\n" +
        "Запишу в дневник FatSecret и пришлю калории. Если ошибся — «отмена» или ответь на моё сообщение."
    );
  });

  bot.command("id", async (ctx) => {
    await ctx.reply(`Твой Telegram ID: ${ctx.from?.id ?? "неизвестен"}`);
  });

  bot.command("undo", async (ctx) => {
    const userId = ctx.from?.id;
    const chatId = ctx.chat?.id;
    if (userId == null || chatId == null) return;
    await undo(userId, chatId);
  });

  bot.on("message:text", async (ctx) => {
    const text = ctx.message.text.trim();
    if (!text || text.startsWith("/")) return;
    const message = base(ctx);
    if (!message) return;
    await accept({ ...message, kind: "text", text });
  });

  bot.on("message:voice", async (ctx) => {
    const message = base(ctx);
    if (!message) return;
    await accept({ ...message, kind: "voice", fileId: ctx.message.voice.file_id });
  });

  async function acceptPhoto(ctx: Context, fileId: string, mimeType: string): Promise<void> {
    const message = base(ctx);
    if (!message || !ctx.message) return;
    await accept({
      ...message,
      kind: "photo",
      fileId,
      mimeType,
      caption: ctx.message.caption,
      mediaGroupId: ctx.message.media_group_id,
    });
  }

  bot.on("message:photo", async (ctx) => {
    const photos = ctx.message.photo;
    const largest = photos[photos.length - 1];
    if (!largest) return;
    await acceptPhoto(ctx, largest.file_id, "image/jpeg");
  });

  bot.on("message:document", async (ctx) => {
    const doc = ctx.message.document;
    const mimeType = doc.mime_type ?? "";
    if (!mimeType.startsWith("image/")) return;
    await acceptPhoto(ctx, doc.file_id, mimeType);
  });

  bot.catch((err) => {
    logger.error("Unhandled bot error", err);
  });

  return bot;
}
