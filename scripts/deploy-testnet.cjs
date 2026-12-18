#!/usr/bin/env node
/**
 * Deploys the compiled Soroban contracts to Stellar Testnet and writes the
 * verified contract ids / transaction hashes to deployments/testnet.json.
 *
 * Credentials: SOROBAN_SOURCE_SECRET from the environment or .env.testnet.local
 * (git-ignored). When absent, a throwaway keypair is generated and funded with
 * Friendbot; its secret is written to .env.testnet.local only.
 *
 * Nothing is recorded unless the RPC reports SUCCESS and returns the contract
 * address. Re-running with the same file resumes: already recorded contracts
 * are verified against the network and skipped.
 */
"use strict";

const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const { execFileSync } = require("node:child_process");
const {
  Address,
  BASE_FEE,
  Keypair,
  Networks,
  Operation,
  TransactionBuilder,
  rpc,
  scValToNative,
} = require("@stellar/stellar-sdk");

const ROOT = path.resolve(__dirname, "..");
function arg(name, argv = process.argv) {
  const index = argv.indexOf(name);
  return index === -1 ? undefined : argv[index + 1];
}
const WASM_DIR = path.resolve(
  ROOT,
  arg("--wasm-dir") ??
    process.env.WASM_DIR ??
    "packages/contracts/target/wasm32v1-none/release",
);
const OUT_FILE = path.resolve(ROOT, process.env.DEPLOYMENTS_FILE ?? "deployments/testnet.json");
const SECRET_FILE = path.resolve(ROOT, process.env.SECRET_FILE ?? ".env.testnet.local");
const RPC_URL = process.env.STELLAR_RPC_URL ?? "https://soroban-testnet.stellar.org";
const FRIENDBOT = "https://friendbot.stellar.org";
const NETWORK_PASSPHRASE = Networks.TESTNET;

const CONTRACTS = [
  ["paymentRouter", "wpay_payment_router"],
  ["invoiceManager", "wpay_invoice_manager"],
  ["escrowManager", "wpay_escrow_manager"],
  ["refundManager", "wpay_refund_manager"],
  ["subscriptionManager", "wpay_subscription_manager"],
  ["settlementManager", "wpay_settlement_manager"],
  ["merchantRegistry", "wpay_merchant_registry"],
  ["treasuryVault", "wpay_treasury_vault"],
  ["feeManager", "wpay_fee_manager"],
  ["configurationManager", "wpay_configuration_manager"],
  ["emergencyPause", "wpay_emergency_pause"],
  ["roleManager", "wpay_role_manager"],
  ["upgradeManager", "wpay_upgrade_manager"],
  ["priceOracle", "wpay_price_oracle"],
  ["governance", "wpay_governance"],
  ["impactNft", "wpay_impact_nft"],
];

const ONLY = (process.env.CONTRACTS ?? "")
  .split(",")
  .map((name) => name.trim())
  .filter(Boolean);
const TARGETS = ONLY.length
  ? CONTRACTS.filter(([name]) => ONLY.includes(name))
  : CONTRACTS;
if (ONLY.length && TARGETS.length !== ONLY.length) {
  throw new Error(`unknown CONTRACTS entry: ${ONLY.join(",")}`);
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function isContractNotFoundError(error) {
  if (!error || typeof error !== "object") return false;
  return (
    error.code === 404 &&
    typeof error.message === "string" &&
    error.message.includes("Could not obtain contract instance")
  );
}

function describeRpcError(error) {
  if (error instanceof Error) return error.message;
  if (error && typeof error === "object") {
    const parts = [];
    if ("code" in error && error.code !== undefined) parts.push(`code=${String(error.code)}`);
    if ("status" in error && error.status !== undefined) parts.push(`status=${String(error.status)}`);
    if ("message" in error && error.message !== undefined) parts.push(String(error.message));
    if (parts.length > 0) return parts.join(" ");
    try {
      return JSON.stringify(error);
    } catch {
      return String(error);
    }
  }
  return String(error);
}

async function lookupContractInstance(
  server,
  contractId,
  { maxAttempts = 2, retryDelayMs = 500, sleepImpl = sleep } = {},
) {
  let lastError;
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      const instance = await server.getContractInstance(contractId);
      return { status: "found", instance };
    } catch (error) {
      if (isContractNotFoundError(error)) {
        return { status: "not_found" };
      }
      lastError = error;
      if (attempt < maxAttempts && retryDelayMs > 0) {
        await sleepImpl(retryDelayMs);
      }
    }
  }
  throw lastError;
}

function commandOutput(command, args) {
  try {
    return execFileSync(command, args, {
      cwd: ROOT,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
  } catch {
    return null;
  }
}

function loadSecret() {
  if (process.env.SOROBAN_SOURCE_SECRET) return process.env.SOROBAN_SOURCE_SECRET.trim();
  if (fs.existsSync(SECRET_FILE)) {
    const match = fs.readFileSync(SECRET_FILE, "utf8").match(/^SOROBAN_SOURCE_SECRET=(S[A-Z0-9]+)$/m);
    if (match) return match[1];
  }
  return null;
}

async function fundWithFriendbot(address) {
  const response = await fetch(`${FRIENDBOT}/?addr=${encodeURIComponent(address)}`);
  if (!response.ok && response.status !== 400) {
    throw new Error(`friendbot failed: HTTP ${response.status}`);
  }
  for (let attempt = 0; attempt < 10; attempt += 1) {
    try {
      const account = await server.getAccount(address);
      if (account) return;
    } catch {
      // not funded yet
    }
    await sleep(1500);
  }
  throw new Error("account was not funded by friendbot");
}

const server = new rpc.Server(RPC_URL);

async function submit(operation, label) {
  const account = await server.getAccount(keypair.publicKey());
  const transaction = new TransactionBuilder(account, {
    fee: BASE_FEE,
    networkPassphrase: NETWORK_PASSPHRASE,
  })
    .addOperation(operation)
    .setTimeout(180)
    .build();
  const prepared = await server.prepareTransaction(transaction);
  prepared.sign(keypair);
  const sent = await server.sendTransaction(prepared);
  if (sent.status === "ERROR") {
    throw new Error(`${label}: submission rejected (${JSON.stringify(sent.errorResult ?? {})})`);
  }
  let outcome;
  for (let attempt = 0; attempt < 40; attempt += 1) {
    await sleep(1500);
    outcome = await server.getTransaction(sent.hash);
    if (outcome.status !== "NOT_FOUND") break;
  }
  if (!outcome || outcome.status !== "SUCCESS") {
    throw new Error(`${label}: transaction ${sent.hash} ended as ${outcome?.status ?? "UNKNOWN"}`);
  }
  return {
    hash: sent.hash,
    returnValue: outcome.returnValue ? scValToNative(outcome.returnValue) : undefined,
  };
}

let keypair;

async function deployContracts({
  server: rpcServer,
  keypair: deployerKeypair,
  targets = TARGETS,
  wasmDir = WASM_DIR,
  outFile = OUT_FILE,
  existing,
  lookupRetries = 2,
  retryDelayMs = 500,
  sleepImpl = sleep,
  submitFn = submit,
  log = console.log,
  warn = console.warn,
}) {
  for (const [name, crate] of targets) {
    const wasmPath = path.join(wasmDir, `${crate}.wasm`);
    if (!fs.existsSync(wasmPath)) throw new Error(`missing wasm: ${wasmPath}`);
    const wasm = fs.readFileSync(wasmPath);
    const wasmSha256 = crypto.createHash("sha256").update(wasm).digest("hex");
    const previous = existing.contracts[name];
    if (previous?.contractId) {
      let lookup;
      try {
        lookup = await lookupContractInstance(rpcServer, previous.contractId, {
          maxAttempts: lookupRetries,
          retryDelayMs,
          sleepImpl,
        });
      } catch (error) {
        throw new Error(
          `${name}: failed to verify existing contract ${previous.contractId} via RPC ` +
            `(${describeRpcError(error)}). Aborting without modifying ${path.relative(ROOT, outFile)}; ` +
            `retry once the RPC endpoint is healthy.`,
        );
      }

      if (lookup.status === "found") {
        const executable = lookup.instance.executable();
        if (executable.switch().name !== "contractExecutableWasm") {
          throw new Error(
            `${name}: ${previous.contractId} exists but is not a WASM contract ` +
              `(${executable.switch().name}); refusing to treat it as deployed`,
          );
        }
        const onChainSha256 = Buffer.from(executable.wasmHash()).toString("hex");
        if (onChainSha256 !== wasmSha256) {
          // The local build differs from the deployed instance. Skipping here
          // would let a stale contract be reported as current, so fail closed.
          // Redeploying creates a new contract id: use a new DEPLOYMENTS_FILE so
          // the existing record and its transaction history are preserved, then
          // update the contract ids and re-verify.
          throw new Error(
            `${name}: existing contract ${previous.contractId} runs wasm ` +
              `${onChainSha256}, but the local build is ${wasmSha256}. ` +
              `Refusing to skip a changed contract. Redeploy with a new ` +
              `DEPLOYMENTS_FILE to preserve this record.`,
          );
        }
        log(
          `== ${name}: already deployed ${previous.contractId} (wasm hash matches), skipping`,
        );
        continue;
      }

      // Only a definitive 404 (contract not found on-chain) reaches here.
      // Archive the prior record before deploying a replacement so its
      // contractId and transaction hashes are never silently lost.
      existing.archivedContracts = existing.archivedContracts ?? [];
      existing.archivedContracts.push({
        name,
        ...previous,
        archivedAt: new Date().toISOString(),
        reason: "not_found_on_chain",
      });
      warn(
        `== ${name}: recorded contract ${previous.contractId} was not found on-chain; ` +
          `archiving prior record and deploying a replacement`,
      );
    }

    log(`== ${name}: uploading ${crate}.wasm (${wasmSha256})`);
    const upload = await submitFn(Operation.uploadContractWasm({ wasm }), `${name}.upload`);
    const create = await submitFn(
      Operation.createCustomContract({
        address: new Address(deployerKeypair.publicKey()),
        wasmHash: Buffer.from(wasmSha256, "hex"),
        salt: crypto.randomBytes(32),
      }),
      `${name}.create`,
    );
    const contractId = typeof create.returnValue === "string" ? create.returnValue : null;
    if (!contractId || !contractId.startsWith("C")) {
      throw new Error(`${name}: create transaction ${create.hash} returned no contract id`);
    }
    existing.contracts[name] = {
      contractId,
      wasmSha256,
      uploadTxHash: upload.hash,
      createTxHash: create.hash,
      deployedAt: new Date().toISOString(),
    };
    fs.mkdirSync(path.dirname(outFile), { recursive: true });
    fs.writeFileSync(outFile, `${JSON.stringify(existing, null, 2)}\n`);
    log(`   contract ${contractId} (deploy tx ${create.hash})`);
  }
}

async function main() {
  const secret = loadSecret();
  if (secret) {
    keypair = Keypair.fromSecret(secret);
    console.log(`deployer: ${keypair.publicKey()} (existing secret)`);
    await fundWithFriendbot(keypair.publicKey()).catch(() => {});
  } else {
    keypair = Keypair.random();
    console.log(`deployer: ${keypair.publicKey()} (new throwaway key)`);
    await fundWithFriendbot(keypair.publicKey());
    fs.writeFileSync(SECRET_FILE, `SOROBAN_SOURCE_SECRET=${keypair.secret()}\n`, { mode: 0o600 });
    console.log(`secret saved to ${path.relative(ROOT, SECRET_FILE)} (git-ignored)`);
  }

  const existing = fs.existsSync(OUT_FILE)
    ? JSON.parse(fs.readFileSync(OUT_FILE, "utf8"))
    : { network: "testnet", rpcUrl: RPC_URL, deployedAt: null, deployer: null, contracts: {} };
  existing.network = "testnet";
  existing.rpcUrl = RPC_URL;
  existing.deployer = keypair.publicKey();
  existing.deployedAt = existing.deployedAt ?? new Date().toISOString();
  existing.contracts = existing.contracts ?? {};
  existing.toolchain = existing.toolchain ?? {
    target: "wasm32v1-none",
    rustc: commandOutput("rustc", ["--version"]),
    cargo: commandOutput("cargo", ["--version"]),
  };
  existing.sourceCommit = existing.sourceCommit ?? commandOutput("git", ["rev-parse", "HEAD"]);

  await deployContracts({
    server,
    keypair,
    targets: TARGETS,
    wasmDir: WASM_DIR,
    outFile: OUT_FILE,
    existing,
  });

  const count = TARGETS.filter(([name]) => existing.contracts[name]?.contractId).length;
  console.log(`\n${count}/${TARGETS.length} selected contracts deployed on testnet.`);
  console.log(`recorded in ${path.relative(ROOT, OUT_FILE)}`);
}

if (require.main === module) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  });
}

module.exports = {
  CONTRACTS,
  isContractNotFoundError,
  describeRpcError,
  lookupContractInstance,
  deployContracts,
};
