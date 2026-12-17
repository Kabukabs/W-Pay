export type Tab =
  | "overview"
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
  "developers",
];
