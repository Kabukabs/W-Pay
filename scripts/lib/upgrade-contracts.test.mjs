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

const { Keypair, scValToNative } = require("@stellar/stellar-sdk");
const {
  contractArtifactName,
  parseUpgradeArgs,
  resolveTarget,
  resolveWasm,
  stringifyJson,
  runUpgradeCommand,
} = require("../upgrade-contracts.cjs");

const TARGET_ID = "CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAD2KM";
const MANAGER_ID = "CCFL5PAAOEMPLBM36AJZUU5XTJDP6ZVVCWVUJJ7MP426DRSIYAF3UGRZ";

function deployments() {
  return {
    network: "testnet",
    contracts: {
      upgradeManager: { contractId: MANAGER_ID },
      paymentRouter: { contractId: TARGET_ID },
    },
  };
}

function fakeDeps() {
  const calls = [];
  return {
    calls,
    invoke: async (contractId, method, args, label) => {
      calls.push({ contractId, method, args, label });
      return {
        hash: `tx-${method}`,
        returnValue: method === "propose" ? 2_000 : "a".repeat(64),
      };
    },
    uploadWasm: async (wasm, hash) => {
      calls.push({ uploadWasm: true, wasm, hash });
      return { hash: "tx-upload" };
    },
    read: async (contractId, method, args) => {
      calls.push({ read: true, contractId, method, args });
      if (method === "pending") return { target: TARGET_ID, executable_at: 2_000 };
      if (method === "approved") return "a".repeat(64);
      if (method === "upgrade_manager") return MANAGER_ID;
      return null;
    },
  };
}

test("parses upgrade commands and rejects incomplete invocations", () => {
  assert.deepEqual(parseUpgradeArgs(["link", "paymentRouter"]), {
    command: "link",
    contract: "paymentRouter",
    artifact: undefined,
    deploymentsFile: path.resolve("deployments/testnet.json"),
  });
  assert.equal(parseUpgradeArgs(["propose", "paymentRouter", "a".repeat(64)]).artifact, "a".repeat(64));
  assert.throws(() => parseUpgradeArgs(["bogus", "paymentRouter"]), /unknown command/);
  assert.throws(() => parseUpgradeArgs(["execute"]), /requires a contract/);
  assert.throws(() => parseUpgradeArgs(["propose", "paymentRouter"]), /requires a wasm path/);
  assert.throws(
    () => parseUpgradeArgs(["execute", "paymentRouter", "extra", "more"]),
    /unexpected argument/,
  );
});

test("resolves contract ids and wasm hashes", () => {
  assert.equal(contractArtifactName("paymentRouter"), "wpay_payment_router");
  assert.equal(resolveTarget(deployments(), "paymentRouter").contractId, TARGET_ID);
  assert.equal(resolveTarget(deployments(), "upgradeManager").isManager, true);
  assert.throws(() => resolveTarget(deployments(), "unknown"), /no contractId for unknown/);
  assert.throws(
    () => resolveTarget({ contracts: {} }, "paymentRouter"),
    /no contractId for paymentRouter/,
  );

  const hash = "AB".repeat(32);
  assert.equal(resolveWasm(hash).hash, hash.toLowerCase());
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "wpay-upgrade-"));
  try {
    const file = path.join(dir, "router.wasm");
    fs.writeFileSync(file, "fake-wasm");
    const expected = crypto.createHash("sha256").update("fake-wasm").digest("hex");
    const resolved = resolveWasm(file, dir);
    assert.equal(resolved.hash, expected);
    assert.ok(resolved.wasmPath);
    assert.throws(() => resolveWasm("missing.wasm", dir), /wasm file not found/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("link points a target contract at the deployed UpgradeManager", async () => {
  const signer = Keypair.random().publicKey();
  const deps = fakeDeps();
  const result = await runUpgradeCommand({
    command: "link",
    contract: "paymentRouter",
    deployments: deployments(),
    signerAddress: signer,
    deps,
  });
  assert.equal(result.txHash, "tx-set_upgrade_manager");
  assert.equal(deps.calls.length, 1);
  assert.equal(deps.calls[0].contractId, TARGET_ID);
  assert.equal(deps.calls[0].method, "set_upgrade_manager");
  assert.equal(scValToNative(deps.calls[0].args[1]), MANAGER_ID);
  await assert.rejects(
    () =>
      runUpgradeCommand({
        command: "link",
        contract: "upgradeManager",
        deployments: deployments(),
        signerAddress: signer,
        deps: fakeDeps(),
      }),
    /do not use set_upgrade_manager/,
  );
});

test("propose uploads a wasm path and submits a target-bound proposal", async () => {
  const signer = Keypair.random().publicKey();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "wpay-upgrade-"));
  try {
    const file = path.join(dir, "router.wasm");
    fs.writeFileSync(file, "fake-wasm");
    const deps = fakeDeps();
    const result = await runUpgradeCommand({
      command: "propose",
      contract: "paymentRouter",
      artifact: file,
      deployments: deployments(),
      signerAddress: signer,
      deps,
      root: dir,
    });
    const expected = crypto.createHash("sha256").update("fake-wasm").digest("hex");
    assert.equal(result.wasmHash, expected);
    assert.equal(result.uploadTxHash, "tx-upload");
    assert.equal(result.executableAt, 2_000);
    assert.equal(deps.calls[0].uploadWasm, true);
    const call = deps.calls[1];
    assert.equal(call.contractId, MANAGER_ID);
    assert.equal(call.method, "propose");
    assert.equal(scValToNative(call.args[1]), TARGET_ID);
    assert.equal(Buffer.from(scValToNative(call.args[2])).toString("hex"), expected);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("propose with a hash skips upload and rejects invalid hashes", async () => {
  const signer = Keypair.random().publicKey();
  const deps = fakeDeps();
  const hash = "b".repeat(64);
  await runUpgradeCommand({
    command: "propose",
    contract: "paymentRouter",
    artifact: hash,
    deployments: deployments(),
    signerAddress: signer,
    deps,
  });
  assert.equal(deps.calls.length, 1);
  assert.equal(deps.calls[0].method, "propose");
  await assert.rejects(
    () =>
      runUpgradeCommand({
        command: "propose",
        contract: "paymentRouter",
        artifact: "not-a-hash-or-path",
        deployments: deployments(),
        signerAddress: signer,
        deps,
      }),
    /wasm file not found/,
  );
});

test("execute, apply, cancel and status use the approved target flow", async () => {
  const signer = Keypair.random().publicKey();
  const hash = "c".repeat(64);

  const executeDeps = fakeDeps();
  const executed = await runUpgradeCommand({
    command: "execute",
    contract: "paymentRouter",
    deployments: deployments(),
    signerAddress: signer,
    deps: executeDeps,
  });
  assert.equal(executed.txHash, "tx-execute");
  assert.equal(executeDeps.calls[0].method, "execute");
  assert.equal(scValToNative(executeDeps.calls[0].args[1]), TARGET_ID);

  const applyDeps = fakeDeps();
  await runUpgradeCommand({
    command: "apply",
    contract: "paymentRouter",
    artifact: hash,
    deployments: deployments(),
    signerAddress: signer,
    deps: applyDeps,
  });
  assert.equal(applyDeps.calls[0].contractId, TARGET_ID);
  assert.equal(applyDeps.calls[0].method, "upgrade");
  assert.equal(Buffer.from(scValToNative(applyDeps.calls[0].args[1])).toString("hex"), hash);

  const selfDeps = fakeDeps();
  await runUpgradeCommand({
    command: "apply",
    contract: "upgradeManager",
    artifact: hash,
    deployments: deployments(),
    signerAddress: signer,
    deps: selfDeps,
  });
  assert.equal(selfDeps.calls[0].contractId, MANAGER_ID);
  assert.equal(selfDeps.calls[0].method, "upgrade_self");

  const cancelDeps = fakeDeps();
  await runUpgradeCommand({
    command: "cancel",
    contract: "paymentRouter",
    deployments: deployments(),
    signerAddress: signer,
    deps: cancelDeps,
  });
  assert.equal(cancelDeps.calls[0].method, "cancel");

  const statusDeps = fakeDeps();
  const status = await runUpgradeCommand({
    command: "status",
    contract: "paymentRouter",
    deployments: deployments(),
    signerAddress: signer,
    deps: statusDeps,
  });
  assert.equal(status.upgradeManager, MANAGER_ID);
  assert.equal(status.approved, "a".repeat(64));
  assert.deepEqual(status.pending, { target: TARGET_ID, executable_at: 2_000 });
  assert.match(stringifyJson({ executableAt: 2_000n }), /"executableAt": "2000"/);
});
