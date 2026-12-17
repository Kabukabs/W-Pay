export type Tab =
  | "overview"
  | "notifications"
  | "payments"
  | "invoices"
  | "links"
  | "refunds"
  | "settlements"
  | "subscriptions"
  | "developers";

export const MERCHANT_TABS: readonly Tab[] = [
  "overview",
  "payments",
  "invoices",
  "links",
  "refunds",
  "settlements",
  "subscriptions",
  "notifications",
  "developers",
];
