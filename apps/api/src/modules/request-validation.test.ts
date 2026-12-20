import { BadRequestException } from "@nestjs/common";
import {
  AssetTokenSchema,
  EscrowResolveSchema,
  PaymentListQuerySchema,
  PositiveAmountSchema,
  RejectRefundSchema,
  SettlementBatchSchema,
  SettlementLinkInputSchema,
  SubscriptionListQuerySchema,
  TreasuryWithdrawSchema,
} from "@wpay/types";
import { describe, expect, it } from "vitest";
import { ZodPipe } from "../common";

const ACCOUNT = `G${"A".repeat(55)}`;
const CONTRACT = `C${"B".repeat(55)}`;

describe("request validation schemas", () => {
  it("bounds positive amounts and rejects unsupported token addresses", () => {
    expect(PositiveAmountSchema.safeParse("1").success).toBe(true);
    expect(PositiveAmountSchema.safeParse("0").success).toBe(false);
    expect(
      PositiveAmountSchema.safeParse("170141183460469231731687303715884105728").success,
    ).toBe(false);
    expect(AssetTokenSchema.safeParse("native").success).toBe(true);
    expect(AssetTokenSchema.safeParse(CONTRACT).success).toBe(true);
    expect(AssetTokenSchema.safeParse(ACCOUNT).success).toBe(false);
  });

  it("requires proper booleans and bounded refund rejection reasons", () => {
    expect(EscrowResolveSchema.safeParse({ releaseToPayee: false }).success).toBe(true);
    expect(EscrowResolveSchema.safeParse({ releaseToPayee: "false" }).success).toBe(false);
    expect(RejectRefundSchema.safeParse({}).success).toBe(true);
    expect(RejectRefundSchema.safeParse({ reason: "" }).success).toBe(false);
    expect(RejectRefundSchema.safeParse({ reason: "   " }).success).toBe(false);
    expect(RejectRefundSchema.safeParse({ reason: "x".repeat(129) }).success).toBe(false);
    expect(RejectRefundSchema.safeParse({ reason: "invalid\nreason" }).success).toBe(false);
    expect(RejectRefundSchema.parse({ reason: "  valid reason  " }).reason).toBe("valid reason");
  });

  it("validates withdraw and settlement addresses, amounts, and contract id bounds", () => {
    expect(
      TreasuryWithdrawSchema.safeParse({ token: CONTRACT, to: ACCOUNT, amount: "1" }).success,
    ).toBe(true);
    expect(
      TreasuryWithdrawSchema.safeParse({ token: CONTRACT, to: CONTRACT, amount: "1" }).success,
    ).toBe(false);
    expect(
      TreasuryWithdrawSchema.safeParse({ token: "native", to: ACCOUNT, amount: "1" }).success,
    ).toBe(false);

    const periodEnd = new Date(Date.now() - 1_000);
    const batch = {
      token: CONTRACT,
      periodStart: new Date(periodEnd.getTime() - 60_000).toISOString(),
      periodEnd: periodEnd.toISOString(),
      entries: [{ payee: ACCOUNT, amount: "1" }],
    };
    expect(SettlementBatchSchema.safeParse(batch).success).toBe(true);
    expect(
      SettlementBatchSchema.safeParse({
        ...batch,
        entries: [{ payee: CONTRACT, amount: "1" }],
      }).success,
    ).toBe(false);
    expect(
      SettlementBatchSchema.safeParse({
        ...batch,
        entries: [
          { payee: ACCOUNT, amount: "0" },
          { payee: ACCOUNT, amount: "1" },
        ],
      }).success,
    ).toBe(false);
    expect(SettlementLinkInputSchema.safeParse({ windowId: "18446744073709551615" }).success).toBe(
      true,
    );
    expect(SettlementLinkInputSchema.safeParse({ windowId: "18446744073709551616" }).success).toBe(
      false,
    );
  });

  it("rejects malformed list filters and returns the standard validation envelope", () => {
    expect(PaymentListQuerySchema.safeParse({ status: "UNKNOWN" }).success).toBe(false);
    expect(PaymentListQuerySchema.safeParse({ limit: "101" }).success).toBe(false);
    expect(PaymentListQuerySchema.safeParse({ cursor: "not a cursor!" }).success).toBe(false);
    expect(
      SubscriptionListQuerySchema.safeParse({ subscriber: CONTRACT }).success,
    ).toBe(false);

    try {
      new ZodPipe(TreasuryWithdrawSchema).transform(
        { token: CONTRACT, to: ACCOUNT, amount: "0" },
        { type: "body" },
      );
      throw new Error("expected invalid withdraw to fail");
    } catch (error) {
      expect(error).toBeInstanceOf(BadRequestException);
      expect((error as BadRequestException).getResponse()).toMatchObject({
        statusCode: 400,
        code: "VALIDATION_FAILED",
      });
    }
  });
});
