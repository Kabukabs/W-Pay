import { describe, expect, it, vi } from "vitest";
import { ForbiddenException, NotFoundException } from "@nestjs/common";
import type { AuthUser } from "../common";
import { RefundsService, canAccessRefund, refundListScope } from "./operations";

const PAYER = "GPAYERAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";
const OTHER_PAYER = "GOTHERAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";
const MERCHANT_ID = "m_1";

function user(overrides: Partial<AuthUser> = {}): AuthUser {
  return {
    id: "u_1",
    email: "user@example.com",
    role: "USER",
    stellarAddress: null,
    scopedMerchantId: null,
    viaApiKey: false,
    ...overrides,
  };
}

const row = {
  id: "ref_1",
  paymentId: "pay_1",
  merchantId: MERCHANT_ID,
  payerAddress: PAYER,
  amount: 500n,
  reason: "damaged",
  status: "PENDING",
  contractRefundId: null,
  txHash: null,
  createdAt: new Date("2026-01-01T00:00:00Z"),
  decidedAt: null,
};

function makeService(overrides: { findMany?: ReturnType<typeof vi.fn>; findUnique?: ReturnType<typeof vi.fn> }) {
  const refund = {
    findMany: overrides.findMany ?? vi.fn(async () => []),
    findUnique: overrides.findUnique ?? vi.fn(async () => null),
  };
  const service = new RefundsService(
    { refund } as never,
    {} as never,
    {} as never,
    {} as never,
  );
  return { service, refund };
}

describe("refund list scope", () => {
  it("includes both merchant-owned and payer-owned refunds for a linked wallet", () => {
    expect(refundListScope(user({ id: "u_2", stellarAddress: PAYER }))).toEqual({
      OR: [{ merchant: { ownerUserId: "u_2" } }, { payerAddress: PAYER }],
    });
  });

  it("limits a wallet without a merchant to its payer refunds", () => {
    expect(refundListScope(user({ stellarAddress: PAYER }))).toEqual({
      OR: [{ merchant: { ownerUserId: "u_1" } }, { payerAddress: PAYER }],
    });
  });

  it("limits a user with no wallet to owned merchants", () => {
    expect(refundListScope(user())).toEqual({
      OR: [{ merchant: { ownerUserId: "u_1" } }],
    });
  });

  it("keeps API keys inside their merchant scope, even when their user is a payer", () => {
    expect(
      refundListScope(
        user({ role: "MERCHANT", viaApiKey: true, scopedMerchantId: MERCHANT_ID, stellarAddress: PAYER }),
      ),
    ).toEqual({ merchantId: MERCHANT_ID });
    expect(
      refundListScope(user({ role: "MERCHANT", viaApiKey: true, scopedMerchantId: null, stellarAddress: PAYER })),
    ).toEqual({ merchant: { ownerUserId: "u_1" } });
  });

  it("lets staff see every refund", () => {
    expect(refundListScope(user({ role: "ADMIN" }))).toEqual({});
    expect(refundListScope(user({ role: "OPERATOR" }))).toEqual({});
  });
});

describe("RefundsService visibility", () => {
  const merchant = { id: MERCHANT_ID, ownerUserId: "owner_1" };

  it("combines query filters with the visibility scope using AND", async () => {
    const findMany = vi.fn(async () => []);
    const { service } = makeService({ findMany });
    await service.list(user({ stellarAddress: PAYER }), {
      merchantId: MERCHANT_ID,
      status: "PENDING",
    });
    const where = findMany.mock.calls[0]![0].where;
    expect(where.AND).toEqual([
      { merchantId: MERCHANT_ID },
      { status: "PENDING" },
      { OR: [{ merchant: { ownerUserId: "u_1" } }, { payerAddress: PAYER }] },
    ]);
  });

  it("returns a refund to its payer, merchant owner, staff and scoped API key", async () => {
    const findUnique = vi.fn(async () => ({
      ...row,
      merchant,
      payment: { token: "TOKEN" },
    }));
    const { service } = makeService({ findUnique });

    await expect(service.get(user({ stellarAddress: PAYER }), "ref_1")).resolves.toMatchObject({
      id: "ref_1",
      payerAddress: PAYER,
    });
    await expect(
      service.get(user({ id: "owner_1", role: "MERCHANT" }), "ref_1"),
    ).resolves.toMatchObject({ id: "ref_1" });
    await expect(service.get(user({ id: "staff", role: "ADMIN" }), "ref_1")).resolves.toMatchObject({
      id: "ref_1",
    });
    await expect(
      service.get(
        user({ id: "key", role: "USER", viaApiKey: true, scopedMerchantId: MERCHANT_ID }),
        "ref_1",
      ),
    ).resolves.toMatchObject({ id: "ref_1" });
  });

  it("denies another payer and a different merchant API key", async () => {
    const findUnique = vi.fn(async () => ({
      ...row,
      merchant,
      payment: { token: "TOKEN" },
    }));
    const { service } = makeService({ findUnique });

    await expect(service.get(user({ stellarAddress: OTHER_PAYER }), "ref_1")).rejects.toBeInstanceOf(
      ForbiddenException,
    );
    await expect(
      service.get(
        user({ role: "USER", viaApiKey: true, scopedMerchantId: "m_other" }),
        "ref_1",
      ),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it("does not give API keys payer visibility outside their merchant scope", () => {
    const caller = user({
      id: "key",
      role: "USER",
      viaApiKey: true,
      scopedMerchantId: "m_other",
      stellarAddress: PAYER,
    });
    expect(canAccessRefund(caller, row, merchant)).toBe(false);
    expect(canAccessRefund({ ...caller, scopedMerchantId: MERCHANT_ID }, row, merchant)).toBe(true);
  });

  it("returns 404 for an unknown refund id", async () => {
    const { service } = makeService({ findUnique: vi.fn(async () => null) });
    await expect(service.get(user({ stellarAddress: PAYER }), "missing")).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });
});

