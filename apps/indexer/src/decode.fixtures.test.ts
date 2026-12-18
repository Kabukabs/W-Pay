import { describe, expect, it } from "vitest";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { nativeToScVal, xdr } from "@stellar/stellar-sdk";
import type { ContractName } from "@wpay/config";
import { decodeEvent, eventPayload, jsonSafe, planEvent } from "./decode";

interface FixtureEvent {
  id: string;
  contract: string;
  kind: string;
  shape: string;
  topics: string[];
  value: string;
}

interface FixtureFile {
  schema_version: number;
  generated_by: string;
  events: FixtureEvent[];
}

const fixturePath = [
  resolve(process.cwd(), "fixtures/contract-events.json"),
  resolve(process.cwd(), "apps/indexer/fixtures/contract-events.json"),
].find((candidate) => existsSync(candidate));

if (!fixturePath) {
  throw new Error(
    "contract-events.json not found; generate it with `pnpm contracts:fixtures` from the repository root",
  );
}

const fixtures = JSON.parse(readFileSync(fixturePath, "utf8")) as FixtureFile;
const CONTRACTS: ContractName[] = [
  "paymentRouter",
  "refundManager",
  "escrowManager",
  "invoiceManager",
  "subscriptionManager",
  "settlementManager",
  "merchantRegistry",
];
const PAYER = "CBHW4CWGGBL3I4J6M2XAQCJEH4UO5PBFC3CE53VKCPD7HZQIFEUPZPL3";
const PAYEE = "CCRRMK7K5SRYXDFNMN44NCTZ4N6VM35G455UTTYR7JTVM3UKM46OW2UG";
const OWNER = "CAO2LBV4PQXE5WQDTDW4NCCAA3VWKNWKHZCG4EU6PZDYZX4YJHQ5CN5Q";
const SETTLEMENT = "CCWXSUCAWJYHZ2KYHU2QA5XH3RH6S2D3NCUUQ5NO46YGTI2SPLYFE3WX";
const ROTATED_SETTLEMENT = "CCTPDMEC2SZBKRIUYSNNWX5LNWK2Y7AN5CKMCVU2DOHTXNDN4QU7TCTW";
const ADMIN = "CCGYOKUS3JLE6FXCFB6IHE4EUNJD4VBHDNB4QKTIQQ6O4ADC7NI7IWE2";
const SUBSCRIBER = "CDLF47XORGRPRBIQOQMZSR5AXUDOW6KQ3TXSW66FQEMTA7GFH64VZJWO";
const FIXTURE_TOKEN = "CBEPDNVYXQGWB5YUBXKJWYJA7OXTZW5LFLNO5JRRGE6Z6C5OSUZPCCEL";
const PAYMENT_FIXTURE_TOKEN = "CCABDO7UZXYE4W6GVSEGSNNZTKSLFQGKXXQTH6OX7M7GKZ4Z6CUJNGZN";

function byId(id: string): FixtureEvent {
  const event = fixtures.events.find((candidate) => candidate.id === id);
  if (!event) throw new Error(`missing fixture ${id}`);
  return event;
}

function rawFromFixture(event: FixtureEvent) {
  return {
    contractId: "CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAABSC4",
    ledger: 100,
    txHash: "f".repeat(64),
    topics: event.topics.map((topic) => xdr.ScVal.fromXDR(topic, "base64")),
    value: xdr.ScVal.fromXDR(event.value, "base64"),
  };
}

function decodeFixture(event: FixtureEvent) {
  return decodeEvent(rawFromFixture(event));
}

describe("contract-generated event fixtures", () => {
  it("is generated from the expected contract set and records stable shapes", () => {
    expect(fixtures.schema_version).toBe(1);
    expect(fixtures.generated_by).toBe("wpay-event-fixtures");
    expect(fixtures.events.length).toBe(42);

    const contractEvents = fixtures.events.filter((event) => event.contract !== "shape");
    expect(contractEvents.length).toBe(34);
    expect(new Set(contractEvents.map((event) => event.contract))).toEqual(new Set(CONTRACTS));

    // Every documented event payload shape has at least one generated fixture.
    expect(new Set(fixtures.events.map((event) => event.shape))).toEqual(
      new Set(["address", "bytes", "i128", "map", "symbol", "u64", "vec", "void"]),
    );
    expect(byId("refundManager.reject").shape).toBe("address");
    expect(byId("merchantRegistry.settle").shape).toBe("address");
    expect(byId("paymentRouter.payment").shape).toBe("vec");
  });

  it("decodes every fixture without throwing and produces JSON-safe payloads", () => {
    for (const fixture of fixtures.events) {
      const decoded = decodeFixture(fixture);
      expect(decoded.kind).toBe(fixture.kind);
      expect(decoded.data).not.toBeUndefined();
      const payload = eventPayload(decoded);
      expect(() => JSON.stringify(payload)).not.toThrow();
      expect(payload.kind).toBe(fixture.kind);
    }
  });

  it("covers every documented contract event with an explicit projection", () => {
    const expected: Record<string, Record<string, unknown> | null> = {
      "paymentRouter.payment": {
        type: "payment.settled",
        contractPaymentId: "1",
        contractMerchantId: "1",
        payer: PAYER,
        token: PAYMENT_FIXTURE_TOKEN,
        amount: "10000",
        fee: "250",
      },
      "paymentRouter.refund": {
        type: "payment.refunded",
        contractPaymentId: "1",
        refunded: "2000",
      },
      "refundManager.request": {
        type: "refund.requested",
        contractRefundId: "1",
        contractPaymentId: "1",
        amount: "500",
      },
      "refundManager.reject": {
        type: "refund.rejected",
        contractRefundId: "1",
        settlement: SETTLEMENT,
      },
      "refundManager.approve": {
        type: "refund.approved",
        contractRefundId: "2",
        settlement: SETTLEMENT,
        amount: "750",
      },
      "escrowManager.escrow": {
        type: "escrow.created",
        contractEscrowId: "1",
        payer: PAYER,
        payee: PAYEE,
        amount: "1000",
        releaseAt: 5000,
      },
      "escrowManager.release": {
        type: "escrow.status",
        contractEscrowId: "1",
        status: "RELEASED",
      },
      "escrowManager.refund": {
        type: "escrow.status",
        contractEscrowId: "2",
        status: "REFUNDED",
      },
      "escrowManager.dispute": {
        type: "escrow.status",
        contractEscrowId: "3",
        status: "DISPUTED",
      },
      "escrowManager.resolve_release": {
        type: "escrow.status",
        contractEscrowId: "3",
        status: "RELEASED",
      },
      "escrowManager.resolve_refund": {
        type: "escrow.status",
        contractEscrowId: "4",
        status: "REFUNDED",
      },
      "invoiceManager.invoice": {
        type: "invoice.created",
        contractInvoiceId: "1",
        owner: OWNER,
        contractMerchantId: "1",
        amount: "2000",
      },
      "invoiceManager.paid": {
        type: "invoice.paid",
        contractInvoiceId: "1",
        payer: PAYER,
        contractPaymentId: "1",
      },
      "invoiceManager.cancel": {
        type: "invoice.status",
        contractInvoiceId: "2",
        status: "CANCELLED",
      },
      "invoiceManager.expire": {
        type: "invoice.status",
        contractInvoiceId: "3",
        status: "EXPIRED",
      },
      "subscriptionManager.plan": {
        type: "plan.created",
        planIdOnChain: "1",
        contractMerchantId: "1",
        amount: "1000",
      },
      "subscriptionManager.subscribe": {
        type: "subscription.created",
        contractSubId: "1",
        planIdOnChain: "1",
        subscriber: SUBSCRIBER,
        cycles: "3",
      },
      "subscriptionManager.planact_false": {
        type: "plan.active",
        planIdOnChain: "1",
        active: false,
      },
      "subscriptionManager.planact_true": {
        type: "plan.active",
        planIdOnChain: "1",
        active: true,
      },
      "subscriptionManager.charge": {
        type: "subscription.charged",
        contractSubId: "1",
        cyclesCharged: "2",
        amount: "1000",
      },
      "subscriptionManager.cancel": {
        type: "subscription.cancelled",
        contractSubId: "1",
        subscriber: SUBSCRIBER,
        refund: "1000",
      },
      "subscriptionManager.lapse": {
        type: "subscription.lapsed",
        contractSubId: "2",
        prepaid: "0",
      },
      "subscriptionManager.topup": {
        type: "subscription.topped_up",
        contractSubId: "2",
        subscriber: SUBSCRIBER,
        cycles: "1",
        prepaid: "1000",
      },
      "settlementManager.open": {
        type: "settlement.opened",
        windowIdOnChain: "1",
        token: FIXTURE_TOKEN,
        periodStart: 0,
        periodEnd: 3600,
      },
      "settlementManager.entry": null,
      "settlementManager.close": {
        type: "settlement.closed",
        windowIdOnChain: "1",
        total: "250",
      },
      "settlementManager.fund": null,
      "settlementManager.execute": {
        type: "settlement.executed",
        windowIdOnChain: "1",
        total: "250",
        operator: ADMIN,
      },
      "settlementManager.cancel": {
        type: "settlement.cancelled",
        windowIdOnChain: "2",
      },
      "merchantRegistry.register": {
        type: "merchant.registered",
        registryId: "1",
        owner: OWNER,
      },
      "merchantRegistry.approve": {
        type: "merchant.status",
        registryId: "1",
        status: "ACTIVE",
      },
      "merchantRegistry.suspend": {
        type: "merchant.status",
        registryId: "1",
        status: "SUSPENDED",
      },
      "merchantRegistry.settle": {
        type: "merchant.settlement",
        registryId: "1",
        settlement: ROTATED_SETTLEMENT,
      },
      "merchantRegistry.close": {
        type: "merchant.status",
        registryId: "1",
        status: "CLOSED",
      },
    };

    const fixtureIds = fixtures.events
      .filter((event) => event.contract !== "shape")
      .map((event) => event.id);
    expect(fixtureIds.sort()).toEqual(Object.keys(expected).sort());

    for (const fixture of fixtures.events.filter((event) => event.contract !== "shape")) {
      const projection = planEvent(fixture.contract as ContractName, decodeFixture(fixture));
      const want = expected[fixture.id];
      if (want === null) {
        expect(projection).toBeNull();
      } else {
        expect(projection).toMatchObject({
          ...want,
          txHash: "f".repeat(64),
          ledger: 100,
        });
      }
    }
  });

  it("decodes scalar, map, tuple, bytes, i128, symbol and optional payload variations", () => {
    const scalar = decodeFixture(byId("shape.scalar"));
    expect(scalar).toMatchObject({ kind: "shape", topics: ["scalar"], data: -42n });

    const map = decodeFixture(byId("shape.map"));
    expect(map.kind).toBe("shape");
    expect(map.topics).toEqual(["map"]);
    expect(Object.fromEntries(Object.entries(map.data as Record<string, unknown>))).toEqual({
      amount: 123456789n,
      fee: 7n,
    });

    const tuple = decodeFixture(byId("shape.tuple"));
    expect(tuple.topics).toEqual(["tuple"]);
    expect(tuple.data).toEqual([9n, 5000n, true]);

    const bytes = decodeFixture(byId("shape.bytes"));
    expect(bytes.topics).toEqual(["bytes"]);
    expect(bytes.data).toBeInstanceOf(Uint8Array);
    expect(jsonSafe(bytes.data)).toBe("deadbeef");

    const large = decodeFixture(byId("shape.i128"));
    expect(large.topics).toEqual(["i128"]);
    expect(large.data).toBe(9000000000000000000n);

    const symbol = decodeFixture(byId("shape.symbol"));
    expect(symbol.topics).toEqual(["symbol"]);
    expect(symbol.data).toBe("payment");

    const some = decodeFixture(byId("shape.optional_some"));
    expect(some).toMatchObject({ topics: ["optional"], data: 42n });
    const none = decodeFixture(byId("shape.optional_none"));
    expect(none.topics).toEqual(["optional"]);
    expect(none.data).toBeNull();
  });

  it("handles unknown, extra and malformed events safely", () => {
    for (const fixture of fixtures.events.filter((event) => event.contract === "shape")) {
      const decoded = decodeFixture(fixture);
      for (const contract of CONTRACTS) {
        expect(planEvent(contract, decoded)).toBeNull();
      }
    }

    // An extra trailing topic must not break decoding or drop it from the payload.
    const paymentRaw = rawFromFixture(byId("paymentRouter.payment"));
    const extra = decodeEvent({
      ...paymentRaw,
      topics: [
        ...paymentRaw.topics,
        nativeToScVal("extra", { type: "symbol" }),
        nativeToScVal("payload", { type: "symbol" }),
      ],
    });
    expect(extra.kind).toBe("payment");
    expect(extra.topics).toEqual([1n, "extra", "payload"]);
    expect(planEvent("paymentRouter", extra)).toMatchObject({
      type: "payment.settled",
      contractPaymentId: "1",
      amount: "10000",
    });

    // A valid XDR value with the wrong shape is decoded without throwing and
    // cannot plan a projection that requires a missing field.
    const requestRaw = rawFromFixture(byId("refundManager.request"));
    const malformed = decodeEvent({
      ...requestRaw,
      value: nativeToScVal(5n, { type: "i128" }),
    });
    expect(malformed.kind).toBe("request");
    expect(malformed.data).toBe(5n);
    expect(planEvent("refundManager", malformed)).toBeNull();

    // A missing id topic cannot produce a planned projection.
    const missingId = decodeEvent({
      ...paymentRaw,
      topics: [nativeToScVal("payment", { type: "symbol" })],
    });
    expect(planEvent("paymentRouter", missingId)).toBeNull();

    // Completely unrelated/void topics decode as unknown.
    const voidEvent = decodeEvent({
      contractId: paymentRaw.contractId,
      ledger: 1,
      txHash: "0".repeat(64),
      topics: [xdr.ScVal.scvVoid()],
      value: xdr.ScVal.scvVoid(),
    });
    expect(voidEvent.kind).toBe("unknown");
    expect(voidEvent.data).toBeNull();
    expect(planEvent("paymentRouter", voidEvent)).toBeNull();
  });
});
