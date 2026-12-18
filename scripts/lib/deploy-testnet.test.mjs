import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import test from "node:test";

const require = createRequire(import.meta.url);
const Module = require("node:module");
const apiNodeModules = path.resolve(process.cwd(), "apps/api/node_modules");
if (!process.env.NODE_PATH?.includes(apiNodeModules)) {
  process.env.NODE_PATH = process.env.NODE_PATH
    ? `${apiNodeModules}${path.delimiter}${process.env.NODE_PATH}`
    : apiNodeModules;
  Module._initPaths();
}

const { Keypair } = require("@stellar/stellar-sdk");
const {
  isContractNotFoundError,
  deployContracts,
} = require("../deploy-testnet.cjs");

function makeTempFixtures() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "wpay-deploy-test-"));
  const wasmDir = path.join(dir, "wasm");
  fs.mkdirSync(wasmDir, { recursive: true });
  const wasmA = Buffer.from("fake-wasm-router");
  const wasmB = Buffer.from("fake-wasm-invoice");
  fs.writeFileSync(path.join(wasmDir, "wpay_payment_router.wasm"), wasmA);
  fs.writeFileSync(path.join(wasmDir, "wpay_invoice_manager.wasm"), wasmB);
  const shaA = crypto.createHash("sha256").update(wasmA).digest("hex");
  const shaB = crypto.createHash("sha256").update(wasmB).digest("hex");
  const outFile = path.join(dir, "testnet.json");
  return { dir, wasmDir, outFile, shaA, shaB };
}

function fakeInstance(shaHex, kind = "contractExecutableWasm") {
  return {
    executable: () => ({
      switch: () => ({ name: kind }),
      wasmHash: () => Buffer.from(shaHex, "hex"),
    }),
  };
}

test("isContractNotFoundError only matches Soroban SDK 404 not-found rejections", () => {
  assert.equal(
    isContractNotFoundError({ code: 404, message: "Could not obtain contract instance from server" }),
    true,
  );
  assert.equal(isContractNotFoundError(new Error("ECONNRESET")), false);
  assert.equal(isContractNotFoundError({ code: 503, message: "Service Unavailable" }), false);
  assert.equal(isContractNotFoundError(null), false);
});

test("skips already-deployed contract when WASM hash matches", async () => {
  const { dir, wasmDir, outFile, shaA } = makeTempFixtures();
  try {
    const existing = {
      network: "testnet",
      contracts: {
        paymentRouter: {
          contractId: "CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAD2KM",
          wasmSha256: shaA,
          uploadTxHash: "u1",
          createTxHash: "c1",
        },
      },
    };
    const originalJson = `${JSON.stringify(existing, null, 2)}\n`;
    fs.writeFileSync(outFile, originalJson);

    let submitCalls = 0;
    await deployContracts({
      server: { getContractInstance: async () => fakeInstance(shaA) },
      keypair: Keypair.random(),
      targets: [["paymentRouter", "wpay_payment_router"]],
      wasmDir,
      outFile,
      existing,
      submitFn: async () => {
        submitCalls += 1;
        return { hash: "tx", returnValue: "CNEW" };
      },
      log: () => {},
      warn: () => {},
    });

    assert.equal(submitCalls, 0);
    assert.equal(fs.readFileSync(outFile, "utf8"), originalJson);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("archives prior record and deploys when RPC returns definitive 404 not-found", async () => {
  const { dir, wasmDir, outFile, shaA } = makeTempFixtures();
  try {
    const priorId = "CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAD2KM";
    const existing = {
      network: "testnet",
      contracts: {
        paymentRouter: {
          contractId: priorId,
          wasmSha256: shaA,
          uploadTxHash: "u_old",
          createTxHash: "c_old",
          deployedAt: "2026-01-01T00:00:00.000Z",
        },
      },
    };
    fs.writeFileSync(outFile, `${JSON.stringify(existing, null, 2)}\n`);

    const warnings = [];
    const newId = "CBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB2KM";
    let step = 0;
    await deployContracts({
      server: {
        getContractInstance: async () => {
          throw { code: 404, message: "Could not obtain contract instance from server" };
        },
      },
      keypair: Keypair.random(),
      targets: [["paymentRouter", "wpay_payment_router"]],
      wasmDir,
      outFile,
      existing,
      submitFn: async () => {
        step += 1;
        return step === 1
          ? { hash: "u_new" }
          : { hash: "c_new", returnValue: newId };
      },
      log: () => {},
      warn: (msg) => warnings.push(msg),
    });

    const written = JSON.parse(fs.readFileSync(outFile, "utf8"));
    assert.equal(written.contracts.paymentRouter.contractId, newId);
    assert.equal(written.archivedContracts.length, 1);
    assert.equal(written.archivedContracts[0].name, "paymentRouter");
    assert.equal(written.archivedContracts[0].contractId, priorId);
    assert.equal(written.archivedContracts[0].createTxHash, "c_old");
    assert.equal(warnings.length, 1);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("aborts without modifying deployment file on transient RPC lookup error", async () => {
  const { dir, wasmDir, outFile, shaA } = makeTempFixtures();
  try {
    const priorId = "CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAD2KM";
    const existing = {
      network: "testnet",
      contracts: {
        paymentRouter: {
          contractId: priorId,
          wasmSha256: shaA,
          uploadTxHash: "u_old",
          createTxHash: "c_old",
        },
      },
    };
    const originalBytes = Buffer.from(`${JSON.stringify(existing, null, 2)}\n`);
    fs.writeFileSync(outFile, originalBytes);

    let submitCalls = 0;
    let lookupCalls = 0;
    await assert.rejects(
      () =>
        deployContracts({
          server: {
            getContractInstance: async () => {
              lookupCalls += 1;
              throw new Error("503 Service Unavailable");
            },
          },
          keypair: Keypair.random(),
          targets: [["paymentRouter", "wpay_payment_router"]],
          wasmDir,
          outFile,
          existing,
          lookupRetries: 2,
          retryDelayMs: 0,
          submitFn: async () => {
            submitCalls += 1;
            return { hash: "tx", returnValue: "CNEW" };
          },
          log: () => {},
          warn: () => {},
        }),
      (err) => {
        assert.match(err.message, /paymentRouter/);
        assert.match(err.message, new RegExp(priorId));
        assert.match(err.message, /503 Service Unavailable/);
        return true;
      },
    );

    assert.equal(lookupCalls, 2);
    assert.equal(submitCalls, 0);
    assert.deepEqual(fs.readFileSync(outFile), originalBytes);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("aborts on WASM hash mismatch without overwriting deployment file", async () => {
  const { dir, wasmDir, outFile, shaA } = makeTempFixtures();
  try {
    const existing = {
      network: "testnet",
      contracts: {
        paymentRouter: {
          contractId: "CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAD2KM",
          wasmSha256: shaA,
        },
      },
    };
    const originalBytes = Buffer.from(`${JSON.stringify(existing, null, 2)}\n`);
    fs.writeFileSync(outFile, originalBytes);

    await assert.rejects(
      () =>
        deployContracts({
          server: { getContractInstance: async () => fakeInstance("f".repeat(64)) },
          keypair: Keypair.random(),
          targets: [["paymentRouter", "wpay_payment_router"]],
          wasmDir,
          outFile,
          existing,
          log: () => {},
          warn: () => {},
        }),
      /Refusing to skip a changed contract/,
    );

    assert.deepEqual(fs.readFileSync(outFile), originalBytes);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("multi-contract run preserves earlier records when a later contract hits a transient error", async () => {
  const { dir, wasmDir, outFile, shaA, shaB } = makeTempFixtures();
  try {
    const routerId = "CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAD2KM";
    const invoiceId = "CBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB2KM";
    const existing = {
      network: "testnet",
      contracts: {
        paymentRouter: { contractId: routerId, wasmSha256: shaA },
        invoiceManager: { contractId: invoiceId, wasmSha256: shaB, createTxHash: "keep-me" },
      },
    };
    const originalBytes = Buffer.from(`${JSON.stringify(existing, null, 2)}\n`);
    fs.writeFileSync(outFile, originalBytes);

    await assert.rejects(
      () =>
        deployContracts({
          server: {
            getContractInstance: async (id) => {
              if (id === routerId) return fakeInstance(shaA);
              throw new Error("ETIMEDOUT");
            },
          },
          keypair: Keypair.random(),
          targets: [
            ["paymentRouter", "wpay_payment_router"],
            ["invoiceManager", "wpay_invoice_manager"],
          ],
          wasmDir,
          outFile,
          existing,
          lookupRetries: 1,
          retryDelayMs: 0,
          log: () => {},
          warn: () => {},
        }),
      /invoiceManager.*ETIMEDOUT/,
    );

    assert.deepEqual(fs.readFileSync(outFile), originalBytes);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
