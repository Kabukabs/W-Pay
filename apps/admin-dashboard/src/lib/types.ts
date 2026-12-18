import type { TransactionIntent } from "@wpay/types";

export interface PendingIntent {
  intent: TransactionIntent;
  description: string;
  after?: () => void | Promise<void>;
}
