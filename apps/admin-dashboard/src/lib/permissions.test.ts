import { describe, expect, it } from "vitest";
import {
  adminCapabilities,
  adminOnlyReason,
  roleBadge,
  settlementCancelDisabled,
  treasuryWithdrawDisabled,
} from "./permissions";

describe("admin capabilities", () => {
  it("gives ADMIN every capability and ADMIN-only mutations", () => {
    const caps = adminCapabilities("ADMIN");
    expect(caps.staff).toBe(true);
    expect(caps.emergencyControls).toBe(true);
    expect(caps.treasuryWithdrawal).toBe(true);
    expect(caps.settlementCancellation).toBe(true);
    expect(caps.merchantReview).toBe(true);
    expect(caps.auditRead).toBe(true);
    expect(caps.settlementAutomationRead).toBe(true);
    expect(caps.settlementAutomationPrepare).toBe(true);
    expect(caps.settlementAutomationExecute).toBe(true);
    expect(caps.settlementRetry).toBe(true);
    expect(caps.settlementReconciliationRead).toBe(true);
    expect(caps.indexerReadAndResolve).toBe(true);
    expect(caps.indexerConsistencyRead).toBe(true);
    expect(caps.indexerReplay).toBe(true);
    expect(treasuryWithdrawDisabled("ADMIN", true)).toBe(false);
    expect(settlementCancelDisabled("ADMIN")).toBe(false);
  });

  it("lets OPERATOR use non-admin flows but blocks ADMIN-only actions", () => {
    const caps = adminCapabilities("OPERATOR");
    expect(caps.staff).toBe(true);
    expect(caps.emergencyControls).toBe(false);
    expect(caps.treasuryWithdrawal).toBe(false);
    expect(caps.settlementCancellation).toBe(false);
    expect(caps.settlementBatchPrep).toBe(true);
    expect(caps.merchantReview).toBe(true);
    expect(caps.auditRead).toBe(true);
    expect(caps.settlementAutomationRead).toBe(true);
    expect(caps.settlementAutomationPrepare).toBe(true);
    expect(caps.settlementAutomationExecute).toBe(false);
    expect(caps.settlementRetry).toBe(false);
    expect(caps.settlementReconciliationRead).toBe(true);
    expect(caps.settlementExecutionSigning).toBe(false);
    expect(caps.indexerReadAndResolve).toBe(true);
    expect(caps.indexerConsistencyRead).toBe(true);
    expect(caps.indexerReplay).toBe(false);
    expect(treasuryWithdrawDisabled("OPERATOR", true)).toBe(true);
    expect(settlementCancelDisabled("OPERATOR")).toBe(true);
    expect(adminOnlyReason("Treasury withdrawals", "OPERATOR")).toMatch(/ADMIN/);
    expect(adminOnlyReason("Treasury withdrawals", "OPERATOR")).toMatch(/OPERATOR/);
  });

  it("rejects non-staff roles entirely", () => {
    for (const role of ["USER", "MERCHANT", null]) {
      const caps = adminCapabilities(role);
      expect(caps.staff).toBe(false);
      expect(caps.merchantReview).toBe(false);
      expect(caps.auditRead).toBe(false);
      expect(caps.indexerReadAndResolve).toBe(false);
      expect(caps.settlementAutomationRead).toBe(false);
      expect(caps.settlementAutomationPrepare).toBe(false);
      expect(caps.settlementRetry).toBe(false);
      expect(caps.indexerConsistencyRead).toBe(false);
      expect(caps.indexerReplay).toBe(false);
    }
  });

  it("renders the real role label, never a hard-coded ADMIN badge", () => {
    expect(roleBadge("ADMIN")).toEqual({ label: "ADMIN", tone: "danger" });
    expect(roleBadge("OPERATOR")).toEqual({ label: "OPERATOR", tone: "warning" });
  });

  it("keeps treasury withdrawals disabled when the vault is not configured", () => {
    expect(treasuryWithdrawDisabled("ADMIN", false)).toBe(true);
    expect(treasuryWithdrawDisabled("ADMIN", undefined)).toBe(true);
  });
});
