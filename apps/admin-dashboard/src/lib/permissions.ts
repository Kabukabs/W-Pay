import type { UserRole } from "@wpay/types";

export interface AdminCapabilities {
  staff: boolean;
  emergencyControls: boolean;
  treasuryWithdrawal: boolean;
  settlementCancellation: boolean;
  settlementBatchPrep: boolean;
  settlementExecutionSigning: boolean;
  settlementAutomationRead: boolean;
  settlementAutomationPrepare: boolean;
  settlementAutomationExecute: boolean;
  settlementRetry: boolean;
  settlementReconciliationRead: boolean;
  merchantReview: boolean;
  auditRead: boolean;
  indexerReadAndResolve: boolean;
  indexerConsistencyRead: boolean;
  indexerReplay: boolean;
  notificationsRead: boolean;
}

export function adminCapabilities(role: UserRole | string | null | undefined): AdminCapabilities {
  const staff = role === "ADMIN" || role === "OPERATOR";
  const admin = role === "ADMIN";
  return {
    staff,
    emergencyControls: admin,
    treasuryWithdrawal: admin,
    settlementCancellation: admin,
    settlementBatchPrep: staff,
    settlementExecutionSigning: admin,
    settlementAutomationRead: staff,
    settlementAutomationPrepare: staff,
    settlementAutomationExecute: admin,
    settlementRetry: admin,
    settlementReconciliationRead: staff,
    merchantReview: staff,
    auditRead: staff,
    indexerReadAndResolve: staff,
    indexerConsistencyRead: staff,
    indexerReplay: admin,
    notificationsRead: staff,
  };
}

export function roleBadge(role: UserRole | string | null | undefined): {
  label: string;
  tone: "danger" | "warning" | "neutral";
} {
  if (role === "ADMIN") return { label: "ADMIN", tone: "danger" };
  if (role === "OPERATOR") return { label: "OPERATOR", tone: "warning" };
  return { label: role ?? "UNKNOWN", tone: "neutral" };
}

export function adminOnlyReason(action: string, role: UserRole | string | null | undefined): string {
  return `${action} is restricted to ADMIN accounts. You are signed in as ${role ?? "an unknown role"}; this control is disabled.`;
}

export function treasuryWithdrawDisabled(
  role: UserRole | string | null | undefined,
  vaultConfigured: boolean | undefined,
): boolean {
  return !adminCapabilities(role).treasuryWithdrawal || !vaultConfigured;
}

export function settlementCancelDisabled(role: UserRole | string | null | undefined): boolean {
  return !adminCapabilities(role).settlementCancellation;
}
