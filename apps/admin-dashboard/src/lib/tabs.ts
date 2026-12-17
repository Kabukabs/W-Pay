export type Tab =
  | "merchants"
  | "notifications"
  | "audit"
  | "indexer"
  | "treasury"
  | "settlements";

export const ADMIN_TABS: readonly Tab[] = [
  "merchants",
  "audit",
  "notifications",
  "indexer",
  "treasury",
  "settlements",
];
