export type Tab =
  | "overview"
  | "payments"
  | "invoices"
  | "links"
  | "refunds"
  | "settlements"
  | "subscriptions"
  | "escrows"
  | "settings"
  | "developers";

export const MERCHANT_TABS: readonly Tab[] = [
  "overview",
  "payments",
  "invoices",
  "links",
  "refunds",
  "settlements",
  "subscriptions",
  "escrows",
  "settings",
  "developers",
];
