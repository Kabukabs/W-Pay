#!/usr/bin/env node
/**
 * Deterministic settlement prepare/execute benchmark against the running API
 * and local stub RPC.
 *
 * Each iteration creates a settlement batch over a unique period, links a
 * verified empty on-chain window, prepares the missing entry intents, mirrors
 * the closed on-chain window (the state an indexer would project), and requests
 * the execute intent. Latencies are measured per stage; thresholds gate CI.
 *
 * Usage:
 *   K6_ADMIN_TOKEN=... K6_TOKEN=... node loadtest/settlement-bench.cjs
 */
"use strict";

const path = require("node:path");
const { createRequire } = require("node:module");
const { createHash } = require("node:crypto");
const { performance } = require("node:perf_hooks");
const { PrismaClient } = require("@wpay/database");
const constants = require("./constants.cjs");

const repoRoot = path.resolve(__dirname, "..");
const apiRequire = createRequire(path.join(repoRoot, "apps/api/package.json"));
const { Keypair } = apiRequire("@stellar/stellar-sdk");

const base = (process.env.K6_API_URL ?? "http://127.0.0.1:4000").replace(/\/$/, "");
const stubBase = (process.env.K6_STUB_URL ?? process.env.STUB_URL ?? "http://127.0.0.1:4200").replace(
  /\/$/,
  "",
);
const tokenContract = process.env.K6_TOKEN ?? constants.ASSET_CONTRACT_ID;
const iterations = Math.max(Number(process.env.BENCH_ITERATIONS ?? 20), 1);
const entriesPerBatch = Math.min(Math.max(Number(process.env.BENCH_ENTRIES ?? 5), 1), 20);
const concurrency = Math.max(
  1,
  Math.min(Number(process.env.BENCH_CONCURRENCY ?? 4), iterations),
);
const outputPath = process.env.BENCH_OUTPUT ?? "/tmp/wpay-settlement-bench.json";
const cleanup = process.env.BENCH_CLEANUP !== "0";
const limits = {
  errorRateMax: Number(process.env.BENCH_MAX_ERROR_RATE ?? 0.01),
  createBatchP95Ms: Number(process.env.BENCH_CREATE_P95_MS ?? 1500),
  linkP95Ms: Number(process.env.BENCH_LINK_P95_MS ?? 500),
  intentsP95Ms: Number(process.env.BENCH_INTENTS_P95_MS ?? 3000),
  executeP95Ms: Number(process.env.BENCH_EXECUTE_P95_MS ?? 1000),
  iterationP95Ms: Number(process.env.BENCH_ITERATION_P95_MS ?? 6000),
  minThroughputPerSec: Number(process.env.BENCH_MIN_THROUGHPUT ?? 0.5),
};

const prisma = new PrismaClient();
const payees = Array.from({ length: entriesPerBatch }, (_, index) => {
  const seed = createHash("sha256")
    .update(`wpay-loadtest-settlement-payee-${index}`)
    .digest();
  return Keypair.fromRawEd25519Seed(seed).publicKey();
});
const batchEntries = payees.map((payee, entryIndex) => ({
  payee,
  amount: String(1_000_000 + entryIndex),
}));

async function setStubSettlementWindow(input) {
  const response = await fetch(`${stubBase}/__settlement-window`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(input),
    signal: AbortSignal.timeout(Number(process.env.BENCH_TIMEOUT_MS ?? 10_000)),
  });
  if (!response.ok) {
    throw new Error(
      `POST /__settlement-window -> ${response.status} ${await response.text()}`,
    );
  }
}

async function jsonRequest(method, apiPath, body, accessToken) {
  const started = performance.now();
  let status = 0;
  let payload = null;
  let error = null;
  try {
    const response = await fetch(base + apiPath, {
      method,
      headers: {
        "content-type": "application/json",
        ...(accessToken ? { authorization: `Bearer ${accessToken}` } : {}),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(Number(process.env.BENCH_TIMEOUT_MS ?? 10_000)),
    });
    status = response.status;
    const text = await response.text();
    payload = text ? JSON.parse(text) : null;
    if (!response.ok) {
      error = `${method} ${apiPath} -> ${response.status} ${text}`;
    }
  } catch (cause) {
    error = cause instanceof Error ? cause.message : String(cause);
  }
  return { status, payload, error, durationMs: performance.now() - started };
}

async function resolveAdminToken() {
  if (process.env.K6_ADMIN_TOKEN) return process.env.K6_ADMIN_TOKEN;
  const email = process.env.K6_ADMIN_EMAIL;
  const password = process.env.K6_ADMIN_PASSWORD;
  if (!email || !password) {
    throw new Error(
      "K6_ADMIN_TOKEN or K6_ADMIN_EMAIL + K6_ADMIN_PASSWORD are required (run loadtest/seed.cjs)",
    );
  }
  const login = await jsonRequest("POST", "/v1/auth/login", { email, password });
  if (login.error || typeof login.payload?.accessToken !== "string") {
    throw new Error(login.error ?? "admin login returned no accessToken");
  }
  return login.payload.accessToken;
}

function percentile(values, fraction) {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const index = Math.min(sorted.length - 1, Math.ceil(sorted.length * fraction) - 1);
  return Number(sorted[Math.max(0, index)].toFixed(3));
}

function summarizeStage(samples, errors) {
  return {
    count: samples.length,
    errors,
    p50Ms: percentile(samples, 0.5),
    p95Ms: percentile(samples, 0.95),
    p99Ms: percentile(samples, 0.99),
    maxMs: samples.length === 0 ? 0 : Number(Math.max(...samples).toFixed(3)),
  };
}

(async () => {
  const adminToken = await resolveAdminToken();
  const runId = `${Date.now().toString(36)}${Math.floor(Math.random() * 1e6).toString(36)}`;
  const basePeriod = Date.now() - 30 * 86_400_000 + (Date.now() % 1000);
  const baseWindowId = BigInt(Date.now()) * 1000n + BigInt(Math.floor(Math.random() * 1000));

  const stages = {
    createBatch: { samples: [], errors: 0 },
    link: { samples: [], errors: 0 },
    intents: { samples: [], errors: 0 },
    execute: { samples: [], errors: 0 },
  };
  const iterationSamples = [];
  const windowIds = [];
  let completed = 0;
  let failedIterations = 0;
  const failures = [];
  const startedAt = performance.now();

  async function runIteration(index) {
    const iterationStarted = performance.now();
    const periodStart = new Date(basePeriod + index * 3_600_000).toISOString();
    const periodEnd = new Date(basePeriod + index * 3_600_000 + 3_600_000).toISOString();
    const windowId = (baseWindowId + BigInt(index)).toString();
    const record = (stage, result) => {
      if (result.durationMs !== undefined) stages[stage].samples.push(result.durationMs);
      if (result.error) stages[stage].errors += 1;
    };

    const batch = await jsonRequest(
      "POST",
      "/v1/settlements/batches",
      {
        token: tokenContract,
        periodStart,
        periodEnd,
        entries: batchEntries,
      },
      adminToken,
    );
    record("createBatch", batch);
    if (batch.error || typeof batch.payload?.window?.id !== "string") {
      failedIterations += 1;
      failures.push({ index, stage: "createBatch", error: batch.error ?? "missing window id" });
      return;
    }
    const windowIdDb = batch.payload.window.id;
    windowIds.push(windowIdDb);

    const periodStartSecs = Math.floor(Date.parse(periodStart) / 1000);
    const periodEndSecs = Math.floor(Date.parse(periodEnd) / 1000);
    try {
      await setStubSettlementWindow({
        id: windowId,
        token: tokenContract,
        periodStart: periodStartSecs,
        periodEnd: periodEndSecs,
        entries: [],
        status: "Open",
      });
    } catch (error) {
      failedIterations += 1;
      failures.push({
        index,
        stage: "link",
        error: error instanceof Error ? error.message : String(error),
      });
      return;
    }

    const link = await jsonRequest(
      "POST",
      `/v1/settlements/${windowIdDb}/link`,
      { windowId },
      adminToken,
    );
    record("link", link);
    if (link.error || link.payload?.windowIdOnChain !== windowId) {
      failedIterations += 1;
      failures.push({ index, stage: "link", error: link.error ?? "window not linked" });
      return;
    }

    const intents = await jsonRequest(
      "POST",
      `/v1/settlements/${windowIdDb}/intents`,
      undefined,
      adminToken,
    );
    record("intents", intents);
    if (
      intents.error ||
      !Array.isArray(intents.payload?.intents) ||
      intents.payload.intents.length !== entriesPerBatch ||
      intents.payload.intents.some((intent) => typeof intent?.xdr !== "string")
    ) {
      failedIterations += 1;
      failures.push({
        index,
        stage: "intents",
        error: intents.error ?? `expected ${entriesPerBatch} entry intents`,
      });
      return;
    }

    // Simulate the indexer projecting the closed on-chain window before execution.
    try {
      await setStubSettlementWindow({
        id: windowId,
        token: tokenContract,
        periodStart: periodStartSecs,
        periodEnd: periodEndSecs,
        entries: batchEntries,
        status: "Closed",
      });
    } catch (error) {
      failedIterations += 1;
      failures.push({
        index,
        stage: "execute",
        error: error instanceof Error ? error.message : String(error),
      });
      return;
    }
    await prisma.settlementWindow.update({
      where: { id: windowIdDb },
      data: { status: "CLOSED" },
    });

    const execute = await jsonRequest(
      "POST",
      `/v1/settlements/${windowIdDb}/execute-intent`,
      undefined,
      adminToken,
    );
    record("execute", execute);
    if (execute.error || typeof execute.payload?.intent?.xdr !== "string") {
      failedIterations += 1;
      failures.push({ index, stage: "execute", error: execute.error ?? "missing execute intent" });
      return;
    }

    completed += 1;
    iterationSamples.push(performance.now() - iterationStarted);
  }

  let cursor = 0;
  async function worker() {
    while (cursor < iterations) {
      const index = cursor;
      cursor += 1;
      await runIteration(index);
    }
  }

  try {
    await Promise.all(Array.from({ length: concurrency }, () => worker()));
  } finally {
    if (cleanup && windowIds.length > 0) {
      await prisma.auditLog.deleteMany({
        where: { entity: "SettlementWindow", entityId: { in: windowIds } },
      });
      await prisma.settlementEntry.deleteMany({
        where: { settlementWindowId: { in: windowIds } },
      });
      await prisma.settlementWindow.deleteMany({ where: { id: { in: windowIds } } });
    }
    await prisma.$disconnect();
  }

  const totalDurationMs = performance.now() - startedAt;
  const throughputPerSec = totalDurationMs > 0 ? (completed / totalDurationMs) * 1000 : 0;
  const totalErrors = Object.values(stages).reduce((sum, stage) => sum + stage.errors, 0);
  const errorRate = failedIterations / iterations;
  const stageSummary = {
    createBatch: summarizeStage(stages.createBatch.samples, stages.createBatch.errors),
    link: summarizeStage(stages.link.samples, stages.link.errors),
    intents: summarizeStage(stages.intents.samples, stages.intents.errors),
    execute: summarizeStage(stages.execute.samples, stages.execute.errors),
  };
  const iterationSummary = summarizeStage(iterationSamples, failedIterations);
  const checks = {
    errorRate: { value: Number(errorRate.toFixed(4)), limit: limits.errorRateMax, ok: errorRate <= limits.errorRateMax },
    createBatchP95: { value: stageSummary.createBatch.p95Ms, limit: limits.createBatchP95Ms, ok: stageSummary.createBatch.p95Ms <= limits.createBatchP95Ms },
    linkP95: { value: stageSummary.link.p95Ms, limit: limits.linkP95Ms, ok: stageSummary.link.p95Ms <= limits.linkP95Ms },
    intentsP95: { value: stageSummary.intents.p95Ms, limit: limits.intentsP95Ms, ok: stageSummary.intents.p95Ms <= limits.intentsP95Ms },
    executeP95: { value: stageSummary.execute.p95Ms, limit: limits.executeP95Ms, ok: stageSummary.execute.p95Ms <= limits.executeP95Ms },
    iterationP95: { value: iterationSummary.p95Ms, limit: limits.iterationP95Ms, ok: iterationSummary.p95Ms <= limits.iterationP95Ms },
    throughputPerSec: {
      value: Number(throughputPerSec.toFixed(3)),
      limit: limits.minThroughputPerSec,
      ok: throughputPerSec >= limits.minThroughputPerSec,
    },
  };
  const passed = Object.values(checks).every((check) => check.ok);
  const report = {
    tool: "settlement-bench",
    label: "settlement-prepare-execute",
    generatedAt: new Date().toISOString(),
    runId,
    environment: {
      node: process.version,
      platform: process.platform,
      arch: process.arch,
      commit: process.env.GITHUB_SHA ?? process.env.COMMIT_SHA ?? null,
    },
    config: {
      baseUrl: base,
      iterations,
      entriesPerBatch,
      concurrency,
      cleanup,
      token: tokenContract,
    },
    passed,
    checks,
    metrics: {
      iterationsRequested: iterations,
      iterationsCompleted: completed,
      failedIterations,
      errorRate: Number(errorRate.toFixed(4)),
      totalStageErrors: totalErrors,
      throughputPerSec: Number(throughputPerSec.toFixed(3)),
      totalDurationMs: Number(totalDurationMs.toFixed(3)),
      stages: stageSummary,
      iteration: iterationSummary,
      failures: failures.slice(0, 10),
    },
  };
  const text = `${JSON.stringify(report, null, 2)}\n`;
  require("node:fs").writeFileSync(outputPath, text);
  process.stdout.write(text);
  if (!passed) {
    console.error(
      `settlement benchmark failed thresholds: ${Object.entries(checks)
        .filter(([, check]) => !check.ok)
        .map(([name, check]) => `${name}=${check.value} (limit ${check.limit})`)
        .join(", ")}`,
    );
    process.exitCode = 1;
  }
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
}).finally(() => prisma.$disconnect());
