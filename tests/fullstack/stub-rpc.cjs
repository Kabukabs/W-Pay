#!/usr/bin/env node
/**
 * Deterministic local Stellar JSON-RPC stub for the full-stack browser suite.
 *
 * It implements just enough of the Soroban RPC surface used by the API
 * (accounts, simulation, submission, transaction status, ledger and events) so
 * the real payment intent -> wallet sign -> submit -> confirm flow runs without
 * touching Testnet or the internet.
 */
const http = require("node:http");
const path = require("node:path");
const { createRequire } = require("node:module");

const repoRoot = path.resolve(__dirname, "../..");
const apiRequire = createRequire(path.join(repoRoot, "apps/api/package.json"));
const {
  Address,
  Networks,
  TransactionBuilder,
  nativeToScVal,
  scValToNative,
  xdr,
} = apiRequire("@stellar/stellar-sdk");

const { FEE_MANAGER_ID, MERCHANT_REGISTRY_ID, PAYMENT_ROUTER_ID } = require("./constants.cjs");

const PORT = Number(process.env.STUB_RPC_PORT ?? 4200);
const PASS_PHRASE = Networks.TESTNET;
const ZERO32 = Buffer.alloc(32);
const PAYMENT_FEE_BPS = 250n;

let latestLedger = 1000;
let contractPaymentId = 1000n;
const transactions = new Map();
const events = [];
const log = (...args) => console.log("[stub-rpc]", ...args);

function unixNow() {
  return Math.floor(Date.now() / 1000);
}

function buildLedgerHeader(seq) {
  return new xdr.LedgerHeader({
    ledgerVersion: 22,
    previousLedgerHash: ZERO32,
    scpValue: new xdr.StellarValue({
      txSetHash: ZERO32,
      closeTime: new xdr.TimePoint(new xdr.Uint64(String(unixNow()))),
      upgrades: [],
      ext: xdr.StellarValueExt.stellarValueBasic(),
    }),
    txSetResultHash: ZERO32,
    bucketListHash: ZERO32,
    ledgerSeq: seq,
    totalCoins: new xdr.Int64("1000000000000000000"),
    feePool: new xdr.Int64("0"),
    inflationSeq: 0,
    idPool: new xdr.Uint64("0"),
    baseFee: 100,
    baseReserve: 100,
    maxTxSetSize: 100,
    skipList: [ZERO32, ZERO32, ZERO32, ZERO32],
    ext: new xdr.LedgerHeaderExt(0),
  });
}

function ledgerCloseMetaXdr(seq) {
  const header = buildLedgerHeader(seq);
  const entry = new xdr.LedgerHeaderHistoryEntry({
    hash: ZERO32,
    header,
    ext: new xdr.LedgerHeaderHistoryEntryExt(0),
  });
  const txSet = new xdr.TransactionSet({ previousLedgerHash: ZERO32, txes: [] });
  const metaV0 = new xdr.LedgerCloseMetaV0({
    ledgerHeader: entry,
    txSet,
    txProcessing: [],
    upgradesProcessing: [],
    scpInfo: [],
  });
  return {
    headerXdr: entry.toXDR("base64"),
    metadataXdr: new xdr.LedgerCloseMeta(0, metaV0).toXDR("base64"),
  };
}

function latestLedgerResult() {
  const seq = latestLedger;
  const { metadataXdr } = ledgerCloseMetaXdr(seq);
  return {
    id: String(seq),
    sequence: seq,
    protocolVersion: 22,
    closeTime: unixNow(),
    headerXdr: buildLedgerHeader(seq).toXDR("base64"),
    metadataXdr,
  };
}

function getLedgerEntries(params) {
  const keys = Array.isArray(params?.keys) ? params.keys : [];
  const entries = [];
  for (const encodedKey of keys) {
    try {
      const key = xdr.LedgerKey.fromXDR(encodedKey, "base64");
      if (key.switch().name !== "account") continue;
      const accountEntry = new xdr.AccountEntry({
        accountId: key.account().accountId(),
        balance: new xdr.Int64("100000000000000"),
        seqNum: new xdr.SequenceNumber(1),
        numSubEntries: 0,
        inflationDest: null,
        flags: 0,
        homeDomain: "",
        thresholds: Buffer.from([1, 0, 0, 0]),
        signers: [],
        ext: new xdr.AccountEntryExt(0),
      });
      entries.push({
        key: encodedKey,
        xdr: xdr.LedgerEntryData.account(accountEntry).toXDR("base64"),
        lastModifiedLedgerSeq: latestLedger,
      });
    } catch (error) {
      log("ignoring undecodable ledger key", error.message);
    }
  }
  return { latestLedger, entries };
}

function simulationValueXdr(params) {
  if (!params?.transaction) return xdr.ScVal.scvVoid().toXDR("base64");
  try {
    const transaction = TransactionBuilder.fromXDR(params.transaction, PASS_PHRASE);
    const invocation = extractInvocation(transaction);
    if (
      invocation &&
      invocation.contractId === FEE_MANAGER_ID &&
      invocation.functionName === "fee_bps_for"
    ) {
      return nativeToScVal(Number(PAYMENT_FEE_BPS), { type: "u32" }).toXDR("base64");
    }
  } catch (error) {
    log("ignoring undecodable simulation transaction", error.message);
  }
  return xdr.ScVal.scvVoid().toXDR("base64");
}

function simulationResult(params) {
  const sorobanData = new xdr.SorobanTransactionData({
    resources: new xdr.SorobanResources({
      footprint: new xdr.LedgerFootprint({ readOnly: [], readWrite: [] }),
      instructions: 0,
      diskReadBytes: 0,
      writeBytes: 0,
    }),
    ext: new xdr.SorobanTransactionDataExt(0),
    resourceFee: new xdr.Int64(0),
  });
  return {
    latestLedger,
    transactionData: sorobanData.toXDR("base64"),
    minResourceFee: "100",
    results: [{ auth: [], xdr: simulationValueXdr(params) }],
    events: [],
  };
}

function extractInvocation(transaction) {
  const operation = transaction.operations.find((entry) => entry.type === "invokeHostFunction");
  if (!operation || operation.type !== "invokeHostFunction") return null;
  const invocation = operation.func.invokeContract();
  const contractId = Address.fromScAddress(invocation.contractAddress()).toString();
  const functionName = invocation.functionName().toString();
  const args = invocation.args().map((arg) => scValToNative(arg));
  return { contractId, functionName, args };
}

function recordPaymentEvent({ txHash, ledger, closedAt, contractId, args }) {
  const [payer, merchantId, , amount] = args;
  contractPaymentId += 1n;
  const paymentId = contractPaymentId;
  const amountBig = BigInt(amount);
  const fee = (amountBig * PAYMENT_FEE_BPS) / 10000n;
  events.push({
    type: "contract",
    ledger,
    ledgerClosedAt: new Date(closedAt * 1000).toISOString(),
    contractId,
    id: `${String(ledger).padStart(10, "0")}-${String(events.length).padStart(10, "0")}`,
    pagingToken: `${String(ledger).padStart(10, "0")}-${String(events.length).padStart(10, "0")}`,
    topic: [
      nativeToScVal("payment", { type: "symbol" }).toXDR("base64"),
      nativeToScVal(paymentId, { type: "u64" }).toXDR("base64"),
    ],
    value: nativeToScVal([payer, BigInt(merchantId), amountBig, fee]).toXDR("base64"),
    inSuccessfulContractCall: true,
    txHash,
  });
  log(
    `recorded payment event id=${paymentId} tx=${txHash.slice(0, 8)} merchant=${String(merchantId)} amount=${amountBig}`,
  );
}

function sendTransaction(params) {
  const signedXdr = params?.transaction;
  const transaction = TransactionBuilder.fromXDR(signedXdr, PASS_PHRASE);
  const hash = transaction.hash().toString("hex");
  if (!transactions.has(hash)) {
    latestLedger += 1;
    const ledger = latestLedger;
    const closedAt = unixNow();
    const invocation = extractInvocation(transaction);
    const resultXdr = new xdr.TransactionResult({
      feeCharged: new xdr.Int64(100),
      result: xdr.TransactionResultResult.txSuccess([]),
      ext: new xdr.TransactionResultExt(0),
    }).toXDR("base64");
    const resultMetaXdr = new xdr.TransactionMeta(0, []).toXDR("base64");
    transactions.set(hash, {
      hash,
      ledger,
      closedAt,
      envelopeXdr: transaction.toXDR(),
      resultXdr,
      resultMetaXdr,
    });
    if (invocation && invocation.contractId === PAYMENT_ROUTER_ID && invocation.functionName === "create_payment") {
      recordPaymentEvent({
        txHash: hash,
        ledger,
        closedAt,
        contractId: invocation.contractId,
        args: invocation.args,
      });
    }
    log(`accepted tx ${hash} ledger=${ledger}`);
  }
  return { hash, status: "PENDING", latestLedger };
}

function getTransaction(params) {
  const hash = params?.hash;
  const base = {
    latestLedger,
    latestLedgerCloseTime: unixNow(),
    oldestLedger: 1,
    oldestLedgerCloseTime: unixNow(),
  };
  const stored = transactions.get(hash);
  if (!stored) {
    return { ...base, status: "NOT_FOUND" };
  }
  return {
    ...base,
    status: "SUCCESS",
    txHash: hash,
    ledger: stored.ledger,
    createdAt: stored.closedAt,
    applicationOrder: 1,
    feeBump: false,
    envelopeXdr: stored.envelopeXdr,
    resultXdr: stored.resultXdr,
    resultMetaXdr: stored.resultMetaXdr,
  };
}

function getEvents(params) {
  const filters = Array.isArray(params?.filters) ? params.filters : [];
  const wantedContracts = new Set();
  for (const filter of filters) {
    if (filter?.type !== "contract") continue;
    for (const id of filter.contractIds ?? []) wantedContracts.add(id);
  }
  const startLedger = params?.startLedger ?? 1;
  const endLedger = params?.endLedger ?? latestLedger;
  const pagination = params?.pagination ?? {};
  const limit = Math.min(Number(pagination.limit ?? 100), 1000);
  const matched = events.filter((event) => {
    if (event.ledger < startLedger || event.ledger > endLedger) return false;
    if (wantedContracts.size > 0 && !wantedContracts.has(event.contractId)) return false;
    return true;
  });
  const sliced = matched.slice(0, limit);
  return {
    latestLedger,
    oldestLedger: 1,
    latestLedgerCloseTime: unixNow(),
    oldestLedgerCloseTime: unixNow(),
    cursor: sliced.at(-1)?.pagingToken ?? pagination.cursor ?? "0",
    events: sliced,
  };
}

function dispatch(method, params) {
  switch (method) {
    case "getHealth":
      return { status: "healthy", latestLedger, oldestLedger: 1 };
    case "getNetwork":
      return {
        friendbotUrl: "",
        passphrase: PASS_PHRASE,
        protocolVersion: 22,
      };
    case "getLatestLedger":
      return latestLedgerResult();
    case "getLedgerEntries":
      return getLedgerEntries(params);
    case "simulateTransaction":
      return simulationResult(params);
    case "sendTransaction":
      return sendTransaction(params);
    case "getTransaction":
      return getTransaction(params);
    case "getEvents":
      return getEvents(params);
    default:
      throw Object.assign(new Error(`unsupported stub RPC method: ${method}`), { code: -32601 });
  }
}

const server = http.createServer((req, res) => {
  if (req.method === "GET" && (req.url === "/health" || req.url === "/")) {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ ok: true, latestLedger, transactions: transactions.size, events: events.length }));
    return;
  }
  if (req.method === "POST" && req.url === "/__reset") {
    transactions.clear();
    events.length = 0;
    latestLedger = 1000;
    contractPaymentId = 1000n;
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ ok: true }));
    return;
  }
  if (req.method !== "POST") {
    res.writeHead(405).end();
    return;
  }
  let body = "";
  req.setEncoding("utf8");
  req.on("data", (chunk) => {
    body += chunk;
    if (body.length > 5_000_000) req.destroy();
  });
  req.on("end", () => {
    let payload;
    try {
      payload = JSON.parse(body);
    } catch {
      res.writeHead(400, { "content-type": "application/json" });
      res.end(JSON.stringify({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "parse error" } }));
      return;
    }
    const respond = (entry) => {
      try {
        const result = dispatch(entry.method, entry.params);
        return { jsonrpc: "2.0", id: entry.id ?? null, result };
      } catch (error) {
        log("rpc error", entry.method, error.message);
        return {
          jsonrpc: "2.0",
          id: entry.id ?? null,
          error: { code: error.code ?? -32000, message: error.message },
        };
      }
    };
    const response = Array.isArray(payload) ? payload.map(respond) : respond(payload);
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify(response));
  });
});

server.listen(PORT, "127.0.0.1", () => {
  log(`listening on http://127.0.0.1:${PORT} router=${PAYMENT_ROUTER_ID.slice(0, 8)} registry=${MERCHANT_REGISTRY_ID.slice(0, 8)}`);
});
