/**
 * In-process HTTP RED metrics (rate, errors, duration) in Prometheus text form.
 *
 * Labels are bounded on purpose: `route` is the matched route pattern
 * (`/v1/payments/:id`), never the raw URL, `method` is one of a fixed set and the
 * status is reduced to its class. Requests that match no route share one
 * `unmatched` label, and the number of distinct series is capped, so a caller
 * cannot grow the exposition by probing random paths or ids.
 */
const METHODS = new Set(["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"]);
const BUCKETS_SECONDS = [0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10, 30];
const MAX_SERIES = 500;

interface Duration {
  count: number;
  sum: number;
  buckets: number[];
}

const requests = new Map<string, number>();
const durations = new Map<string, Duration>();
let rateLimited = 0;

function methodLabel(method: string): string {
  const upper = method.toUpperCase();
  return METHODS.has(upper) ? upper : "OTHER";
}

function routeLabel(route: string | null | undefined, known: Map<string, unknown>, key: (r: string) => string): string {
  const label = route && route.length <= 200 ? route : "unmatched";
  return known.has(key(label)) || known.size < MAX_SERIES ? label : "other";
}

export function recordHttpRequest(input: {
  method: string;
  route: string | null | undefined;
  status: number;
  durationSeconds: number;
}): void {
  const method = methodLabel(input.method);
  const statusClass = `${Math.floor(input.status / 100)}xx`;
  const route = routeLabel(input.route, requests, (r) => `${method}|${r}|${statusClass}`);
  const requestKey = `${method}|${route}|${statusClass}`;
  requests.set(requestKey, (requests.get(requestKey) ?? 0) + 1);

  const durationRoute = routeLabel(input.route, durations, (r) => `${method}|${r}`);
  const durationKey = `${method}|${durationRoute}`;
  let entry = durations.get(durationKey);
  if (!entry) {
    entry = { count: 0, sum: 0, buckets: BUCKETS_SECONDS.map(() => 0) };
    durations.set(durationKey, entry);
  }
  const seconds = Math.max(0, Number.isFinite(input.durationSeconds) ? input.durationSeconds : 0);
  entry.count += 1;
  entry.sum += seconds;
  BUCKETS_SECONDS.forEach((bound, index) => {
    if (seconds <= bound) entry!.buckets[index] = (entry!.buckets[index] ?? 0) + 1;
  });
}

export function recordRateLimitRejection(): void {
  rateLimited += 1;
}

function escapeLabel(value: string): string {
  return value.replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/\n/g, " ");
}

/** Prometheus exposition for the HTTP metric families. */
export function formatHttpMetrics(): string {
  const lines: string[] = [
    "# HELP wpay_http_requests_total HTTP requests by method, route pattern and status class",
    "# TYPE wpay_http_requests_total counter",
  ];
  for (const [key, value] of requests) {
    const [method, route, statusClass] = key.split("|") as [string, string, string];
    lines.push(
      `wpay_http_requests_total{method="${method}",route="${escapeLabel(route)}",status_class="${statusClass}"} ${value}`,
    );
  }
  lines.push(
    "# HELP wpay_http_request_duration_seconds HTTP request duration by method and route pattern",
    "# TYPE wpay_http_request_duration_seconds histogram",
  );
  for (const [key, entry] of durations) {
    const [method, route] = key.split("|") as [string, string];
    const labels = `method="${method}",route="${escapeLabel(route)}"`;
    BUCKETS_SECONDS.forEach((bound, index) => {
      lines.push(
        `wpay_http_request_duration_seconds_bucket{${labels},le="${bound}"} ${entry.buckets[index] ?? 0}`,
      );
    });
    lines.push(`wpay_http_request_duration_seconds_bucket{${labels},le="+Inf"} ${entry.count}`);
    lines.push(`wpay_http_request_duration_seconds_sum{${labels}} ${entry.sum.toFixed(6)}`);
    lines.push(`wpay_http_request_duration_seconds_count{${labels}} ${entry.count}`);
  }
  lines.push(
    "# HELP wpay_http_rate_limited_total Requests rejected by the rate limiter",
    "# TYPE wpay_http_rate_limited_total counter",
    `wpay_http_rate_limited_total ${rateLimited}`,
  );
  return `${lines.join("\n")}\n`;
}

/** Test helper. */
export function resetHttpMetrics(): void {
  requests.clear();
  durations.clear();
  rateLimited = 0;
}
