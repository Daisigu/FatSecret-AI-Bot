export const PHOTO_REPLY_MEMORY_MS = 15 * 60 * 1000;

const UNDO_PHRASES = new Set([
  "отмена",
  "удали",
  "удали последнюю",
  "удали последнюю запись",
  "не то",
]);

export function isUndoCommand(text: string): boolean {
  const normalized = text
    .trim()
    .toLowerCase()
    .replace(/ё/g, "е")
    .replace(/[!?.]+$/g, "")
    .replace(/^\/undo(?:@\w+)?$/, "/undo");
  return normalized === "/undo" || UNDO_PHRASES.has(normalized);
}

export type IncomingRoute = "undo" | "replace-last" | "clarify-photo" | "group";

export function routeIncoming(args: {
  kind: "text" | "voice" | "photo";
  text?: string;
  replyToMessageId?: number;
  confirmationMessageId?: number;
  recentPhotoMessageIds: number[];
  recentPhotoAgeMs?: number;
  photoReplyMemoryMs?: number;
  grouperOpen: boolean;
}): IncomingRoute {
  if (args.kind === "text" && args.text && isUndoCommand(args.text)) return "undo";
  const reply = args.replyToMessageId;
  if (
    reply != null &&
    args.confirmationMessageId != null &&
    reply === args.confirmationMessageId &&
    (args.kind === "text" || args.kind === "voice")
  ) {
    return "replace-last";
  }
  const memory = args.photoReplyMemoryMs ?? PHOTO_REPLY_MEMORY_MS;
  const fresh = args.recentPhotoAgeMs != null && args.recentPhotoAgeMs <= memory;
  if (
    !args.grouperOpen &&
    fresh &&
    reply != null &&
    args.recentPhotoMessageIds.includes(reply) &&
    (args.kind === "text" || args.kind === "voice")
  ) {
    return "clarify-photo";
  }
  return "group";
}

export function correctionText(previous: string | undefined, update: string): string {
  const next = update.trim();
  const prior = previous?.trim();
  if (!prior) return next;
  return `Уже разобранная запись (замени её с учётом уточнения, верни полный список продуктов):\n${prior}\n\nУточнение:\n${next}`;
}
