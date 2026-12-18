/**
 * How long a request may wait for a submitted transaction to reach a final
 * ledger status.
 *
 * `apps/api/vercel.json` caps the function at 30s, so a longer wait gets the
 * process killed before it can answer. The wait stays under that cap with a
 * margin for validation, submission and the response itself; a transaction that
 * is still unconfirmed is reported as pending and can be looked up by its hash.
 */
export const SERVERLESS_MAX_DURATION_MS = 30_000;
export const TX_WAIT_MARGIN_MS = 5_000;
export const MAX_TX_WAIT_MS = SERVERLESS_MAX_DURATION_MS - TX_WAIT_MARGIN_MS;
export const MIN_TX_WAIT_MS = 1_000;

/** `SOROBAN_TX_WAIT_MS` clamped to 1s..25s; unset or invalid uses the 25s ceiling. */
export function txWaitMs(source: Record<string, string | undefined> = process.env): number {
  const raw = source.SOROBAN_TX_WAIT_MS?.trim();
  if (!raw) return MAX_TX_WAIT_MS;
  const parsed = Number(raw);
  if (!Number.isInteger(parsed)) return MAX_TX_WAIT_MS;
  return Math.min(MAX_TX_WAIT_MS, Math.max(MIN_TX_WAIT_MS, parsed));
}
