#!/usr/bin/env node
/**
 * Read-only verification of deployments/testnet.json against Stellar Testnet.
 *
 * For every recorded contract this checks, over the public network:
 *   1. the contract instance exists and its executable WASM hash equals the
 *      recorded `wasmSha256`;
 *   2. the recorded upload and create transactions are present on Horizon and
 *      succeeded;
 *   3. the deployer account exists.
 *
 * No key is loaded and nothing is signed or submitted. Exit code 1 means at
 * least one recorded value does not match the network, so a stale deployment
 * record cannot be reported as verified.
 *
 * Run with the API's installed SDK:
 *   NODE_PATH=apps/api/node_modules node scripts/verify-testnet-deployments.cjs
 * Options:
 *   --record <path>     deployment record to verify (default deployments/testnet.json)
 *   --json <path>       write a machine-readable record of the check
 *   --wasm-dir <path>   also compare each recorded hash with a WASM built from
 *                       the current source; any difference fails the check
 *
 * `--wasm-dir` is what proves "deployed code == reviewed source". Build with:
 *   pnpm contracts:build
 */
"use strict";

const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const { Address, Networks, rpc, xdr } = require("@stellar/stellar-sdk");

const ROOT = path.resolve(__dirname, "..");
const DEFAULT_RECORD_PATH = path.join(ROOT, "deployments/testnet.json");

const NETWORK_PASSPHRASES = Object.freeze({
  testnet: Networks.TESTNET,
  mainnet: Networks.PUBLIC,
  public: Networks.PUBLIC,
  futurenet: Networks.FUTURENET,
});

function arg(name, argv = process.argv) {
  const index = argv.indexOf(name);
  return index === -1 ? undefined : argv[index + 1];
}

function resolveExpectedPassphrase(network) {
  if (typeof network !== "string" || !network.trim()) return null;
  return NETWORK_PASSPHRASES[network.trim().toLowerCase()] ?? null;
}

/**
 * Query both Soroban RPC (`getNetwork()`) and Horizon root (`network_passphrase`)
 * and fail closed unless both endpoints respond, match the expected passphrase
 * for `recordedNetwork`, and agree with each other (#120).
 */
async function verifyNetworkIdentity({
  recordedNetwork,
  rpcUrl,
  horizonUrl,
  server,
  fetchImpl = fetch,
}) {
  const expectedPassphrase = resolveExpectedPassphrase(recordedNetwork);
  const result = {
    recordedNetwork: recordedNetwork ?? null,
    expectedPassphrase,
    rpcPassphrase: null,
    horizonPassphrase: null,
    rpcMatches: false,
    horizonMatches: false,
    endpointsAgree: false,
    ok: false,
    errors: [],
  };

  if (!expectedPassphrase) {
    result.errors.push(`unsupported or unknown recorded network: ${String(recordedNetwork ?? "")}`);
    return result;
  }

  try {
    const rpcNetwork = await server.getNetwork();
    result.rpcPassphrase =
      rpcNetwork && typeof rpcNetwork.passphrase === "string" ? rpcNetwork.passphrase : null;
    if (!result.rpcPassphrase) {
      result.errors.push(`RPC ${rpcUrl} did not return a network passphrase`);
    } else if (result.rpcPassphrase !== expectedPassphrase) {
      result.errors.push(
        `RPC passphrase mismatch: expected "${expectedPassphrase}", observed "${result.rpcPassphrase}"`,
      );
    } else {
      result.rpcMatches = true;
    }
  } catch (error) {
    result.errors.push(
      `RPC network lookup failed (${rpcUrl}): ${error instanceof Error ? error.message : String(error)}`,
    );
  }

  try {
    const horizonRoot = await fetchImpl(`${horizonUrl.replace(/\/+$/, "")}/`);
    if (!horizonRoot.ok) {
      result.errors.push(`Horizon ${horizonUrl} returned HTTP ${horizonRoot.status}`);
    } else {
      const body = await horizonRoot.json();
      result.horizonPassphrase =
        body && typeof body.network_passphrase === "string" ? body.network_passphrase : null;
      if (!result.horizonPassphrase) {
        result.errors.push(`Horizon ${horizonUrl} did not return network_passphrase`);
      } else if (result.horizonPassphrase !== expectedPassphrase) {
        result.errors.push(
          `Horizon passphrase mismatch: expected "${expectedPassphrase}", observed "${result.horizonPassphrase}"`,
        );
      } else {
        result.horizonMatches = true;
      }
    }
  } catch (error) {
    result.errors.push(
      `Horizon network lookup failed (${horizonUrl}): ${error instanceof Error ? error.message : String(error)}`,
    );
  }

  result.endpointsAgree = Boolean(
    result.rpcPassphrase &&
      result.horizonPassphrase &&
      result.rpcPassphrase === result.horizonPassphrase,
  );
  if (result.rpcPassphrase && result.horizonPassphrase && !result.endpointsAgree) {
    result.errors.push(
      `RPC/Horizon passphrase disagreement: RPC="${result.rpcPassphrase}", Horizon="${result.horizonPassphrase}"`,
    );
  }

  result.ok =
    result.rpcMatches &&
    result.horizonMatches &&
    result.endpointsAgree &&
    result.errors.length === 0;
  return result;
}

/** Recorded camelCase contract name -> built artifact basename. */
function artifactPath(wasmDir, name) {
  const snake = name.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`);
  return path.join(wasmDir, `wpay_${snake}.wasm`);
}

function sha256(file) {
  return crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex");
}

function contractInstanceKey(contractId) {
  return xdr.LedgerKey.contractData(
    new xdr.LedgerKeyContractData({
      contract: new Address(contractId).toScAddress(),
      key: xdr.ScVal.scvLedgerKeyContractInstance(),
      durability: xdr.ContractDataDurability.persistent(),
    }),
  );
}

/** Returns the WASM hash currently attached to a deployed contract instance. */
async function onChainWasmHash(server, contractId) {
  const response = await server.getLedgerEntries(contractInstanceKey(contractId));
  const entry = response.entries?.[0];
  if (!entry) return null;
  // stellar-sdk v16 returns the entry value already parsed.
  const data = entry.val;
  const instance = data.contractData().val().instance();
  const executable = instance.executable();
  const kind = executable.switch().name;
  // A Stellar Asset Contract has no WASM; it must not be reported as a match.
  if (kind !== "contractExecutableWasm") return { kind, hash: null };
  return { kind, hash: Buffer.from(executable.wasmHash()).toString("hex") };
}

async function horizonTransaction(horizonUrl, hash, fetchImpl = fetch) {
  const response = await fetchImpl(`${horizonUrl.replace(/\/+$/, "")}/transactions/${hash}`);
  if (response.status === 404) return { found: false };
  if (!response.ok) throw new Error(`horizon ${response.status} for ${hash}`);
  const body = await response.json();
  return { found: true, successful: body.successful === true, ledger: body.ledger };
}

async function verifyDeployments({
  record,
  rpcUrl,
  horizonUrl,
  server,
  fetchImpl = fetch,
  wasmDir,
  log = console.log,
} = {}) {
  const resolvedRecord =
    record ?? JSON.parse(fs.readFileSync(DEFAULT_RECORD_PATH, "utf8"));
  const resolvedRpcUrl =
    rpcUrl ??
    process.env.STELLAR_RPC_URL ??
    resolvedRecord.rpcUrl ??
    "https://soroban-testnet.stellar.org";
  const resolvedHorizonUrl =
    horizonUrl ??
    process.env.STELLAR_HORIZON_URL ??
    "https://horizon-testnet.stellar.org";
  const resolvedServer = server ?? new rpc.Server(resolvedRpcUrl);

  const networkIdentity = await verifyNetworkIdentity({
    recordedNetwork: resolvedRecord.network,
    rpcUrl: resolvedRpcUrl,
    horizonUrl: resolvedHorizonUrl,
    server: resolvedServer,
    fetchImpl,
  });

  log(
    `rpc=${resolvedRpcUrl} horizon=${resolvedHorizonUrl} recorded_network=${resolvedRecord.network ?? "unknown"} ` +
      `expected_passphrase=${networkIdentity.expectedPassphrase ?? "unknown"} ` +
      `rpc_passphrase=${networkIdentity.rpcPassphrase ?? "unavailable"} ` +
      `horizon_passphrase=${networkIdentity.horizonPassphrase ?? "unavailable"} ` +
      `network_ok=${networkIdentity.ok}`,
  );

  if (!networkIdentity.ok) {
    for (const err of networkIdentity.errors) {
      log(`FAIL network identity: ${err}`);
    }
    return {
      checkedAt: new Date().toISOString(),
      rpcUrl: resolvedRpcUrl,
      horizonUrl: resolvedHorizonUrl,
      network: null,
      networkIdentity,
      latestLedger: null,
      deployedAt: resolvedRecord.deployedAt,
      deployer: { address: resolvedRecord.deployer, exists: false },
      wasmDir: wasmDir ?? null,
      contracts: [],
      contractsChecked: 0,
      failures: networkIdentity.errors.length,
      ok: false,
    };
  }

  const latest = await resolvedServer.getLatestLedger();
  log(`latest_ledger=${latest.sequence}`);

  const deployerResponse = await fetchImpl(
    `${resolvedHorizonUrl.replace(/\/+$/, "")}/accounts/${resolvedRecord.deployer}`,
  );
  const deployer = { address: resolvedRecord.deployer, exists: deployerResponse.ok };
  const rows = [];
  let failures = 0;

  for (const [name, contract] of Object.entries(resolvedRecord.contracts)) {
    const row = {
      contract: name,
      contractId: contract.contractId,
      recordedWasmSha256: contract.wasmSha256,
      onChainWasmSha256: null,
      instance: "missing",
      upload: { hash: contract.uploadTxHash, found: false, successful: false },
      create: { hash: contract.createTxHash, found: false, successful: false },
      ok: false,
      problems: [],
    };
    try {
      const instance = await onChainWasmHash(resolvedServer, contract.contractId);
      if (instance) {
        row.instance = instance.kind;
        row.onChainWasmSha256 = instance.hash;
        if (instance.hash !== contract.wasmSha256) {
          row.problems.push(
            `wasm hash mismatch: record ${contract.wasmSha256}, chain ${instance.hash}`,
          );
        }
      } else {
        row.problems.push("contract instance not found on chain");
      }

      row.upload = {
        ...(await horizonTransaction(resolvedHorizonUrl, contract.uploadTxHash, fetchImpl)),
        hash: contract.uploadTxHash,
      };
      row.create = {
        ...(await horizonTransaction(resolvedHorizonUrl, contract.createTxHash, fetchImpl)),
        hash: contract.createTxHash,
      };
      if (!row.upload.found || !row.upload.successful) row.problems.push("upload tx missing or failed");
      if (!row.create.found || !row.create.successful) row.problems.push("create tx missing or failed");
    } catch (error) {
      row.problems.push(error instanceof Error ? error.message : String(error));
    }

    if (wasmDir) {
      const artifact = artifactPath(wasmDir, name);
      if (!fs.existsSync(artifact)) {
        row.builtWasmSha256 = null;
        row.problems.push(`built artifact missing: ${artifact}`);
      } else {
        row.builtWasmSha256 = sha256(artifact);
        if (row.builtWasmSha256 !== contract.wasmSha256) {
          row.problems.push(
            `built source differs from deployment: deployed ${contract.wasmSha256}, built ${row.builtWasmSha256}`,
          );
        }
      }
    }

    row.ok = row.problems.length === 0;
    if (!row.ok) failures += 1;
    rows.push(row);
    log(
      `${row.ok ? "OK  " : "FAIL"} ${name.padEnd(22)} ${contract.contractId} ${
        row.problems.length ? `— ${row.problems.join("; ")}` : ""
      }`,
    );
  }

  if (!deployer.exists) {
    failures += 1;
    log(`FAIL deployer account not found: ${resolvedRecord.deployer}`);
  }

  return {
    checkedAt: new Date().toISOString(),
    rpcUrl: resolvedRpcUrl,
    horizonUrl: resolvedHorizonUrl,
    network: resolvedRecord.network,
    networkIdentity,
    latestLedger: latest.sequence,
    deployedAt: resolvedRecord.deployedAt,
    deployer,
    wasmDir: wasmDir ?? null,
    contracts: rows,
    contractsChecked: rows.length,
    failures,
    ok: failures === 0,
  };
}

async function main() {
  const wasmDir = arg("--wasm-dir") ? path.resolve(ROOT, arg("--wasm-dir")) : undefined;
  const recordPath = arg("--record") ? path.resolve(ROOT, arg("--record")) : DEFAULT_RECORD_PATH;
  const record = JSON.parse(fs.readFileSync(recordPath, "utf8"));
  const result = await verifyDeployments({ record, wasmDir });
  result.record = path.relative(ROOT, recordPath);

  const out = arg("--json");
  if (out) {
    fs.writeFileSync(path.resolve(ROOT, out), `${JSON.stringify(result, null, 2)}\n`);
    console.log(`record written: ${out}`);
  }
  console.log(
    result.ok
      ? `verified ${result.contractsChecked}/${result.contractsChecked} recorded contracts against ${result.network}`
      : `${result.failures} verification failure(s) across ${result.contractsChecked} contracts`,
  );
  process.exit(result.ok ? 0 : 1);
}

if (require.main === module) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.stack : error);
    process.exit(1);
  });
}

module.exports = {
  NETWORK_PASSPHRASES,
  resolveExpectedPassphrase,
  verifyNetworkIdentity,
  verifyDeployments,
};
