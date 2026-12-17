import { Injectable, Logger } from "@nestjs/common";
import { PrismaService } from "./prisma.service";
import { clampPageSize } from "@wpay/config";
import { encodeCursor } from "@wpay/shared";
import { pageCursor, type AuthUser } from "./common";
import { requestContext } from "./request-context";

/** Append-only audit trail. Failures must never break the request itself. */
@Injectable()
export class AuditService {
  private readonly logger = new Logger("audit");

  constructor(private readonly prisma: PrismaService) {}

  async record(
    actor: Pick<AuthUser, "id" | "stellarAddress"> | null,
    action: string,
    entity: string,
    entityId: string | null,
    metadata?: unknown,
    ip?: string,
  ): Promise<void> {
    // Inside a request the row carries the client IP and request ID; system
    // entries have neither, which is how they are told apart.
    const context = requestContext.getStore();
    const details = context
      ? { ...(metadata as object | undefined), requestId: context.requestId }
      : (metadata as object | undefined);
    try {
      await this.prisma.auditLog.create({
        data: {
          actorId: actor?.id ?? null,
          actorAddress: actor?.stellarAddress ?? null,
          action,
          entity,
          entityId,
          metadata: details,
          ip: ip ?? context?.ip ?? null,
        },
      });
    } catch (error) {
      this.logger.warn(`failed to write audit log for ${action}: ${String(error)}`);
    }
  }

  async list(query: { limit?: number; action?: string; entity?: string; cursor?: string }) {
    const limit = clampPageSize(query.limit);
    const rows = await this.prisma.auditLog.findMany({
      where: {
        ...(query.action ? { action: query.action } : {}),
        ...(query.entity ? { entity: query.entity } : {}),
      },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      take: limit + 1,
      ...pageCursor(query.cursor),
    });
    const items = rows.slice(0, limit).map((row) => ({
      id: row.id,
      actorId: row.actorId,
      actorAddress: row.actorAddress,
      action: row.action,
      entity: row.entity,
      entityId: row.entityId,
      metadata: row.metadata,
      ip: row.ip,
      createdAt: row.createdAt.toISOString(),
    }));
    return {
      items,
      nextCursor: rows.length > limit ? encodeCursor(items[items.length - 1]!.id) : null,
    };
  }
}
