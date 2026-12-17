import { beforeEach, describe, expect, it, vi } from "vitest";
import { encodeCursor } from "@wpay/shared";
import type { PrismaService } from "../prisma.service";
import type { SorobanService } from "../soroban.service";
import type { AuditService } from "../audit.service";
import type { AppConfig } from "../config";
import type { AuthUser } from "../common";
import { EscrowsService, SubscriptionsService } from "./operations";

const PAYER = `G${"A".repeat(55)}`;
const PAYEE = `G${"B".repeat(55)}`;
const ARBITER = `G${"C".repeat(55)}`;
const OTHER = `G${"D".repeat(55)}`;
const TOKEN = `C${"A".repeat(55)}`;

function user(overrides: Partial<AuthUser> = {}): AuthUser {
  return {
    id: "u_1",
    email: "user@example.com",
    role: "USER",
    stellarAddress: PAYER,
    scopedMerchantId: null,
    viaApiKey: false,
    ...overrides,
  };
}

const INTENTS = {
  xdr: "AAAA",
  networkPassphrase: "Test SDF Network ; September 2015",
  contractId: TOKEN,
  method: "release",
  description: "escrow",
};

function escrowRow(overrides: Record<string, unknown> = {}) {
  return {
    id: "e_1",
    merchantId: "m_1",
    payerAddress: PAYER,
    payeeAddress: PAYEE,
    arbiterAddress: ARBITER,
    token: TOKEN,
    amount: 1000n,
    releaseAt: new Date(Date.now() + 60_000),
    status: "FUNDED",
    contractEscrowId: 12n,
    createdAt: new Date(),
    merchant: { id: "m_1", ownerUserId: "owner_u" },
    ...overrides,
  };
}

function buildEscrows(row = escrowRow()) {
  const prisma = {
    escrow: {
      findUnique: vi.fn(async () => row),
      findMany: vi.fn(async () => [row]),
      create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => ({
        ...row,
        ...data,
      })),
    },
    merchant: {
      findUnique: vi.fn(async () => ({ id: "m_1", ownerUserId: "owner_u" })),
    },
  };
  const soroban = {
    escrowIntent: vi.fn(async () => INTENTS),
    releaseEscrowIntent: vi.fn(async () => INTENTS),
    refundEscrowIntent: vi.fn(async () => INTENTS),
    disputeEscrowIntent: vi.fn(async () => INTENTS),
    resolveEscrowIntent: vi.fn(async () => INTENTS),
  };
  const audit = { record: vi.fn(async () => undefined) };
  return {
    service: new EscrowsService(
      prisma as unknown as PrismaService,
      soroban as unknown as SorobanService,
      audit as unknown as AuditService,
    ),
    prisma,
    soroban,
    audit,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("EscrowsService participant access", () => {
  it("lets a payer, payee, arbiter or merchant owner read an escrow", async () => {
    const { service } = buildEscrows();
    await expect(service.get(user(), "e_1")).resolves.toMatchObject({ id: "e_1" });
    await expect(service.get(user({ stellarAddress: PAYEE }), "e_1")).resolves.toMatchObject({
      id: "e_1",
    });
    await expect(service.get(user({ stellarAddress: ARBITER }), "e_1")).resolves.toMatchObject({
      id: "e_1",
    });
    await expect(
      service.get(user({ id: "owner_u", stellarAddress: OTHER }), "e_1"),
    ).resolves.toMatchObject({ id: "e_1" });
  });

  it("hides escrows from unrelated authenticated users", async () => {
    const { service } = buildEscrows();
    await expect(service.get(user({ stellarAddress: OTHER }), "e_1")).rejects.toThrow(
      /access denied/,
    );
  });

  it("maps missing escrows to not found", async () => {
    const { service, prisma } = buildEscrows();
    prisma.escrow.findUnique.mockResolvedValueOnce(null);
    await expect(service.get(user(), "missing")).rejects.toThrow(/escrow not found/);
  });

  it("builds release only for payer/arbiter or payee after release time", async () => {
    const before = buildEscrows();
    await expect(before.service.action(user({ stellarAddress: PAYEE }), "e_1", "release")).rejects.toThrow(
      /not authorized/,
    );

    const after = buildEscrows(escrowRow({ releaseAt: new Date(Date.now() - 1000) }));
    await expect(after.service.action(user({ stellarAddress: PAYEE }), "e_1", "release")).resolves.toEqual(
      INTENTS,
    );
    expect(after.soroban.releaseEscrowIntent).toHaveBeenCalledWith(PAYEE, 12n);
  });

  it("restricts refund before release and lets the arbiter refund anytime", async () => {
    const fixture = buildEscrows();
    await expect(fixture.service.action(user({ stellarAddress: ARBITER }), "e_1", "refund")).resolves.toEqual(
      INTENTS,
    );
    expect(fixture.soroban.refundEscrowIntent).toHaveBeenCalledWith(ARBITER, 12n);
    await expect(fixture.service.action(user({ stellarAddress: PAYEE }), "e_1", "refund")).rejects.toThrow(
      /not authorized/,
    );
  });

  it("allows dispute from payer or payee and requires DISPUTED for resolve", async () => {
    const fixture = buildEscrows();
    await expect(fixture.service.action(user({ stellarAddress: PAYEE }), "e_1", "dispute")).resolves.toEqual(
      INTENTS,
    );
    await expect(
      fixture.service.action(user({ role: "OPERATOR", stellarAddress: OTHER }), "e_1", "resolve"),
    ).rejects.toThrow(/not disputed/);

    const disputed = buildEscrows(escrowRow({ status: "DISPUTED" }));
    await expect(
      disputed.service.action(
        user({ role: "OPERATOR", stellarAddress: OTHER }),
        "e_1",
        "resolve",
        false,
      ),
    ).resolves.toEqual(INTENTS);
    expect(disputed.soroban.resolveEscrowIntent).toHaveBeenCalledWith(ARBITER, 12n, false);
  });

  it("rejects actions without a contract escrow id and non-FUNDED transitions", async () => {
    const missingId = buildEscrows(escrowRow({ contractEscrowId: null }));
    await expect(missingId.service.action(user(), "e_1", "release")).rejects.toThrow(
      /no on-chain id/,
    );

    const released = buildEscrows(escrowRow({ status: "RELEASED" }));
    await expect(released.service.action(user(), "e_1", "release")).rejects.toThrow(
      /not funded/,
    );
  });
});

function publicPlanRow(overrides: Record<string, unknown> = {}) {
  return {
    id: "plan_1",
    merchantId: "m_1",
    token: TOKEN,
    amount: 5000n,
    intervalSecs: 2_592_000,
    active: true,
    planIdOnChain: 4n,
    createdAt: new Date(),
    merchant: {
      id: "m_1",
      name: "Acme",
      website: "https://acme.test",
      description: "Acme subscriptions",
      status: "ACTIVE",
    },
    ...overrides,
  };
}

function buildSubscriptions(plan = publicPlanRow()) {
  const prisma = {
    subscriptionPlan: {
      findUnique: vi.fn(async () => plan),
    },
    subscription: {
      findUnique: vi.fn(async () => ({
        id: "sub_1",
        planId: "plan_1",
        subscriber: PAYEE,
        prepaid: 5000n,
        cyclesCharged: 0,
        nextDueAt: new Date(),
        status: "ACTIVE",
        createdAt: new Date(),
        contractSubId: 9n,
        plan: { id: "plan_1", merchantId: "m_1" },
      })),
      create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => ({
        id: "sub_1",
        subscriber: PAYEE,
        prepaid: 5000n,
        cyclesCharged: 0,
        nextDueAt: new Date(),
        status: "ACTIVE",
        createdAt: new Date(),
        ...data,
      })),
      findMany: vi.fn(async () => []),
    },
  };
  const soroban = {
    subscribeIntent: vi.fn(async () => INTENTS),
    cancelSubscriptionIntent: vi.fn(async () => INTENTS),
  };
  const audit = { record: vi.fn(async () => undefined) };
  const config = { network: { name: "testnet" } } as unknown as AppConfig;
  return {
    service: new SubscriptionsService(
      prisma as unknown as PrismaService,
      soroban as unknown as SorobanService,
      audit as unknown as AuditService,
      config,
    ),
    prisma,
    soroban,
  };
}

describe("SubscriptionsService public checkout and self-service", () => {
  it("exposes plan terms, merchant branding and asset identity publicly", async () => {
    const { service } = buildSubscriptions();
    const plan = await service.publicPlan("plan_1");
    expect(plan).toMatchObject({
      id: "plan_1",
      merchantName: "Acme",
      merchantWebsite: "https://acme.test",
      merchantDescription: "Acme subscriptions",
      redeemable: true,
      amount: "5000",
      intervalSecs: 2_592_000,
    });
    expect(plan.asset.token).toBe(TOKEN);
    expect(plan.asset.verified).toBe(false);
  });

  it("marks inactive plans and suspended merchants as not redeemable", async () => {
    const inactive = buildSubscriptions(publicPlanRow({ active: false }));
    expect((await inactive.service.publicPlan("plan_1")).redeemable).toBe(false);

    const suspended = buildSubscriptions(
      publicPlanRow({
        merchant: {
          id: "m_1",
          name: "Acme",
          website: null,
          description: null,
          status: "SUSPENDED",
        },
      }),
    );
    expect((await suspended.service.publicPlan("plan_1")).redeemable).toBe(false);
  });

  it("rejects missing, inactive and suspended-plan subscriptions before creating rows", async () => {
    const missing = buildSubscriptions();
    missing.prisma.subscriptionPlan.findUnique.mockResolvedValueOnce(null);
    await expect(
      missing.service.subscribe(user({ stellarAddress: PAYEE }), {
        planId: "missing",
        subscriber: PAYEE,
        cycles: 1,
      }),
    ).rejects.toThrow(/plan not found/);

    const inactive = buildSubscriptions(publicPlanRow({ active: false }));
    await expect(
      inactive.service.subscribe(user({ stellarAddress: PAYEE }), {
        planId: "plan_1",
        subscriber: PAYEE,
        cycles: 1,
      }),
    ).rejects.toThrow(/plan is not active/);
    expect(inactive.prisma.subscription.create).not.toHaveBeenCalled();
  });

  it("requires the authenticated wallet to match the subscriber address", async () => {
    const { service, prisma } = buildSubscriptions();
    await expect(
      service.subscribe(user({ stellarAddress: OTHER }), {
        planId: "plan_1",
        subscriber: PAYEE,
        cycles: 1,
      }),
    ).rejects.toThrow(/authenticated wallet/);
    expect(prisma.subscription.create).not.toHaveBeenCalled();
  });

  it("prepays the selected cycles and returns the wallet signing intent", async () => {
    const { service, prisma, soroban } = buildSubscriptions();
    const result = await service.subscribe(user({ stellarAddress: PAYEE }), {
      planId: "plan_1",
      subscriber: PAYEE,
      cycles: 3,
    });
    expect(prisma.subscription.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        planId: "plan_1",
        subscriber: PAYEE,
        prepaid: 15_000n,
        cyclesCharged: 0,
        status: "ACTIVE",
      }),
    });
    expect(result.transaction).toEqual(INTENTS);
    expect(soroban.subscribeIntent).toHaveBeenCalledWith({
      subscriber: PAYEE,
      planId: 4n,
      cycles: 3,
    });
  });

  it("maps duplicate subscriptions to a conflict", async () => {
    const { service, prisma } = buildSubscriptions();
    prisma.subscription.create.mockRejectedValueOnce({ code: "P2002" });
    await expect(
      service.subscribe(user({ stellarAddress: PAYEE }), {
        planId: "plan_1",
        subscriber: PAYEE,
        cycles: 1,
      }),
    ).rejects.toThrow(/already subscribed/);
  });

  it("only lets the subscriber cancel and requires an on-chain subscription id", async () => {
    const { service, prisma, soroban } = buildSubscriptions();
    await expect(
      service.cancelIntent(user({ stellarAddress: OTHER }), "sub_1"),
    ).rejects.toThrow(/only the subscriber/);
    expect(soroban.cancelSubscriptionIntent).not.toHaveBeenCalled();

    const noChain = buildSubscriptions();
    noChain.prisma.subscription.findUnique.mockResolvedValueOnce({
      id: "sub_1",
      subscriber: PAYEE,
      contractSubId: null,
      plan: { id: "plan_1", merchantId: "m_1" },
    });
    await expect(noChain.service.cancelIntent(user({ stellarAddress: PAYEE }), "sub_1")).rejects.toThrow(
      /no on-chain id/,
    );

    const allowed = await service.cancelIntent(user({ stellarAddress: PAYEE }), "sub_1");
    expect(allowed).toEqual(INTENTS);
    expect(soroban.cancelSubscriptionIntent).toHaveBeenCalledWith(PAYEE, 9n);
    expect(prisma.subscription.findUnique).toHaveBeenCalled();
  });

  it("emits nextCursor only when the subscription list has another row", async () => {
    const { service, prisma } = buildSubscriptions();
    prisma.subscription.findMany.mockResolvedValueOnce([
      {
        id: "sub_2",
        planId: "plan_1",
        subscriber: PAYEE,
        prepaid: 100n,
        cyclesCharged: 0,
        nextDueAt: new Date(),
        status: "ACTIVE",
        createdAt: new Date(),
      },
      {
        id: "sub_1",
        planId: "plan_1",
        subscriber: PAYEE,
        prepaid: 100n,
        cyclesCharged: 0,
        nextDueAt: new Date(),
        status: "ACTIVE",
        createdAt: new Date(),
      },
    ]);
    const page = await service.list(user({ stellarAddress: PAYEE }), { limit: 1 });
    expect(page.items.map((row) => row.id)).toEqual(["sub_2"]);
    expect(page.nextCursor).toBe(encodeCursor("sub_2"));
  });
});
