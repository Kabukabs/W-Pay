import { beforeEach, describe, expect, it } from "vitest";
import {
  formatHttpMetrics,
  recordHttpRequest,
  recordRateLimitRejection,
  resetHttpMetrics,
} from "./http-metrics";

describe("http metrics", () => {
  beforeEach(() => resetHttpMetrics());

  it("counts requests by method, route pattern and status class", () => {
    recordHttpRequest({ method: "get", route: "/v1/payments/:id", status: 200, durationSeconds: 0.04 });
    recordHttpRequest({ method: "GET", route: "/v1/payments/:id", status: 404, durationSeconds: 0.01 });
    const text = formatHttpMetrics();
    expect(text).toContain('wpay_http_requests_total{method="GET",route="/v1/payments/:id",status_class="2xx"} 1');
    expect(text).toContain('wpay_http_requests_total{method="GET",route="/v1/payments/:id",status_class="4xx"} 1');
  });

  it("buckets durations cumulatively", () => {
    recordHttpRequest({ method: "POST", route: "/v1/x", status: 201, durationSeconds: 0.2 });
    const text = formatHttpMetrics();
    expect(text).toContain('wpay_http_request_duration_seconds_bucket{method="POST",route="/v1/x",le="0.1"} 0');
    expect(text).toContain('wpay_http_request_duration_seconds_bucket{method="POST",route="/v1/x",le="0.25"} 1');
    expect(text).toContain('wpay_http_request_duration_seconds_bucket{method="POST",route="/v1/x",le="+Inf"} 1');
    expect(text).toContain('wpay_http_request_duration_seconds_count{method="POST",route="/v1/x"} 1');
  });

  it("keeps labels bounded", () => {
    recordHttpRequest({ method: "BREW", route: null, status: 404, durationSeconds: 0 });
    for (let i = 0; i < 2_000; i += 1) {
      recordHttpRequest({ method: "GET", route: `/probe/${i}`, status: 200, durationSeconds: 0 });
    }
    const text = formatHttpMetrics();
    expect(text).toContain('method="OTHER",route="unmatched"');
    const series = text.split("\n").filter((line) => line.startsWith("wpay_http_requests_total{"));
    expect(series.length).toBeLessThanOrEqual(501);
  });

  it("counts rate limit rejections and renders valid exposition lines", () => {
    recordRateLimitRejection();
    const text = formatHttpMetrics();
    expect(text).toContain("wpay_http_rate_limited_total 1");
    for (const line of text.trim().split("\n")) {
      expect(line).toMatch(/^(# (HELP|TYPE) \S+ .+|[a-z_]+(\{[^}]*\})? [0-9.e+-]+)$/);
    }
  });
});
