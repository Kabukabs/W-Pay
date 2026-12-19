import assert from "node:assert/strict";
import crypto from "node:crypto";
import { createRequire } from "node:module";
import test from "node:test";

const require = createRequire(import.meta.url);
// Ensure @stellar/stellar-sdk resolves from apps/api/node_modules when run via pnpm test:scripts.
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const Module = require("node:module");
const apiNodeModules = path.resolve(process.cwd(), "apps/api/node_modules");
if (!process.env.NODE_PATH?.includes(apiNodeModules)) {
  process.env.NODE_PATH = process.env.NODE_PATH
    ? `${apiNodeModules}${path.delimiter}${process.env.NODE_PATH}`
    : apiNodeModules;
  Module._initPaths();
}

const { Networks } = require("@stellar/stellar-sdk");
const {
  verifyNetworkIdentity,
  verifyDeployments,
} = require("../verify-testnet-deployments.cjs");

const baseRecord = {
  network: "testnet",
  rpcUrl: "https://soroban-testnet.stellar.org",
  deployedAt: "2026-01-01T00:00:00.000Z",
  deployer: "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF",
  contracts: {
    paymentRouter: {
      contractId: "CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAD2KM",
      wasmSha256: "0".repeat(64),
      uploadTxHash: "a".repeat(64),
      createTxHash: "b".repeat(64),
    },
  },
};

function makeFetch({ horizonPassphrase, horizonStatus = 200, throwHorizon = false }) {
  return async (url) => {
    if (url.endsWith("/")) {
      if (throwHorizon) throw new Error("horizon unreachable");
      return {
        ok: horizonStatus >= 200 && horizonStatus < 300,
        status: horizonStatus,
        json: async () => ({ network_passphrase: horizonPassphrase }),
      };
    }
    return {
      ok: true,
      status: 200,
      json: async () => ({ successful: true, ledger: 123 }),
    };
  };
}

test("verifyNetworkIdentity succeeds when RPC and Horizon match expected testnet passphrase", async () => {
  const res = await verifyNetworkIdentity({
    recordedNetwork: "testnet",
    rpcUrl: "https://soroban-testnet.stellar.org",
    horizonUrl: "https://horizon-testnet.stellar.org",
    server: { getNetwork: async () => ({ passphrase: Networks.TESTNET }) },
    fetchImpl: makeFetch({ horizonPassphrase: Networks.TESTNET }),
  });

  assert.equal(res.ok, true);
  assert.equal(res.rpcMatches, true);
  assert.equal(res.horizonMatches, true);
  assert.equal(res.endpointsAgree, true);
  assert.equal(res.expectedPassphrase, Networks.TESTNET);
});

test("verifyDeployments fails closed when RPC reports wrong network passphrase (e.g. mainnet)", async () => {
  let ledgerEntriesCalled = false;
  const result = await verifyDeployments({
    record: baseRecord,
    rpcUrl: "https://mainnet.example.invalid",
    horizonUrl: "https://horizon-testnet.stellar.org",
    server: {
      getNetwork: async () => ({ passphrase: Networks.PUBLIC }),
      getLatestLedger: async () => ({ sequence: 999 }),
      getLedgerEntries: async () => {
        ledgerEntriesCalled = true;
        return { entries: [] };
      },
    },
    fetchImpl: makeFetch({ horizonPassphrase: Networks.TESTNET }),
    log: () => {},
  });

  assert.equal(result.ok, false);
  assert.equal(result.network, null);
  assert.equal(result.contractsChecked, 0);
  assert.equal(ledgerEntriesCalled, false);
  assert.equal(result.networkIdentity.rpcMatches, false);
  assert.equal(result.networkIdentity.endpointsAgree, false);
});

test("verifyDeployments fails closed when RPC and Horizon disagree", async () => {
  const result = await verifyDeployments({
    record: baseRecord,
    rpcUrl: "https://soroban-testnet.stellar.org",
    horizonUrl: "https://horizon-pubnet.example.invalid",
    server: {
      getNetwork: async () => ({ passphrase: Networks.TESTNET }),
      getLatestLedger: async () => ({ sequence: 999 }),
    },
    fetchImpl: makeFetch({ horizonPassphrase: Networks.PUBLIC }),
    log: () => {},
  });

  assert.equal(result.ok, false);
  assert.equal(result.networkIdentity.rpcMatches, true);
  assert.equal(result.networkIdentity.horizonMatches, false);
  assert.equal(result.networkIdentity.endpointsAgree, false);
});

test("verifyDeployments rejects unknown recorded networks", async () => {
  const result = await verifyDeployments({
    record: { ...baseRecord, network: "customnet" },
    rpcUrl: "https://soroban-testnet.stellar.org",
    horizonUrl: "https://horizon-testnet.stellar.org",
    server: { getNetwork: async () => ({ passphrase: Networks.TESTNET }) },
    fetchImpl: makeFetch({ horizonPassphrase: Networks.TESTNET }),
    log: () => {},
  });

  assert.equal(result.ok, false);
  assert.match(result.networkIdentity.errors[0], /unsupported or unknown recorded network/i);
});

test("verifyDeployments fails closed when RPC or Horizon endpoint is unreachable", async () => {
  const result = await verifyDeployments({
    record: baseRecord,
    rpcUrl: "https://unreachable-rpc.invalid",
    horizonUrl: "https://unreachable-horizon.invalid",
    server: {
      getNetwork: async () => {
        throw new Error("ECONNREFUSED");
      },
    },
    fetchImpl: makeFetch({ horizonPassphrase: Networks.TESTNET, throwHorizon: true }),
    log: () => {},
  });

  assert.equal(result.ok, false);
  assert.equal(result.failures, 2);
  assert.equal(result.contractsChecked, 0);
});

function fakeInstanceEntry(hashHex) {
  return {
    val: {
      contractData: () => ({
        val: () => ({
          instance: () => ({
            executable: () => ({
              switch: () => ({ name: "contractExecutableWasm" }),
              wasmHash: () => Buffer.from(hashHex, "hex"),
            }),
          }),
        }),
      }),
    },
  };
}

test("verifyDeployments --wasm-dir fails closed when the built source differs from the record", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "wpay-verify-test-"));
  try {
    const artifact = path.join(dir, "wpay_payment_router.wasm");
    fs.writeFileSync(artifact, Buffer.from("built-from-current-source"));
    const builtHash = crypto.createHash("sha256").update(fs.readFileSync(artifact)).digest("hex");
    const onChainHash = "0".repeat(64);
    const result = await verifyDeployments({
      record: { ...baseRecord, contracts: { paymentRouter: { ...baseRecord.contracts.paymentRouter } } },
      rpcUrl: "https://soroban-testnet.stellar.org",
      horizonUrl: "https://horizon-testnet.stellar.org",
      server: {
        getNetwork: async () => ({ passphrase: Networks.TESTNET }),
        getLatestLedger: async () => ({ sequence: 999 }),
        getLedgerEntries: async () => ({ entries: [fakeInstanceEntry(onChainHash)] }),
      },
      fetchImpl: makeFetch({ horizonPassphrase: Networks.TESTNET }),
      wasmDir: dir,
      log: () => {},
    });

    assert.equal(result.ok, false);
    assert.equal(result.contracts[0].builtWasmSha256, builtHash);
    assert.ok(
      result.contracts[0].problems.some((problem) => /built source differs from deployment/.test(problem)),
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("verifyDeployments --wasm-dir passes when the on-chain hash matches the built artifact", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "wpay-verify-test-"));
  try {
    const artifact = path.join(dir, "wpay_payment_router.wasm");
    fs.writeFileSync(artifact, Buffer.from("built-from-current-source"));
    const builtHash = crypto.createHash("sha256").update(fs.readFileSync(artifact)).digest("hex");
    const record = {
      ...baseRecord,
      contracts: {
        paymentRouter: {
          ...baseRecord.contracts.paymentRouter,
          wasmSha256: builtHash,
        },
      },
    };
    const result = await verifyDeployments({
      record,
      rpcUrl: "https://soroban-testnet.stellar.org",
      horizonUrl: "https://horizon-testnet.stellar.org",
      server: {
        getNetwork: async () => ({ passphrase: Networks.TESTNET }),
        getLatestLedger: async () => ({ sequence: 999 }),
        getLedgerEntries: async () => ({ entries: [fakeInstanceEntry(builtHash)] }),
      },
      fetchImpl: makeFetch({ horizonPassphrase: Networks.TESTNET }),
      wasmDir: dir,
      log: () => {},
    });

    assert.equal(result.ok, true);
    assert.equal(result.contracts[0].builtWasmSha256, builtHash);
    assert.deepEqual(result.contracts[0].problems, []);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
