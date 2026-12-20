import { describe, expect, it, vi } from "vitest";
import { AuditService } from "./audit.service";
import { requestContext } from "./request-context";
import type { PrismaService } from "./prisma.service";

describe("AuditService", () => {
  it("records system entries without request context and filters listing by entity", async () => {
    const create = vi.fn(async () => ({}));
    const findMany = vi.fn(async () => [
      {
        id: "audit_1",
        actorId: null,
        actorAddress: null,
        action: "system.test",
        entity: "Merchant",
        entityId: "m_1",
        metadata: null,
        ip: null,
        createdAt: new Date("2026-12-18T00:00:00.000Z"),
      },
      {
        id: "audit_2",
        actorId: null,
        actorAddress: null,
        action: "system.test",
        entity: "Merchant",
        entityId: "m_2",
        metadata: null,
        ip: null,
        createdAt: new Date("2026-12-17T00:00:00.000Z"),
      },
    ]);
    const service = new AuditService({
      auditLog: { create, findMany },
    } as unknown as PrismaService);

    await service.record(null, "system.test", "Merchant", "m_1", { ok: true });
    expect(create.mock.calls[0]?.[0]).toMatchObject({
      data: { actorId: null, actorAddress: null, metadata: { ok: true }, ip: null },
    });

    await requestContext.run({ requestId: "req_1", ip: "203.0.113.9" }, async () => {
      await service.record({ id: "u_1", stellarAddress: null }, "request.test", "User", "u_1");
      await service.record(null, "request.test", "User", null, undefined, "198.51.100.4");
    });
    expect(create.mock.calls[1]?.[0]?.data).toMatchObject({
      actorId: "u_1",
      metadata: { requestId: "req_1" },
      ip: "203.0.113.9",
    });
    expect(create.mock.calls[2]?.[0]?.data).toMatchObject({ ip: "198.51.100.4" });

    const page = await service.list({ limit: 1, action: "system.test", entity: "Merchant" });
    expect(findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { action: "system.test", entity: "Merchant" },
        take: 2,
      }),
    );
    expect(page.items).toHaveLength(1);
    expect(page.nextCursor).toBeTruthy();
  });

  it("swallows audit write failures", async () => {
    const service = new AuditService({
      auditLog: { create: vi.fn(async () => { throw new Error("db down"); }) },
    } as unknown as PrismaService);
    await expect(service.record(null, "x", "Y", null)).resolves.toBeUndefined();
  });
});
