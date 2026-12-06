export const PHOTO_WITH_CAPTION_WINDOW_MS = 1_500;
export const PHOTO_ALONE_WINDOW_MS = 8_000;
export const MEDIA_GROUP_WINDOW_MS = 1_200;
export const COMPANION_DEBOUNCE_MS = 600;

interface PhotoRef {
  messageId: number;
  fileId: string;
  mimeType: string;
}

export interface MealMessageBase {
  userId: number;
  chatId: number;
  messageId: number;
  at: number;
  replyToMessageId?: number;
}

export interface MealBundle {
  userId: number;
  chatId: number;
  photos: PhotoRef[];
  voices: { fileId: string }[];
  texts: string[];
  messageIds: number[];
}

export type InboundMealMessage = MealMessageBase & (
  | { kind: "text"; text: string }
  | { kind: "voice"; fileId: string }
  | { kind: "photo"; fileId: string; mimeType: string; caption?: string; mediaGroupId?: string }
);

interface OpenBundle {
  userId: number;
  chatId: number;
  photos: PhotoRef[];
  voices: { fileId: string }[];
  texts: string[];
  messageIds: number[];
  mediaGroupId?: string;
  companion: boolean;
  deadline: number;
}

function windowMs(bundle: OpenBundle): number {
  if (bundle.companion) return COMPANION_DEBOUNCE_MS;
  if (bundle.mediaGroupId) return MEDIA_GROUP_WINDOW_MS;
  if (bundle.texts.length > 0) return PHOTO_WITH_CAPTION_WINDOW_MS;
  return PHOTO_ALONE_WINDOW_MS;
}

function seal(bundle: OpenBundle): MealBundle {
  return {
    userId: bundle.userId,
    chatId: bundle.chatId,
    photos: bundle.photos,
    voices: bundle.voices,
    texts: bundle.texts,
    messageIds: bundle.messageIds,
  };
}

function repliesTo(bundle: OpenBundle, message: InboundMealMessage): boolean {
  return message.replyToMessageId != null && bundle.messageIds.includes(message.replyToMessageId);
}

function sameAlbum(bundle: OpenBundle, message: Extract<InboundMealMessage, { kind: "photo" }>): boolean {
  if (bundle.mediaGroupId && message.mediaGroupId) return bundle.mediaGroupId === message.mediaGroupId;
  if (bundle.mediaGroupId || message.mediaGroupId) return false;
  return true;
}

/**
 * Groups a photo with its caption, a reply to that photo, and text or voice
 * that arrives while the bundle is still open. Text or voice with no open
 * photo is returned immediately.
 */
export class MealGrouper {
  private readonly open = new Map<number, OpenBundle>();

  hasOpen(userId: number): boolean {
    return this.open.has(userId);
  }

  openPhotoMessageIds(userId: number): number[] {
    return this.open.get(userId)?.photos.map((photo) => photo.messageId) ?? [];
  }

  discard(userId: number): void {
    this.open.delete(userId);
  }

  nextDeadline(): number | null {
    let earliest: number | null = null;
    for (const bundle of this.open.values()) {
      if (earliest == null || bundle.deadline < earliest) earliest = bundle.deadline;
    }
    return earliest;
  }

  flushDue(now: number): MealBundle[] {
    const ready: MealBundle[] = [];
    for (const [userId, bundle] of this.open) {
      if (now >= bundle.deadline) {
        ready.push(seal(bundle));
        this.open.delete(userId);
      }
    }
    return ready;
  }

  push(message: InboundMealMessage): MealBundle[] {
    const ready: MealBundle[] = [];
    const current = this.open.get(message.userId);
    if (current && message.at >= current.deadline && !repliesTo(current, message)) {
      ready.push(seal(current));
      this.open.delete(message.userId);
    }

    const open = this.open.get(message.userId);
    if (message.kind === "photo") {
      if (open && sameAlbum(open, message)) {
        this.appendPhoto(open, message);
        return ready;
      }
      if (open) {
        ready.push(seal(open));
        this.open.delete(message.userId);
      }
      this.open.set(message.userId, this.startPhoto(message));
      return ready;
    }

    if (open && (message.at < open.deadline || repliesTo(open, message))) {
      this.appendCompanion(open, message);
      return ready;
    }

    ready.push(this.standalone(message));
    return ready;
  }

  private startPhoto(message: Extract<InboundMealMessage, { kind: "photo" }>): OpenBundle {
    const bundle: OpenBundle = {
      userId: message.userId,
      chatId: message.chatId,
      photos: [],
      voices: [],
      texts: [],
      messageIds: [],
      mediaGroupId: message.mediaGroupId,
      companion: false,
      deadline: message.at,
    };
    this.appendPhoto(bundle, message);
    return bundle;
  }

  private appendPhoto(bundle: OpenBundle, message: Extract<InboundMealMessage, { kind: "photo" }>): void {
    bundle.photos.push({ messageId: message.messageId, fileId: message.fileId, mimeType: message.mimeType });
    bundle.messageIds.push(message.messageId);
    const caption = message.caption?.trim();
    if (caption) bundle.texts.push(caption);
    if (message.mediaGroupId) bundle.mediaGroupId = message.mediaGroupId;
    bundle.deadline = message.at + windowMs(bundle);
  }

  private appendCompanion(
    bundle: OpenBundle,
    message: Exclude<InboundMealMessage, { kind: "photo" }>
  ): void {
    bundle.messageIds.push(message.messageId);
    bundle.companion = true;
    if (message.kind === "text") bundle.texts.push(message.text.trim());
    else bundle.voices.push({ fileId: message.fileId });
    bundle.deadline = message.at + COMPANION_DEBOUNCE_MS;
  }

  private standalone(message: Exclude<InboundMealMessage, { kind: "photo" }>): MealBundle {
    if (message.kind === "text") {
      return {
        userId: message.userId,
        chatId: message.chatId,
        photos: [],
        voices: [],
        texts: [message.text.trim()],
        messageIds: [message.messageId],
      };
    }
    return {
      userId: message.userId,
      chatId: message.chatId,
      photos: [],
      voices: [{ fileId: message.fileId }],
      texts: [],
      messageIds: [message.messageId],
    };
  }
}
