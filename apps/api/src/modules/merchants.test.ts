import { beforeEach, describe, expect, it, vi } from "vitest";
import type { PrismaService } from "../prisma.service";
import type { SorobanService } from "../soroban.service";
import type { AuditService } from "../audit.service";
import type { AuthUser } from "../common";
import { MerchantsService } from "./merchants";

const OWNER = `G${"A".repeat(55)}`;
const NEW_ADDRESS = `G${"B".repeat(55)}`;

const USER: AuthUser = {
  id: "u_1",
  email: "owner@example.com",
  role: "MERCHANT",
  stellarAddress: OWNER,
  scopedMerchantId: null,
  viaApiKey: false,
};

const INTENT = {
  xdr: "AAAA",
  networkPassphrase: "Test SDF Network ; September 2015",
  contractId: `C${"A".repeat(55)}`,
  method: "update_settlement",
  description: "update settlement",
};

function row(overrides: Record<string, unknown> = {}) {
  return {
    id: "m_1",
    registryId: 7n,
    name: "Acme",
    ownerAddress: OWNER,
    settlementAddress: OWNER,
    feeBps: 250,
    status: "ACTIVE",
    website: "https://acme.test",
    description: "Store",
    createdAt: new Date(),
    ownerUserId: "u_1",
    ...overrides,
  };
}

function build(merchantRow = row()) {
  const prisma = {
    merchant: {
      findUnique: vi.fn(async () => merchantRow),
      update: vi.fn(async ({ data }: { data: Record<string, unknown> }) => ({
        ...merchantRow,
        ...data,
      })),
    },
  };
  const soroban = {
    updateMerchantSettlementIntent: vi.fn(async () => INTENT),
  };
  const audit = { record: vi.fn(async () => undefined) };
  const service = new MerchantsService(
    prisma as unknown as PrismaService,
    soroban as unknown as SorobanService,
    audit as unknown as AuditService,
  );
  return { service, prisma, soroban, audit };
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("MerchantsService settings", () => {
  it("updates profile fields for the authorized owner and records an audit entry", async () => {
    const { service, prisma, audit } = build();
    const updated = await service.update(USER, "m_1", {
      name: "New name",
      website: "https://new.example",
      description: null,
    });
    expect(updated).toMatchObject({
      name: "New name",
      website: "https://new.example",
      description: null,
    });
    expect(prisma.merchant.update).toHaveBeenCalledWith({
      where: { id: "m_1" },
      data: {
        name: "New name",
        website: "https://new.example",
        description: null,
      },
    });
    expect(audit.record).toHaveBeenCalledWith(USER, "merchant.updated", "Merchant", "m_1", {
      name: "New name",
      website: "https://new.example",
      description: null,
    });
  });

  it("rejects settings edits from unauthorized users", async () => {
    const { service, prisma } = build();
    await expect(
      service.update({ ...USER, id: "someone-else", stellarAddress: NEW_ADDRESS }, "m_1", {
        name: "Hijack",
      }),
    ).rejects.toThrow(/access denied/);
    expect(prisma.merchant.update).not.toHaveBeenCalled();
  });

  it("rejects direct settlement PATCH for a registered merchant and directs to the intent route", async () => {
    const { service, prisma, soroban } = build();
    await expect(
      service.update(USER, "m_1", { settlementAddress: NEW_ADDRESS }),
    ).rejects.toThrow(/controlled on chain; use the settlement intent route/);
    expect(prisma.merchant.update).not.toHaveBeenCalled();
    expect(soroban.updateMerchantSettlementIntent).not.toHaveBeenCalled();
  });

  it("allows an unregistered merchant to update its off-chain settlement address", async () => {
    const { service, prisma } = build(row({ registryId: null }));
    const updated = await service.update(USER, "m_1", { settlementAddress: NEW_ADDRESS });
    expect(updated.settlementAddress).toBe(NEW_ADDRESS);
    expect(prisma.merchant.update).toHaveBeenCalledWith({
      where: { id: "m_1" },
      data: { settlementAddress: NEW_ADDRESS },
    });
  });

  it("builds an owner settlement rotation intent without touching the database", async () => {
    const { service, prisma, soroban } = build();
    await expect(service.settlementIntent(USER, "m_1", { settlementAddress: NEW_ADDRESS })).resolves.toEqual(
      INTENT,
    );
    expect(soroban.updateMerchantSettlementIntent).toHaveBeenCalledWith(OWNER, 7n, NEW_ADDRESS);
    expect(prisma.merchant.update).not.toHaveBeenCalled();
  });

  it("rejects settlement intent for unregistered merchants and non-owners", async () => {
    const unregistered = build(row({ registryId: null }));
    await expect(
      unregistered.service.settlementIntent(USER, "m_1", { settlementAddress: NEW_ADDRESS }),
    ).rejects.toThrow(/not registered on chain/);

    const owned = build();
    await expect(
      owned.service.settlementIntent(
        { ...USER, id: "other", stellarAddress: NEW_ADDRESS },
        "m_1",
        { settlementAddress: NEW_ADDRESS },
      ),
    ).rejects.toThrow(/access denied/);
    expect(owned.soroban.updateMerchantSettlementIntent).not.toHaveBeenCalled();
  });
});
