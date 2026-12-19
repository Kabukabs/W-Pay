#!/usr/bin/env node
/**
 * Controlled, target-bound contract upgrades through UpgradeManager.
 *
 * Commands (against deployments/testnet.json and the deployed UpgradeManager):
 *   link <contract>                 target.set_upgrade_manager(admin, upgradeManager)
 *   propose <contract> <wasm|hash>  upload WASM (when given a path), then
 *                                   upgradeManager.propose(admin, target, hash)
 *   execute <contract>              upgradeManager.execute(admin, target) after the delay
 *   apply <contract> <wasm|hash>    target.upgrade(admin, hash) (or upgradeManager.upgrade_self)
 *   cancel <contract>               upgradeManager.cancel(admin, target)
 *   status <contract>               read pending/approved upgrade state
 *
 * The signer must be the admin of UpgradeManager and of the target contract.
 * Testnet only by default; for production use the multisig/offline signing
 * ceremony in docs/KEY_MANAGEMENT.md. Nothing is submitted for `status`.
 */
"use strict";

const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const {
  Address,
  BASE_FEE,
  Keypair,
  Networks,
  Operation,
  TransactionBuilder,
  rpc,
  scValToNative,
  xdr,
} = require("@stellar/stellar-sdk");

const ROOT = path.resolve(__dirname, "..");
const DEFAULT_DEPLOYMENTS = path.join(ROOT, "deployments/testnet.json");
const DEFAULT_SECRET_FILE = path.join(ROOT, ".env.testnet.local");

const COMMANDS = new Set(["link", "propose", "execute", "apply", "cancel", "status"]);
const WASM_HASH_PATTERN = /^[0-9a-f]{64}$/i;

function contractArtifactName(name) {
  return `wpay_${name.replace(/[A-Z]/g, (char) => `_${char.toLowerCase()}`)}`;
}

function resolveTarget(deployments, name) {
  if (!name) throw new Error("a contract name is required");
  if (!deployments?.contracts || typeof deployments.contracts !== "object") {
    throw new Error("deployment record has no contracts map");
  }
  const target = deployments.contracts[name]?.contractId;
  if (!target) throw new Error(`deployment record has no contractId for ${name}`);
  const manager = deployments.contracts.upgradeManager?.contractId;
  if (!manager) throw new Error("deployment record has no contractId for upgradeManager");
  return {
    name,
    contractId: target,
    upgradeManagerId: manager,
    isManager: name === "upgradeManager",
  };
}

function parseUpgradeArgs(argv) {
  const args = [...argv];
  const deploymentsFile = process.env.DEPLOYMENTS_FILE ?? DEFAULT_DEPLOYMENTS;
  const command = args.shift();
  if (!command || command === "--help" || command === "-h") {
    return { command: "help" };
  }
  if (!COMMANDS.has(command)) {
    throw new Error(`unknown command "${command}"; expected ${[...COMMANDS].join(", ")}`);
  }
  const contract = args.shift();
  if (!contract) throw new Error(`${command} requires a contract name`);
  const artifact = args.shift();
  if (args.length > 0) throw new Error(`unexpected argument: ${args[0]}`);
  if ((command === "propose" || command === "apply") && !artifact) {
    throw new Error(`${command} requires a wasm path or 64-character wasm hash`);
  }
  if (artifact && command !== "propose" && command !== "apply") {
    throw new Error(`${command} does not accept a wasm path or hash`);
  }
  return { command, contract, artifact, deploymentsFile };
}

/** Reads a wasm file or validates a 64-character hex hash. */
function resolveWasm(artifact, root = ROOT) {
  if (typeof artifact !== "string" || artifact.length === 0) {
    throw new Error("missing wasm path or hash");
  }
  if (WASM_HASH_PATTERN.test(artifact)) {
    return { hash: artifact.toLowerCase(), wasmPath: null, wasm: null };
  }
  const wasmPath = path.resolve(root, artifact);
  if (!fs.existsSync(wasmPath)) {
    throw new Error(`wasm file not found and not a 64-character hash: ${artifact}`);
  }
  const wasm = fs.readFileSync(wasmPath);
  const hash = crypto.createHash("sha256").update(wasm).digest("hex");
  return { hash, wasmPath, wasm };
}

function stringifyJson(value) {
  return JSON.stringify(
    value,
    (_, item) => (typeof item === "bigint" ? item.toString() : item),
    2,
  );
}

function scvAddress(address) {
  return new Address(address).toScVal();
}

function scvWasmHash(hash) {
  return xdr.ScVal.scvBytes(Buffer.from(hash, "hex"));
}

function loadSecret(secretFile = DEFAULT_SECRET_FILE) {
  if (process.env.UPGRADE_SOURCE_SECRET) return process.env.UPGRADE_SOURCE_SECRET.trim();
  if (process.env.SOROBAN_SOURCE_SECRET) return process.env.SOROBAN_SOURCE_SECRET.trim();
  if (fs.existsSync(secretFile)) {
    const match = fs.readFileSync(secretFile, "utf8").match(/^SOROBAN_SOURCE_SECRET=(S[A-Z0-9]+)$/m);
    if (match) return match[1];
  }
  return null;
}

/**
 * Executes one upgrade command against injected network callbacks. The
 * callbacks return `{ hash, returnValue }` for writes and the native decoded
 * value for reads, so the orchestration can be unit tested without RPC.
 */
async function runUpgradeCommand({
  command,
  contract,
  artifact,
  deployments,
  signerAddress,
  deps,
  log = () => {},
  root = ROOT,
}) {
  if (!signerAddress) throw new Error("a signer address is required");
  if (!deps || typeof deps.invoke !== "function") {
    throw new Error("network invoke callback is required");
  }
  const target = resolveTarget(deployments, contract);
  const caller = scvAddress(signerAddress);
  const targetArg = scvAddress(target.contractId);
  const managerArg = scvAddress(target.upgradeManagerId);

  if (command === "link") {
    if (target.isManager) {
      throw new Error("upgradeManager self-upgrades do not use set_upgrade_manager");
    }
    const result = await deps.invoke(
      target.contractId,
      "set_upgrade_manager",
      [caller, managerArg],
      `${contract}.set_upgrade_manager`,
    );
    log(`linked ${contract} (${target.contractId}) to UpgradeManager ${target.upgradeManagerId}`);
    return { command, contract, txHash: result.hash };
  }

  if (command === "propose") {
    const { hash, wasmPath, wasm } = resolveWasm(artifact, root);
    let uploadTxHash = null;
    if (wasmPath) {
      if (typeof deps.uploadWasm !== "function") {
        throw new Error("uploadWasm callback is required when proposing a wasm path");
      }
      const upload = await deps.uploadWasm(wasm, hash, wasmPath);
      uploadTxHash = upload.hash;
      log(`uploaded ${contractArtifactName(contract)}.wasm (${hash}) tx ${uploadTxHash}`);
    }
    const result = await deps.invoke(
      target.upgradeManagerId,
      "propose",
      [caller, targetArg, scvWasmHash(hash)],
      "UpgradeManager.propose",
    );
    log(
      `proposed ${hash} for ${contract} (${target.contractId}); ` +
        `executable_at=${result.returnValue ?? "unknown"}`,
    );
    return {
      command,
      contract,
      target: target.contractId,
      wasmHash: hash,
      uploadTxHash,
      txHash: result.hash,
      executableAt: result.returnValue,
    };
  }

  if (command === "execute") {
    const result = await deps.invoke(
      target.upgradeManagerId,
      "execute",
      [caller, targetArg],
      "UpgradeManager.execute",
    );
    log(`approved ${result.returnValue} for ${contract} (${target.contractId})`);
    return { command, contract, target: target.contractId, txHash: result.hash, wasmHash: result.returnValue };
  }

  if (command === "apply") {
    const { hash } = resolveWasm(artifact, root);
    let result;
    if (target.isManager) {
      result = await deps.invoke(
        target.upgradeManagerId,
        "upgrade_self",
        [caller],
        "UpgradeManager.upgrade_self",
      );
    } else {
      result = await deps.invoke(
        target.contractId,
        "upgrade",
        [caller, scvWasmHash(hash)],
        `${contract}.upgrade`,
      );
    }
    log(`applied ${hash} to ${contract} (${target.contractId}) tx ${result.hash}`);
    return { command, contract, target: target.contractId, wasmHash: hash, txHash: result.hash };
  }

  if (command === "cancel") {
    const result = await deps.invoke(
      target.upgradeManagerId,
      "cancel",
      [caller, targetArg],
      "UpgradeManager.cancel",
    );
    log(`cancelled pending/approved upgrade for ${contract} (${target.contractId}) tx ${result.hash}`);
    return { command, contract, target: target.contractId, txHash: result.hash };
  }

  if (command === "status") {
    if (typeof deps.read !== "function") throw new Error("read callback is required for status");
    const pending = await deps.read(target.upgradeManagerId, "pending", []);
    const approved = await deps.read(target.upgradeManagerId, "approved", [targetArg]);
    const linkedManager = target.isManager
      ? target.upgradeManagerId
      : await deps.read(target.contractId, "upgrade_manager", []);
    const status = {
      contract,
      target: target.contractId,
      upgradeManager: linkedManager ?? null,
      pending: pending ?? null,
      approved: approved ?? null,
    };
    log(stringifyJson(status));
    return { command, ...status };
  }

  throw new Error(`unknown command "${command}"`);
}

function createNetworkDeps({ server, signer, passphrase, sleep = (ms) => new Promise((r) => setTimeout(r, ms)) }) {
  async function send(operation, label) {
    const account = await server.getAccount(signer.publicKey());
    const tx = new TransactionBuilder(account, { fee: BASE_FEE, networkPassphrase: passphrase })
      .addOperation(operation)
      .setTimeout(180)
      .build();
    const prepared = await server.prepareTransaction(tx);
    prepared.sign(signer);
    const sent = await server.sendTransaction(prepared);
    if (sent.status === "ERROR") {
      throw new Error(`${label}: rejected (${JSON.stringify(sent.errorResult ?? {})})`);
    }
    let outcome;
    for (let attempt = 0; attempt < 40; attempt += 1) {
      await sleep(1500);
      outcome = await server.getTransaction(sent.hash);
      if (outcome.status !== "NOT_FOUND") break;
    }
    if (!outcome || outcome.status !== "SUCCESS") {
      throw new Error(`${label}: ${sent.hash} ended as ${outcome?.status ?? "UNKNOWN"}`);
    }
    return {
      hash: sent.hash,
      returnValue: outcome.returnValue ? scValToNative(outcome.returnValue) : undefined,
    };
  }

  return {
    invoke(contractId, method, args, label) {
      return send(
        Operation.invokeContractFunction({ contract: contractId, function: method, args }),
        label,
      );
    },
    uploadWasm(wasm) {
      return send(Operation.uploadContractWasm({ wasm }), "upgrade.upload");
    },
    async read(contractId, method, args) {
      const account = await server.getAccount(signer.publicKey());
      const tx = new TransactionBuilder(account, { fee: BASE_FEE, networkPassphrase: passphrase })
        .addOperation(Operation.invokeContractFunction({ contract: contractId, function: method, args }))
        .setTimeout(60)
        .build();
      const simulation = await server.simulateTransaction(tx);
      if (rpc.Api.isSimulationError(simulation)) {
        throw new Error(`${contractId}.${method} simulation failed: ${simulation.error}`);
      }
      return scValToNative(simulation.result.retval);
    },
  };
}

function printHelp() {
  console.log(`Usage: node scripts/upgrade-contracts.cjs <command> <contract> [wasm|hash]

Commands:
  link <contract>                 configure target.set_upgrade_manager to the deployed UpgradeManager
  propose <contract> <wasm|hash>  upload wasm (if a path) and propose (target, hash) with the timelock
  execute <contract>              move a mature proposal into an approved record for the target
  apply <contract> <wasm|hash>    have the target consume the approval and update its wasm
  cancel <contract>               cancel a pending proposal or unconsumed approval
  status <contract>               show linked manager, pending proposal and approved hash

Environment:
  UPGRADE_SOURCE_SECRET (or SOROBAN_SOURCE_SECRET / .env.testnet.local): admin signing key
  DEPLOYMENTS_FILE: deployment record path (default deployments/testnet.json)
  STELLAR_RPC_URL: RPC endpoint (default https://soroban-testnet.stellar.org)
  STELLAR_NETWORK_PASSPHRASE: network passphrase (default Testnet)`);
}

async function main(argv = process.argv.slice(2)) {
  const parsed = parseUpgradeArgs(argv);
  if (parsed.command === "help") {
    printHelp();
    return;
  }
  const secret = loadSecret();
  if (!secret) {
    throw new Error(
      "missing admin secret: set UPGRADE_SOURCE_SECRET (or SOROBAN_SOURCE_SECRET / .env.testnet.local)",
    );
  }
  const signer = Keypair.fromSecret(secret);
  if (!fs.existsSync(parsed.deploymentsFile)) {
    throw new Error(`missing deployment record: ${parsed.deploymentsFile}`);
  }
  const deployments = JSON.parse(fs.readFileSync(parsed.deploymentsFile, "utf8"));
  const rpcUrl = process.env.STELLAR_RPC_URL ?? "https://soroban-testnet.stellar.org";
  const passphrase = process.env.STELLAR_NETWORK_PASSPHRASE ?? Networks.TESTNET;
  const server = new rpc.Server(rpcUrl);
  const deps = createNetworkDeps({ server, signer, passphrase });
  const result = await runUpgradeCommand({
    ...parsed,
    deployments,
    signerAddress: signer.publicKey(),
    deps,
    log: console.log,
  });
  if (parsed.command !== "status") {
    console.log(stringifyJson(result));
  }
}

if (require.main === module) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  });
}

module.exports = {
  COMMANDS,
  contractArtifactName,
  resolveTarget,
  parseUpgradeArgs,
  resolveWasm,
  loadSecret,
  stringifyJson,
  runUpgradeCommand,
};
