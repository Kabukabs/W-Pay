import { describe, expect, it, vi } from "vitest";
import { BadRequestException, ForbiddenException, NotFoundException } from "@nestjs/common";
import { NotificationListQuerySchema } from "@wpay/types";
import { ZodPipe, type AuthUser } from "../common";
import type { PrismaService } from "../prisma.service";
import type { SorobanService } from "../soroban.service";
import type { AuditService } from "../audit.service";
import { NotificationsController, PlatformService } from "./platform";

const USER: AuthUser = {
  id: "u_1",
  email: "owner@example.com",
  role: "MERCHANT",
  stellarAddress: null,
  scopedMerchantId: null,
  viaApiKey: false,
};

function actor(overrides: Partial<AuthUser> = {}): AuthUser {
  return { ...USER, ...overrides };
}

function notificationRow(overrides: Record<string, unknown> = {}) {
  return {
    id: "n_1",
    createdAt: new Date("2026-12-17T00:00:00.000Z"),
    userId: null,
    merchantId: "m_1",
    type: "payment.settled",
    title: "Payment settled",
    body: "Payment settled",
    readAt: null,
    entityType: "Payment",
    entityId: "p_1",
    metadata: { paymentId: "p_1" },
    ...overrides,
  };
}

function build(prisma: Record<string, unknown>) {
  const platform = new PlatformService(
    prisma as unknown as PrismaService,
    {} as SorobanService,
    {} as AuditService,
  );
  return { platform, prisma };
}

describe("PlatformService notification visibility", () => {
  it("scopes a regular user's inbox to their own and owned-merchant rows", async () => {
    const findMany = vi.fn(async () => [notificationRow()]);
    const findUnique = vi.fn(async () => ({ id: "n_1", createdAt: new Date() }));
    const { platform } = build({ notification: { findMany, findUnique } });

    const page = await platform.notifications(USER, { unreadOnly: true, limit: 5 });
    expect(page.items).toHaveLength(1);
    expect(findMany.mock.calls[0]?.[0]?.where).toEqual({
      AND: [
        { OR: [{ userId: "u_1" }, { merchant: { ownerUserId: "u_1" } }] },
        { readAt: null },
      ],
    });
    expect(findMany.mock.calls[0]?.[0]?.take).toBe(6);
  });

  it("scopes API keys to their merchant and staff to all merchants", async () => {
    const apiKeyFindMany = vi.fn(async () => []);
    const apiKey = build({ notification: { findMany: apiKeyFindMany } }).platform;
    await apiKey.notifications(
      actor({ id: "u_key", role: "USER", viaApiKey: true, scopedMerchantId: "m_scoped" }),
      {},
    );
    expect(apiKeyFindMany.mock.calls[0]?.[0]?.where).toEqual({
      AND: [{ OR: [{ userId: "u_key" }, { merchantId: "m_scoped" }] }],
    });

    const staffFindMany = vi.fn(async () => []);
    const staff = build({ notification: { findMany: staffFindMany } }).platform;
    await staff.notifications(actor({ id: "u_op", role: "OPERATOR" }), {});
    expect(staffFindMany.mock.calls[0]?.[0]?.where).toEqual({
      AND: [{ OR: [{ userId: "u_op" }, {}] }],
    });
  });

  it("validates explicit merchant filters before reading notifications", async () => {
    const findMany = vi.fn(async () => []);
    const merchantFindUnique = vi.fn(async ({ where }: { where: { id: string } }) =>
      where.id === "m_1"
        ? { id: "m_1", ownerUserId: "u_1" }
        : where.id === "m_other"
          ? { id: "m_other", ownerUserId: "someone_else" }
          : null,
    );
    const { platform } = build({
      merchant: { findUnique: merchantFindUnique },
      notification: { findMany },
    });

    await platform.notifications(USER, { merchantId: "m_1" });
    expect(findMany.mock.calls[0]?.[0]?.where).toEqual({
      AND: [{ OR: [{ userId: "u_1" }, { merchantId: "m_1" }] }],
    });
    await expect(
      platform.notifications(USER, { merchantId: "m_other" }),
    ).rejects.toBeInstanceOf(ForbiddenException);
    await expect(
      platform.notifications(USER, { merchantId: "missing" }),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(findMany).toHaveBeenCalledTimes(1);
  });

  it("allows staff to filter by any existing merchant and rejects unknown merchants", async () => {
    const findMany = vi.fn(async () => []);
    const merchantFindUnique = vi.fn(async ({ where }: { where: { id: string } }) =>
      where.id === "m_other" ? { id: "m_other", ownerUserId: "someone_else" } : null,
    );
    const { platform } = build({
      merchant: { findUnique: merchantFindUnique },
      notification: { findMany },
    });

    await platform.notifications(actor({ id: "staff", role: "ADMIN" }), {
      merchantId: "m_other",
    });
    expect(findMany.mock.calls[0]?.[0]?.where).toEqual({
      AND: [{ OR: [{ userId: "staff" }, { merchantId: "m_other" }] }],
    });
    await expect(
      platform.notifications(actor({ id: "staff", role: "ADMIN" }), { merchantId: "missing" }),
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  it("markRead enforces owner, merchant ownership and staff access", async () => {
    const update = vi.fn(async () => ({}));
    const findUnique = vi.fn(async ({ where }: { where: { id: string } }) => {
      if (where.id === "n_user") return notificationRow({ id: "n_user", userId: "u_1", merchantId: null });
      if (where.id === "n_other_user") return notificationRow({ id: "n_other_user", userId: "u_2", merchantId: null });
      if (where.id === "n_merchant") return notificationRow({ id: "n_merchant", merchantId: "m_1" });
      if (where.id === "n_orphan") return notificationRow({ id: "n_orphan", merchantId: null, userId: null });
      return null;
    });
    const merchantFindUnique = vi.fn(async ({ where }: { where: { id: string } }) =>
      where.id === "m_1" ? { id: "m_1", ownerUserId: "u_1" } : null,
    );
    const { platform } = build({
      notification: { findUnique, update },
      merchant: { findUnique: merchantFindUnique },
    });

    await platform.markRead(USER, "n_user");
    await platform.markRead(USER, "n_merchant");
    await platform.markRead(actor({ id: "staff", role: "OPERATOR" }), "n_orphan");
    await platform.markRead(actor({ id: "staff", role: "OPERATOR" }), "n_other_user");
    expect(update).toHaveBeenCalledTimes(4);
    expect(update.mock.calls[0]?.[0]).toMatchObject({
      where: { id: "n_user" },
      data: { readAt: expect.any(Date) },
    });

    await expect(platform.markRead(USER, "n_other_user")).rejects.toBeInstanceOf(NotFoundException);
    await expect(
      platform.markRead(actor({ id: "stranger", role: "MERCHANT" }), "n_merchant"),
    ).rejects.toBeInstanceOf(ForbiddenException);
    await expect(platform.markRead(USER, "missing")).rejects.toBeInstanceOf(NotFoundException);
    await expect(platform.markRead(USER, "n_orphan")).rejects.toBeInstanceOf(NotFoundException);
    expect(update).toHaveBeenCalledTimes(4);
  });
});

describe("PlatformService.markAllRead", () => {
  it("updates only unread rows visible to the caller and returns the count", async () => {
    const updateMany = vi.fn(async () => ({ count: 4 }));
    const { platform } = build({ notification: { updateMany } });

    await expect(platform.markAllRead(USER)).resolves.toEqual({ read: 4 });
    expect(updateMany).toHaveBeenCalledWith({
      where: {
        AND: [
          { OR: [{ userId: "u_1" }, { merchant: { ownerUserId: "u_1" } }] },
          { readAt: null },
        ],
      },
      data: { readAt: expect.any(Date) },
    });
  });

  it("respects merchant scope and rejects merchants the caller cannot access", async () => {
    const updateMany = vi.fn(async () => ({ count: 2 }));
    const merchantFindUnique = vi.fn(async ({ where }: { where: { id: string } }) =>
      where.id === "m_scoped" || where.id === "m_other"
        ? {
            id: where.id,
            ownerUserId: where.id === "m_scoped" ? "u_1" : "someone_else",
          }
        : null,
    );
    const { platform } = build({
      merchant: { findUnique: merchantFindUnique },
      notification: { updateMany },
    });
    const keyUser = actor({
      id: "u_key",
      role: "USER",
      viaApiKey: true,
      scopedMerchantId: "m_scoped",
    });

    await expect(platform.markAllRead(keyUser)).resolves.toEqual({ read: 2 });
    expect(updateMany.mock.calls[0]?.[0]?.where).toEqual({
      AND: [
        { OR: [{ userId: "u_key" }, { merchantId: "m_scoped" }] },
        { readAt: null },
      ],
    });

    await expect(platform.markAllRead(USER, { merchantId: "m_scoped" })).resolves.toEqual({
      read: 2,
    });
    await expect(platform.markAllRead(USER, { merchantId: "m_other" })).rejects.toBeInstanceOf(
      ForbiddenException,
    );
    await expect(platform.markAllRead(USER, { merchantId: "missing" })).rejects.toBeInstanceOf(
      NotFoundException,
    );
    expect(updateMany).toHaveBeenCalledTimes(2);
  });

  it("lets ADMIN and OPERATOR mark all visible notifications read", async () => {
    const updateMany = vi.fn(async () => ({ count: 7 }));
    const { platform } = build({ notification: { updateMany } });

    await expect(platform.markAllRead(actor({ id: "admin", role: "ADMIN" }))).resolves.toEqual({
      read: 7,
    });
    expect(updateMany.mock.calls[0]?.[0]?.where).toEqual({
      AND: [{ OR: [{ userId: "admin" }, {}] }, { readAt: null }],
    });
    await expect(platform.markAllRead(actor({ id: "op", role: "OPERATOR" }))).resolves.toEqual({
      read: 7,
    });
  });
});

describe("NotificationsController", () => {
  function controller(platform: Partial<PlatformService>) {
    return new NotificationsController(platform as PlatformService);
  }

  it("forwards list filters and normalizes unreadOnly", async () => {
    const notifications = vi.fn(async () => ({ items: [], nextCursor: null }));
    const ctrl = controller({ notifications });
    const pipe = new ZodPipe(NotificationListQuerySchema);

    await ctrl.list(USER, pipe.transform(
      { unreadOnly: "true", limit: "10", cursor: "abc", merchantId: "m_1" },
      { type: "query" },
    ) as Parameters<typeof ctrl.list>[1]);
    expect(notifications).toHaveBeenLastCalledWith(USER, {
      merchantId: "m_1",
      unreadOnly: true,
      limit: 10,
      cursor: "abc",
    });
    await ctrl.list(USER, pipe.transform({ unreadOnly: "1" }, { type: "query" }) as Parameters<typeof ctrl.list>[1]);
    expect(notifications).toHaveBeenLastCalledWith(USER, {
      merchantId: undefined,
      unreadOnly: true,
      limit: 20,
      cursor: undefined,
    });
    await ctrl.list(USER, pipe.transform({ unreadOnly: "false" }, { type: "query" }) as Parameters<typeof ctrl.list>[1]);
    expect(notifications).toHaveBeenLastCalledWith(USER, {
      merchantId: undefined,
      unreadOnly: false,
      limit: 20,
      cursor: undefined,
    });
    expect(() => pipe.transform({ unreadOnly: "sometimes" }, { type: "query" })).toThrow(
      BadRequestException,
    );
    expect(notifications).toHaveBeenCalledTimes(3);
  });

  it("exposes mark-all-read before the parameterized mark-read route", async () => {
    const markAllRead = vi.fn(async () => ({ read: 3 }));
    const markRead = vi.fn(async () => undefined);
    const ctrl = controller({ markAllRead, markRead });

    await expect(ctrl.readAll(USER, { merchantId: "m_1" })).resolves.toEqual({ read: 3 });
    expect(markAllRead).toHaveBeenCalledWith(USER, { merchantId: "m_1" });
    await expect(ctrl.read(USER, "n_1")).resolves.toEqual({ read: true });
    expect(markRead).toHaveBeenCalledWith(USER, "n_1");
  });
});
