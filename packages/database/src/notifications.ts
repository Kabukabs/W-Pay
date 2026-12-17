import { Prisma } from "@prisma/client";

export interface NotificationInput {
  type: string;
  title: string;
  body: string;
  userId?: string | null;
  merchantId?: string | null;
  entityType?: string | null;
  entityId?: string | null;
  metadata?: Record<string, unknown> | null;
  dedupeKey?: string | null;
  channel?: string;
}

export interface NotificationCreateResult {
  created: boolean;
  deduped?: boolean;
  skipped?: boolean;
  id?: string;
}

type NotificationWriter = {
  notification?: {
    create?: (args: { data: Record<string, unknown> }) => Promise<{ id: string }>;
  } | null;
};

function isUniqueConflict(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const code = (error as { code?: unknown }).code;
  if (code === "P2002") return true;
  return error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002";
}

/**
 * Best-effort in-app notification writer shared by API services and the
 * indexer. Duplicate dedupe keys are treated as an idempotent success and any
 * other failure is swallowed (and logged) so notification storage can never
 * fail a money movement, refund decision or indexer checkpoint.
 */
export async function createNotification(
  db: unknown,
  input: NotificationInput,
  options: { logger?: (message: string) => void } = {},
): Promise<NotificationCreateResult> {
  const store = db as NotificationWriter | null | undefined;
  const notification = store?.notification;
  const create = notification?.create;
  if (typeof create !== "function") return { created: false, skipped: true };

  const data: Record<string, unknown> = {
    type: input.type,
    title: input.title,
    body: input.body,
    channel: input.channel ?? "in_app",
  };
  if (input.userId) data.userId = input.userId;
  if (input.merchantId) data.merchantId = input.merchantId;
  if (input.entityType) data.entityType = input.entityType;
  if (input.entityId) data.entityId = input.entityId;
  if (input.metadata) data.metadata = input.metadata as Prisma.InputJsonValue;
  if (input.dedupeKey) data.dedupeKey = input.dedupeKey;

  try {
    const row = await create.call(notification, { data });
    return { created: true, id: row.id };
  } catch (error) {
    if (isUniqueConflict(error)) return { created: false, deduped: true };
    const message = error instanceof Error ? error.message : String(error);
    options.logger?.(`notification ${input.type} was not recorded: ${message}`);
    return { created: false, skipped: true };
  }
}
