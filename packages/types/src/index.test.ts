import { describe, expect, it } from "vitest";
import {
  AmountSchema,
  ChangePasswordSchema,
  CreateApiKeySchema,
  CreateEscrowSchema,
  CreateInvoiceSchema,
  CreateMerchantSchema,
  CreatePaymentLinkSchema,
  CreatePaymentSchema,
  CreatePlanSchema,
  CreateWebhookSchema,
  ESCROW_MAX_RELEASE_HORIZON_DAYS,
  ESCROW_MAX_RELEASE_HORIZON_MS,
  escrowReleaseAtError,
  I128_MAX,
  MerchantStatusSchema,
  NotificationEventTypeSchema,
  PaginationSchema,
  PaymentLinkSlugSchema,
  PayInvoiceIntentSchema,
  PositiveAmountSchema,
  RegisterSchema,
  RequestEmailVerificationSchema,
  RequestPasswordResetSchema,
  ResetPasswordSchema,
  RequestRefundSchema,
  SettlementBatchSchema,
  SettlementLinkInputSchema,
  SETTLEMENT_MAX_ENTRIES,
  SETTLEMENT_MAX_PERIOD_SECS,
  StellarAddressSchema,
  SUBSCRIPTION_MAX_CYCLES,
  SUBSCRIPTION_MAX_INTERVAL_SECS,
  SUBSCRIPTION_MAX_PLAN_AMOUNT,
  SubscribeSchema,
  TopUpSubscriptionSchema,
  TxHashSchema,
  UpdateMerchantSchema,
  UpdatePaymentLinkSchema,
  VerifyEmailSchema,
  WalletChallengeSchema,
  WebhookEventSchema,
} from "./index";

const address = (prefix: "G" | "C") => `${prefix}${"A".repeat(55)}`;
const txHash = "a".repeat(64);

describe("primitive schemas", () => {
  it("bounds amounts to non-negative i128 decimal strings", () => {
    expect(AmountSchema.parse("0")).toBe("0");
    expect(AmountSchema.parse(I128_MAX.toString())).toBe(I128_MAX.toString());
    expect(PositiveAmountSchema.parse("1")).toBe("1");
    expect(PositiveAmountSchema.safeParse("0").success).toBe(false);
    expect(AmountSchema.safeParse("-1").success).toBe(false);
    expect(AmountSchema.safeParse("1.5").success).toBe(false);
    expect(AmountSchema.safeParse((I128_MAX + 1n).toString()).success).toBe(false);
  });

  it("accepts account and contract addresses only", () => {
    expect(StellarAddressSchema.parse(address("G"))).toHaveLength(56);
    expect(StellarAddressSchema.parse(address("C"))).toHaveLength(56);
    expect(StellarAddressSchema.safeParse("G-short").success).toBe(false);
    expect(StellarAddressSchema.safeParse(`A${"A".repeat(55)}`).success).toBe(false);
  });

  it("accepts hex transaction hashes regardless of case", () => {
    expect(TxHashSchema.parse(txHash)).toBe(txHash);
    expect(TxHashSchema.parse(txHash.toUpperCase())).toBe(txHash.toUpperCase());
    expect(TxHashSchema.safeParse("xyz").success).toBe(false);
  });

  it("coerces pagination defaults and limits", () => {
    expect(PaginationSchema.parse({})).toEqual({ limit: 20 });
    expect(PaginationSchema.parse({ limit: "5", cursor: "abc" })).toEqual({
      limit: 5,
      cursor: "abc",
    });
    expect(PaginationSchema.safeParse({ limit: 101 }).success).toBe(false);
  });

  it("validates status and event enums", () => {
    expect(MerchantStatusSchema.parse("ACTIVE")).toBe("ACTIVE");
    expect(MerchantStatusSchema.safeParse("PAUSED").success).toBe(false);
    expect(WebhookEventSchema.parse("payment.settled")).toBe("payment.settled");
    expect(NotificationEventTypeSchema.parse("settlement.delayed")).toBe("settlement.delayed");
    expect(NotificationEventTypeSchema.safeParse("unknown").success).toBe(false);
  });
});

describe("auth and merchant schemas", () => {
  it("enforces registration and login shape", () => {
    expect(
      RegisterSchema.parse({
        email: "owner@example.com",
        password: "long-enough-password",
        displayName: "Owner",
      }).displayName,
    ).toBe("Owner");
    expect(
      RegisterSchema.safeParse({ email: "owner@example.com", password: "short" }).success,
    ).toBe(false);
  });

  it("validates account recovery tokens and distinct password changes", () => {
    const token = "t".repeat(43);
    expect(RequestPasswordResetSchema.parse({ email: "owner@example.com" }).email).toBe(
      "owner@example.com",
    );
    expect(RequestEmailVerificationSchema.parse({ email: "owner@example.com" }).email).toBe(
      "owner@example.com",
    );
    expect(VerifyEmailSchema.safeParse({ token }).success).toBe(true);
    expect(VerifyEmailSchema.safeParse({ token: "short" }).success).toBe(false);
    expect(ResetPasswordSchema.safeParse({ token, newPassword: "long-enough-password" }).success).toBe(
      true,
    );
    expect(
      ChangePasswordSchema.safeParse({
        currentPassword: "old-correct-password",
        newPassword: "new-correct-password",
      }).success,
    ).toBe(true);
    expect(
      ChangePasswordSchema.safeParse({
        currentPassword: "same-correct-password",
        newPassword: "same-correct-password",
      }).success,
    ).toBe(false);
  });

  it("validates wallet auth messages", () => {
    expect(WalletChallengeSchema.parse({ address: address("G") }).address).toHaveLength(56);
    expect(WalletChallengeSchema.safeParse({ address: "invalid" }).success).toBe(false);
  });

  it("applies merchant defaults and URL restrictions", () => {
    const parsed = CreateMerchantSchema.parse({
      name: "Acme",
      ownerAddress: address("G"),
      settlementAddress: address("G"),
      website: "https://example.com",
    });
    expect(parsed.feeBps).toBe(250);
    expect(CreateMerchantSchema.safeParse({ ...parsed, website: "ftp://example.com" }).success).toBe(
      false,
    );
    expect(UpdateMerchantSchema.parse({ description: null }).description).toBeNull();
  });
});

describe("payment, invoice and link schemas", () => {
  it("requires positive payment amounts", () => {
    expect(
      CreatePaymentSchema.safeParse({
        merchantId: "merchant_1",
        token: address("C"),
        amount: "100",
      }).success,
    ).toBe(true);
    expect(
      CreatePaymentSchema.safeParse({
        merchantId: "merchant_1",
        token: address("C"),
        amount: "0",
      }).success,
    ).toBe(false);
  });

  it("rejects classic G... accounts as token contract addresses", () => {
    const base = { merchantId: "merchant_1", amount: "100" };
    expect(CreatePaymentSchema.safeParse({ ...base, token: address("G") }).success).toBe(false);
    expect(CreatePaymentSchema.safeParse({ ...base, token: "CABC" }).success).toBe(false);
    expect(CreatePaymentLinkSchema.safeParse({ ...base, token: address("G") }).success).toBe(false);
    expect(CreatePaymentLinkSchema.safeParse({ ...base, token: address("C") }).success).toBe(true);
  });

  it("parses invoice due dates and payment intents", () => {
    const invoice = CreateInvoiceSchema.parse({
      merchantId: "merchant_1",
      token: address("C"),
      amount: "500",
      dueAt: "2026-12-31T00:00:00.000Z",
    });
    expect(invoice.dueAt).toBeInstanceOf(Date);
    expect(PayInvoiceIntentSchema.parse({ payer: address("G") }).payer).toHaveLength(56);
  });

  it("validates payment link slugs and updates", () => {
    expect(PaymentLinkSlugSchema.parse("coffee-shop-2")).toBe("coffee-shop-2");
    expect(PaymentLinkSlugSchema.safeParse("Uppercase").success).toBe(false);
    expect(
      CreatePaymentLinkSchema.parse({
        merchantId: "merchant_1",
        token: address("C"),
        amount: "1000",
        expiresAt: "2027-01-01T00:00:00.000Z",
        maxUses: 5,
        slug: "coffee-shop-2",
      }).expiresAt,
    ).toBeInstanceOf(Date);
    expect(UpdatePaymentLinkSchema.safeParse({}).success).toBe(false);
    expect(UpdatePaymentLinkSchema.parse({ active: false, maxUses: null }).active).toBe(false);
  });
});

describe("escrow, refund, subscription and webhook schemas", () => {
  it("validates escrow participants and positive amounts", () => {
    const parsed = CreateEscrowSchema.parse({
      merchantId: "merchant_1",
      payerAddress: address("G"),
      payeeAddress: address("G"),
      arbiterAddress: address("G"),
      token: address("C"),
      amount: "250",
      releaseAt: new Date(Date.now() + 60_000).toISOString(),
    });
    expect(parsed.releaseAt).toBeInstanceOf(Date);
    expect(
      CreateEscrowSchema.safeParse({ ...parsed, amount: "-1" }).success,
    ).toBe(false);
  });

  it("bounds escrow releaseAt to the future and release horizon", () => {
    const base = Date.parse("2026-12-18T00:00:00.000Z");
    const valid = {
      merchantId: "merchant_1",
      payerAddress: address("G"),
      payeeAddress: address("G"),
      arbiterAddress: address("G"),
      token: address("C"),
      amount: "250",
    };

    // Helper boundary checks with a fixed clock.
    expect(escrowReleaseAtError(new Date(0), base)).toBe("releaseAt must be in the future");
    expect(escrowReleaseAtError(new Date(base - 1), base)).toBe(
      "releaseAt must be in the future",
    );
    expect(escrowReleaseAtError(new Date(base), base)).toBe("releaseAt must be in the future");
    expect(escrowReleaseAtError(new Date(base + 1), base)).toBeNull();
    expect(escrowReleaseAtError(new Date(base + ESCROW_MAX_RELEASE_HORIZON_MS), base)).toBeNull();
    expect(
      escrowReleaseAtError(new Date(base + ESCROW_MAX_RELEASE_HORIZON_MS + 1), base),
    ).toBe(`releaseAt must be no more than ${ESCROW_MAX_RELEASE_HORIZON_DAYS} days in the future`);

    // Schema applies the same window to request payloads.
    expect(
      CreateEscrowSchema.safeParse({
        ...valid,
        releaseAt: new Date(Date.now() + 60_000).toISOString(),
      }).success,
    ).toBe(true);
    const zero = CreateEscrowSchema.safeParse({ ...valid, releaseAt: new Date(0).toISOString() });
    expect(zero.success).toBe(false);
    expect(zero.error?.issues[0]).toMatchObject({
      path: ["releaseAt"],
      message: "releaseAt must be in the future",
    });
    expect(
      CreateEscrowSchema.safeParse({ ...valid, releaseAt: new Date(Date.now()).toISOString() })
        .success,
    ).toBe(false);
    const far = CreateEscrowSchema.safeParse({
      ...valid,
      releaseAt: new Date(Date.now() + ESCROW_MAX_RELEASE_HORIZON_MS + 60_000).toISOString(),
    });
    expect(far.success).toBe(false);
    expect(far.error?.issues[0]?.message).toContain(`${ESCROW_MAX_RELEASE_HORIZON_DAYS} days`);
  });

  it("bounds settlement batches by period, unique payees, and i128 total", () => {
    const nowSecs = Math.floor(Date.now() / 1000);
    const iso = (secs: number) => new Date(secs * 1000).toISOString();
    const payeeA = address("G");
    const payeeB = `G${"B".repeat(55)}`;
    const valid = {
      token: address("C"),
      periodStart: iso(nowSecs - 3_600),
      periodEnd: iso(nowSecs),
      entries: [{ payee: payeeA, amount: "100" }],
    };

    expect(SettlementBatchSchema.safeParse(valid).success).toBe(true);
    expect(
      SettlementBatchSchema.safeParse({ ...valid, periodEnd: valid.periodStart }).success,
    ).toBe(false);
    expect(
      SettlementBatchSchema.safeParse({ ...valid, periodStart: iso(nowSecs + 60) }).success,
    ).toBe(false);
    expect(
      SettlementBatchSchema.safeParse({
        ...valid,
        periodStart: iso(nowSecs - SETTLEMENT_MAX_PERIOD_SECS - 60),
      }).success,
    ).toBe(false);
    expect(
      SettlementBatchSchema.safeParse({
        ...valid,
        entries: [
          { payee: payeeA, amount: "100" },
          { payee: payeeA, amount: "200" },
        ],
      }).success,
    ).toBe(false);
    expect(
      SettlementBatchSchema.safeParse({
        ...valid,
        entries: [
          { payee: payeeA, amount: I128_MAX.toString() },
          { payee: payeeB, amount: I128_MAX.toString() },
        ],
      }).success,
    ).toBe(false);
  });

  it("validates settlement link window ids within u64", () => {
    expect(SettlementLinkInputSchema.parse({ windowId: "1" }).windowId).toBe("1");
    expect(SettlementLinkInputSchema.safeParse({ windowId: "0" }).success).toBe(false);
    expect(SettlementLinkInputSchema.safeParse({ windowId: "01" }).success).toBe(false);
    expect(
      SettlementLinkInputSchema.safeParse({ windowId: "18446744073709551616" }).success,
    ).toBe(false);
  });

  it("requires a reason for refund requests", () => {
    expect(
      RequestRefundSchema.parse({
        paymentId: "payment_1",
        amount: "50",
        reason: "Not delivered",
      }).reason,
    ).toBe("Not delivered");
    expect(
      RequestRefundSchema.safeParse({ paymentId: "payment_1", amount: "50", reason: "" }).success,
    ).toBe(false);
  });

  it("bounds subscription plans and cycles", () => {
    expect(
      CreatePlanSchema.safeParse({
        merchantId: "merchant_1",
        token: address("C"),
        amount: "100",
        intervalSecs: 60,
      }).success,
    ).toBe(true);
    expect(
      CreatePlanSchema.safeParse({
        merchantId: "merchant_1",
        token: address("C"),
        amount: "100",
        intervalSecs: 59,
      }).success,
    ).toBe(false);
    expect(
      CreatePlanSchema.safeParse({
        merchantId: "merchant_1",
        token: address("C"),
        amount: "100",
        intervalSecs: SUBSCRIPTION_MAX_INTERVAL_SECS,
      }).success,
    ).toBe(true);
    expect(
      CreatePlanSchema.safeParse({
        merchantId: "merchant_1",
        token: address("C"),
        amount: "100",
        intervalSecs: SUBSCRIPTION_MAX_INTERVAL_SECS + 1,
      }).success,
    ).toBe(false);
    expect(
      CreatePlanSchema.safeParse({
        merchantId: "merchant_1",
        token: address("C"),
        amount: SUBSCRIPTION_MAX_PLAN_AMOUNT.toString(),
        intervalSecs: 60,
      }).success,
    ).toBe(true);
    expect(
      CreatePlanSchema.safeParse({
        merchantId: "merchant_1",
        token: address("C"),
        amount: (SUBSCRIPTION_MAX_PLAN_AMOUNT + 1n).toString(),
        intervalSecs: 60,
      }).success,
    ).toBe(false);
    expect(
      SubscribeSchema.safeParse({
        planId: "plan_1",
        subscriber: address("G"),
        cycles: SUBSCRIPTION_MAX_CYCLES,
      }).success,
    ).toBe(true);
    expect(
      SubscribeSchema.safeParse({
        planId: "plan_1",
        subscriber: address("G"),
        cycles: SUBSCRIPTION_MAX_CYCLES + 1,
      }).success,
    ).toBe(false);
    expect(TopUpSubscriptionSchema.safeParse({ cycles: 1 }).success).toBe(true);
    expect(
      TopUpSubscriptionSchema.safeParse({ cycles: SUBSCRIPTION_MAX_CYCLES }).success,
    ).toBe(true);
    expect(TopUpSubscriptionSchema.safeParse({ cycles: 0 }).success).toBe(false);
    expect(
      TopUpSubscriptionSchema.safeParse({ cycles: SUBSCRIPTION_MAX_CYCLES + 1 }).success,
    ).toBe(false);
    expect(SETTLEMENT_MAX_ENTRIES).toBe(20);
    expect(SETTLEMENT_MAX_PERIOD_SECS).toBe(90 * 24 * 60 * 60);
  });

  it("validates webhook events and API key names", () => {
    expect(
      CreateWebhookSchema.parse({
        merchantId: "merchant_1",
        url: "https://example.com/hooks",
        events: ["payment.settled"],
      }).events,
    ).toEqual(["payment.settled"]);
    expect(
      CreateWebhookSchema.safeParse({
        merchantId: "merchant_1",
        url: "not-a-url",
        events: ["payment.settled"],
      }).success,
    ).toBe(false);
    expect(CreateApiKeySchema.parse({ name: "CI" }).name).toBe("CI");
    expect(CreateApiKeySchema.safeParse({ name: "x".repeat(61) }).success).toBe(false);
  });
});
