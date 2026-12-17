import { Injectable, Logger } from "@nestjs/common";
import { PrismaService } from "./prisma.service";
import { clampPageSize } from "@wpay/config";
import { nextPageCursor, resolvePageCursor, withCursor, type AuthUser } from "./common";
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
    const baseWhere = {
      ...(query.action ? { action: query.action } : {}),
      ...(query.entity ? { entity: query.entity } : {}),
    };
    const anchor = await resolvePageCursor(query.cursor, (id) =>
      this.prisma.auditLog.findUnique({ where: { id }, select: { id: true, createdAt: true } }),
    );
    const rows = await this.prisma.auditLog.findMany({
      where: withCursor(baseWhere, anchor),
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      take: limit + 1,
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
    return { items, nextCursor: nextPageCursor(rows, limit) };
  }
}
