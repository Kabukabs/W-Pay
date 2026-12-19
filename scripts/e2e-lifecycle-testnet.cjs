#!/usr/bin/env node
/**
 * Fresh Stellar Testnet lifecycle evidence against the contracts recorded in
 * the dated source-matched deployment record.
 *
 * Flows:
 *   - merchant register/approve/suspend/reactivate (reactivation `approve` event)
 *   - fresh invoice payment whose memo is the invoice number
 *   - refund request above the merchant net cap (rejected), partial approval
 *     (PartiallyRefunded), rejection, and full net approval (Refunded)
 *   - escrow create/release and dispute/resolve
 *   - subscription plan create/subscribe/charge/cancel
 *   - settlement window open/entry/close/fund/execute (duplicate rejected)
 *
 * It writes only public evidence (addresses, tx hashes, ledgers, observed
 * state and balances) to the evidence file. Secret keys stay in the local
 * SECRET_FILE, which must never be committed.
 *
 * Run:
 *   DEPLOYMENTS_FILE=deployments/testnet-2026-12-18.json \
 *   SECRET_FILE=.env.testnet-lifecycle.local \
 *   EVIDENCE_FILE=deployments/testnet-2026-12-18-lifecycle-e2e.json \
 *   node scripts/e2e-lifecycle-testnet.cjs
 */
"use strict";

const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const {
  Address,
  Asset,
  BASE_FEE,
  Horizon,
  Keypair,
  Networks,
  Operation,
  TransactionBuilder,
  rpc,
  scValToNative,
  xdr,
} = require("@stellar/stellar-sdk");

const ROOT = path.resolve(__dirname, "..");
const DEPLOYMENTS = path.resolve(
  ROOT,
  process.env.DEPLOYMENTS_FILE ?? "deployments/testnet-2026-12-18.json",
);
const OUT_FILE = path.resolve(
  ROOT,
  process.env.EVIDENCE_FILE ?? "deployments/testnet-2026-12-18-lifecycle-e2e.json",
);
const SECRET_FILE = path.resolve(ROOT, process.env.SECRET_FILE ?? ".env.testnet-lifecycle.local");
const RPC_URL = process.env.STELLAR_RPC_URL ?? "https://soroban-testnet.stellar.org";
const FRIENDBOT = "https://friendbot.stellar.org";
const PASSPHRASE = Networks.TESTNET;

const FEE_BPS = 250;
const INVOICE_AMOUNT = 5_000_000n;
const CHECKOUT_MEMO = "INV-20261218-APIBIND";
const CHECKOUT_AMOUNT = 2_500_000n;
const ESCODE_AMOUNT = 2_000_000n;
const DISPUTE_AMOUNT = 1_500_000n;
const PLAN_AMOUNT = 200_000n;
const PLAN_INTERVAL_SECS = 5;
const PLAN_CYCLES = 3;
const SETTLEMENT_AMOUNT = 750_000n;
const PAYER_TARGET_BALANCE = 200_000_000n;
const SUBSCRIBER_TARGET_BALANCE = 10_000_000n;

const REQUIRED = [
  "feeManager",
  "merchantRegistry",
  "paymentRouter",
  "invoiceManager",
  "escrowManager",
  "refundManager",
  "subscriptionManager",
  "settlementManager",
];

const server = new rpc.Server(RPC_URL);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const json = (value) =>
  JSON.stringify(value, (_key, item) => (typeof item === "bigint" ? item.toString() : item), 2);

function envFile() {
  const values = {};
  if (fs.existsSync(SECRET_FILE)) {
    for (const line of fs.readFileSync(SECRET_FILE, "utf8").split("\n")) {
      const match = line.match(/^([A-Z0-9_]+)=(S[A-Z0-9]+)$/);
      if (match) values[match[1]] = match[2];
    }
  }
  return values;
}

function saveEnv(values) {
  const merged = { ...envFile(), ...values };
  fs.writeFileSync(
    SECRET_FILE,
    Object.entries(merged)
      .map(([key, value]) => `${key}=${value}`)
      .join("\n") + "\n",
    { mode: 0o600 },
  );
}

const env = envFile();
if (!env.SOROBAN_SOURCE_SECRET) {
  throw new Error(
    "missing SOROBAN_SOURCE_SECRET; run scripts/deploy-testnet.cjs with " +
      "DEPLOYMENTS_FILE=deployments/testnet-2026-12-18.json SECRET_FILE=.env.testnet-lifecycle.local first",
  );
}
if (!fs.existsSync(DEPLOYMENTS)) {
  throw new Error(`missing deployment record: ${DEPLOYMENTS}`);
}

const deployer = Keypair.fromSecret(env.SOROBAN_SOURCE_SECRET);
const deployments = JSON.parse(fs.readFileSync(DEPLOYMENTS, "utf8"));
const ids = {};
for (const name of REQUIRED) {
  const id = deployments.contracts?.[name]?.contractId;
  if (!id) throw new Error(`${DEPLOYMENTS} has no contractId for ${name}`);
  ids[name] = id;
}

function keypair(name) {
  const key = `E2E_LIFECYCLE_${name.toUpperCase()}_SECRET`;
  if (env[key]) return Keypair.fromSecret(env[key]);
  const generated = Keypair.random();
  saveEnv({ [key]: generated.secret() });
  env[key] = generated.secret();
  return generated;
}

const merchant = keypair("merchant");
const treasury = keypair("treasury");
const payer = keypair("payer");
const payee = keypair("payee");
const arbiter = keypair("arbiter");
const subscriber = keypair("subscriber");

async function fund(address) {
  try {
    await server.getAccount(address);
    return;
  } catch {
    // not funded yet
  }
  const response = await fetch(`${FRIENDBOT}/?addr=${encodeURIComponent(address)}`);
  if (!response.ok) throw new Error(`friendbot failed for ${address}: HTTP ${response.status}`);
  for (let attempt = 0; attempt < 20; attempt += 1) {
    try {
      await server.getAccount(address);
      return;
    } catch {
      await sleep(1500);
    }
  }
  throw new Error(`account ${address} was not funded`);
}

async function send(operation, signers, label) {
  const source = signers[0];
  const account = await server.getAccount(source.publicKey());
  const tx = new TransactionBuilder(account, { fee: BASE_FEE, networkPassphrase: PASSPHRASE })
    .addOperation(operation)
    .setTimeout(180)
    .build();
  const prepared = await server.prepareTransaction(tx);
  for (const signer of signers) prepared.sign(signer);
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
    ledger: outcome.ledger,
    returnValue: outcome.returnValue ? scValToNative(outcome.returnValue) : undefined,
  };
}

function invoke(contract, method, args, signers) {
  return send(
    Operation.invokeContractFunction({ contract, function: method, args }),
    signers,
    `${contract}.${method}`,
  );
}

async function simulate(contract, method, args, source = deployer) {
  const account = await server.getAccount(source.publicKey());
  const tx = new TransactionBuilder(account, { fee: BASE_FEE, networkPassphrase: PASSPHRASE })
    .addOperation(Operation.invokeContractFunction({ contract, function: method, args }))
    .setTimeout(60)
    .build();
  const simulation = await server.simulateTransaction(tx);
  if (rpc.Api.isSimulationError(simulation)) {
    throw new Error(`${contract}.${method} simulation failed: ${simulation.error}`);
  }
  return scValToNative(simulation.result.retval);
}

const call = simulate;

async function setup(contract, method, args, signer = deployer) {
  try {
    await simulate(contract, method, args, signer);
  } catch (error) {
    const message = String(error instanceof Error ? error.message : error);
    if (/AlreadyInitialized|AlreadyExists|InvalidState|Error\(Contract, #(2|8|11)\)/.test(message)) {
      console.log(`== ${method}: already applied (${message})`);
      return null;
    }
    throw error;
  }
  return invoke(contract, method, args, [signer]);
}

async function expectSimulationError(label, contract, method, args, source, pattern) {
  try {
    await simulate(contract, method, args, source);
  } catch (error) {
    const message = String(error instanceof Error ? error.message : error);
    if (pattern && !pattern.test(message)) {
      throw new Error(`${label}: rejected with an unexpected error: ${message}`);
    }
    return { test: label, rejected: true, error: message.slice(0, 500) };
  }
  throw new Error(`${label}: expected rejection but simulation succeeded`);
}

async function addTrustline(holder, asset) {
  const horizon = new Horizon.Server(
    process.env.HORIZON_URL ?? "https://horizon-testnet.stellar.org",
  );
  const account = await horizon.loadAccount(holder.publicKey());
  const tx = new TransactionBuilder(account, { fee: BASE_FEE, networkPassphrase: PASSPHRASE })
    .addOperation(Operation.changeTrust({ asset }))
    .setTimeout(180)
    .build();
  tx.sign(holder);
  return (await horizon.submitTransaction(tx)).hash;
}

const scvAddress = (address) => new Address(address).toScVal();
const scvU64 = (value) => xdr.ScVal.scvU64(xdr.Uint64.fromString(String(value)));
const scvI128 = (value) =>
  xdr.ScVal.scvI128(
    new xdr.Int128Parts({ hi: xdr.Int64.fromString("0"), lo: xdr.Uint64.fromString(String(value)) }),
  );
const scvString = (value) => xdr.ScVal.scvString(value);
const roleOperator = xdr.ScVal.scvVec([xdr.ScVal.scvSymbol("Operator")]);

const statusText = (status) => {
  if (typeof status === "string") return status;
  if (status && typeof status === "object") {
    if (typeof status.tag === "string") return status.tag;
    if (typeof status.name === "string") return status.name;
    if (Array.isArray(status) && typeof status[0] === "string") return status[0];
  }
  return String(status);
};

function eventSummary(event) {
  return {
    id: event.id,
    txHash: event.txHash,
    ledger: event.ledger,
    topics: event.topic.map((topic) => scValToNative(topic)),
    value: scValToNative(event.value),
  };
}

async function findEvent(contractId, matches, nearLedger) {
  for (let attempt = 0; attempt < 15; attempt += 1) {
    const latest = await server.getLatestLedger();
    const ranges = [];
    if (nearLedger) {
      ranges.push([Math.max(1, nearLedger - 2), Math.min(latest.sequence, nearLedger + 2)]);
    }
    for (let span = 100; span <= 8000; span *= 2) {
      ranges.push([Math.max(1, latest.sequence - span), latest.sequence]);
    }
    for (const [startLedger, endLedger] of ranges) {
      if (startLedger > endLedger) continue;
      let events;
      try {
        events = await server.getEvents({
          startLedger,
          endLedger,
          filters: [{ type: "contract", contractIds: [contractId] }],
          limit: 200,
        });
      } catch {
        continue;
      }
      const event = events.events.find(matches);
      if (event) return event;
    }
    await sleep(2000);
  }
  return null;
}

async function findTxEvent(contractId, txHash, kind, nearLedger) {
  const event = await findEvent(
    contractId,
    (candidate) =>
      candidate.txHash === txHash && scValToNative(candidate.topic[0]) === kind,
    nearLedger,
  );
  if (!event) throw new Error(`${kind} event not found for tx ${txHash}`);
  return eventSummary(event);
}

async function ensureToken() {
  const token = new Asset("WPAYLIFE", deployer.publicKey());
  const tokenId = token.contractId(PASSPHRASE);
  const exists = await server
    .getContractData(tokenId, xdr.ScVal.scvLedgerKeyContractInstance(), rpc.Durability.Persistent)
    .catch(() => null);
  let deployTx = "already-deployed";
  if (!exists) {
    console.log(`== deploying SAC for WPAYLIFE (${tokenId})`);
    deployTx = (
      await send(Operation.createStellarAssetContract({ asset: token }), [deployer], "createSAC")
    ).hash;
  }
  for (const holder of [payer, merchant, treasury, payee, subscriber]) {
    try {
      await addTrustline(holder, token);
      console.log(`== trustline ready for ${holder.publicKey()}`);
    } catch (error) {
      const message = String(error instanceof Error ? error.message : error);
      if (!/already exists|op_already_exists|trustline/i.test(message)) throw error;
    }
  }
  const mintTxs = { payer: null, subscriber: null };
  for (const [name, holder, target] of [
    ["payer", payer, PAYER_TARGET_BALANCE],
    ["subscriber", subscriber, SUBSCRIBER_TARGET_BALANCE],
  ]) {
    const balance = BigInt(await call(tokenId, "balance", [scvAddress(holder.publicKey())]).catch(() => 0n));
    if (balance < target) {
      const missing = target - balance;
      console.log(`== minting ${missing} WPAYLIFE to ${name}`);
      mintTxs[name] = (
        await invoke(tokenId, "mint", [scvAddress(holder.publicKey()), scvI128(missing)], [deployer])
      ).hash;
    }
  }
  return { assetCode: "WPAYLIFE", issuer: deployer.publicKey(), tokenId, deployTx, mintTxs };
}

async function initializeContracts() {
  console.log("== initializing lifecycle contracts");
  const hashes = {};
  hashes.feeManager =
    (
      await setup(ids.feeManager, "initialize", [
        scvAddress(deployer.publicKey()),
        scvAddress(treasury.publicKey()),
        xdr.ScVal.scvU32(FEE_BPS),
      ])
    )?.hash ?? null;
  hashes.merchantRegistry =
    (await setup(ids.merchantRegistry, "initialize", [scvAddress(deployer.publicKey())]))?.hash ??
    null;
  await setup(ids.merchantRegistry, "grant_role", [
    scvAddress(deployer.publicKey()),
    roleOperator,
    scvAddress(deployer.publicKey()),
  ]);
  hashes.paymentRouter =
    (
      await setup(ids.paymentRouter, "initialize", [
        scvAddress(deployer.publicKey()),
        scvAddress(ids.merchantRegistry),
        scvAddress(ids.feeManager),
        scvAddress(treasury.publicKey()),
      ])
    )?.hash ?? null;
  // RefundManager records approvals on PaymentRouter as an Operator.
  await setup(ids.paymentRouter, "grant_role", [
    scvAddress(deployer.publicKey()),
    roleOperator,
    scvAddress(ids.refundManager),
  ]);
  hashes.invoiceManager =
    (
      await setup(ids.invoiceManager, "initialize", [
        scvAddress(deployer.publicKey()),
        scvAddress(ids.paymentRouter),
        scvAddress(ids.merchantRegistry),
      ])
    )?.hash ?? null;
  hashes.escrowManager =
    (await setup(ids.escrowManager, "initialize", [scvAddress(deployer.publicKey())]))?.hash ??
    null;
  hashes.refundManager =
    (
      await setup(ids.refundManager, "initialize", [
        scvAddress(deployer.publicKey()),
        scvAddress(ids.paymentRouter),
        scvAddress(ids.merchantRegistry),
      ])
    )?.hash ?? null;
  hashes.subscriptionManager =
    (
      await setup(ids.subscriptionManager, "initialize", [
        scvAddress(deployer.publicKey()),
        scvAddress(ids.merchantRegistry),
        scvAddress(ids.feeManager),
      ])
    )?.hash ?? null;
  hashes.settlementManager =
    (await setup(ids.settlementManager, "initialize", [scvAddress(deployer.publicKey())]))?.hash ??
    null;
  await setup(ids.settlementManager, "grant_role", [
    scvAddress(deployer.publicKey()),
    roleOperator,
    scvAddress(deployer.publicKey()),
  ]);
  return hashes;
}

async function balanceOf(tokenId, address) {
  return BigInt(await call(tokenId, "balance", [scvAddress(address)]));
}

async function runReactivation() {
  console.log("== merchant register/approve/suspend/reactivate");
  let merchantId = await call(ids.merchantRegistry, "merchant_of", [
    scvAddress(merchant.publicKey()),
  ]);
  let registerTx = null;
  if (!merchantId) {
    const registered = await invoke(
      ids.merchantRegistry,
      "register",
      [
        scvAddress(merchant.publicKey()),
        scvAddress(merchant.publicKey()),
        scvString("Lifecycle Testnet Merchant"),
        xdr.ScVal.scvU32(FEE_BPS),
      ],
      [merchant],
    );
    registerTx = registered.hash;
    merchantId = await call(ids.merchantRegistry, "merchant_of", [
      scvAddress(merchant.publicKey()),
    ]);
    if (!merchantId) throw new Error(`registration ${registered.hash} produced no merchant id`);
  }
  merchantId = BigInt(merchantId);
  let approveTx = null;
  let state = await call(ids.merchantRegistry, "get", [scvU64(merchantId)]);
  if (statusText(state.status) === "Pending") {
    approveTx = (
      await invoke(
        ids.merchantRegistry,
        "approve",
        [scvAddress(deployer.publicKey()), scvU64(merchantId)],
        [deployer],
      )
    ).hash;
    state = await call(ids.merchantRegistry, "get", [scvU64(merchantId)]);
  }
  if (statusText(state.status) === "Closed") {
    throw new Error(`merchant ${merchantId} is Closed; cannot continue lifecycle tests`);
  }
  let suspendTx = null;
  if (statusText(state.status) === "Active") {
    const suspended = await invoke(
      ids.merchantRegistry,
      "suspend",
      [scvAddress(deployer.publicKey()), scvU64(merchantId)],
      [deployer],
    );
    suspendTx = suspended.hash;
    state = await call(ids.merchantRegistry, "get", [scvU64(merchantId)]);
    if (statusText(state.status) !== "Suspended") {
      throw new Error(`merchant ${merchantId} is ${statusText(state.status)} after suspend`);
    }
  }
  const reactivated = await invoke(
    ids.merchantRegistry,
    "reactivate",
    [scvAddress(deployer.publicKey()), scvU64(merchantId)],
    [deployer],
  );
  const finalState = await call(ids.merchantRegistry, "get", [scvU64(merchantId)]);
  if (statusText(finalState.status) !== "Active") {
    throw new Error(`merchant ${merchantId} is ${statusText(finalState.status)} after reactivate`);
  }
  const activeCount = await call(ids.merchantRegistry, "active_count", []);
  const reactivateEvent = await findTxEvent(
    ids.merchantRegistry,
    reactivated.hash,
    "approve",
    reactivated.ledger,
  );
  const eventMerchantId = BigInt(reactivateEvent.topics[1]);
  if (eventMerchantId !== merchantId) {
    throw new Error(`reactivate approve event merchant id mismatch: ${eventMerchantId}`);
  }
  return {
    merchantId: String(merchantId),
    owner: merchant.publicKey(),
    settlement: merchant.publicKey(),
    registerTx,
    approveTx,
    suspendTx,
    reactivateTx: reactivated.hash,
    reactivateLedger: reactivated.ledger,
    reactivateEvent,
    statusAfter: statusText(finalState.status),
    activeCount: String(activeCount),
  };
}

async function runInvoice(tokenId, merchantId) {
  console.log("== fresh invoice payment with invoice-number memo");
  const now = Math.floor(Date.now() / 1000);
  const dueAt = now + 3600;
  const memo = `INV-20261218-${crypto.randomBytes(4).toString("hex").toUpperCase()}`;
  const before = {
    payer: await balanceOf(tokenId, payer.publicKey()),
    merchant: await balanceOf(tokenId, merchant.publicKey()),
    treasury: await balanceOf(tokenId, treasury.publicKey()),
  };
  const created = await invoke(
    ids.invoiceManager,
    "create",
    [
      scvAddress(merchant.publicKey()),
      scvU64(merchantId),
      scvAddress(tokenId),
      scvI128(INVOICE_AMOUNT),
      scvU64(dueAt),
      scvString(memo),
    ],
    [merchant],
  );
  const invoiceId = BigInt(created.returnValue);
  const paid = await invoke(
    ids.invoiceManager,
    "pay",
    [scvAddress(payer.publicKey()), scvU64(invoiceId)],
    [payer],
  );
  const paymentId = BigInt(paid.returnValue);
  const invoice = await call(ids.invoiceManager, "get", [scvU64(invoiceId)]);
  const payment = await call(ids.paymentRouter, "get_payment", [scvU64(paymentId)]);
  const after = {
    payer: await balanceOf(tokenId, payer.publicKey()),
    merchant: await balanceOf(tokenId, merchant.publicKey()),
    treasury: await balanceOf(tokenId, treasury.publicKey()),
  };
  const expectedFee = (INVOICE_AMOUNT * BigInt(FEE_BPS)) / 10_000n;
  const expectedNet = INVOICE_AMOUNT - expectedFee;
  if (statusText(invoice.status) !== "Paid") throw new Error(`invoice is ${statusText(invoice.status)}`);
  if (statusText(payment.status) !== "Settled") throw new Error(`payment is ${statusText(payment.status)}`);
  if (String(payment.memo) !== memo) throw new Error("payment memo does not match the invoice number");
  if (BigInt(payment.fee) !== expectedFee || BigInt(payment.net) !== expectedNet) {
    throw new Error("payment fee/net mismatch");
  }
  if (before.payer - after.payer !== INVOICE_AMOUNT) throw new Error("payer invoice delta mismatch");
  if (after.merchant - before.merchant !== expectedNet) throw new Error("merchant invoice delta mismatch");
  if (after.treasury - before.treasury !== expectedFee) throw new Error("treasury invoice delta mismatch");

  const invoiceEvent = await findEvent(
    ids.invoiceManager,
    (candidate) =>
      scValToNative(candidate.topic[0]) === "invoice" &&
      BigInt(scValToNative(candidate.topic[1])) === invoiceId,
    created.ledger,
  );
  const paidEvent = await findEvent(
    ids.invoiceManager,
    (candidate) =>
      scValToNative(candidate.topic[0]) === "paid" &&
      BigInt(scValToNative(candidate.topic[1])) === invoiceId &&
      candidate.txHash === paid.hash,
    paid.ledger,
  );
  const paymentEvent = await findEvent(
    ids.paymentRouter,
    (candidate) =>
      candidate.txHash === paid.hash &&
      scValToNative(candidate.topic[0]) === "payment" &&
      BigInt(scValToNative(candidate.topic[1])) === paymentId,
    paid.ledger,
  );
  if (!invoiceEvent || !paidEvent || !paymentEvent) throw new Error("invoice/payment events not found");

  return {
    invoiceId: String(invoiceId),
    paymentId: String(paymentId),
    memo,
    dueAt: String(dueAt),
    amount: String(INVOICE_AMOUNT),
    fee: String(expectedFee),
    net: String(expectedNet),
    createTxHash: created.hash,
    createLedger: created.ledger,
    paymentTxHash: paid.hash,
    paymentLedger: paid.ledger,
    invoiceStatus: statusText(invoice.status),
    paymentStatus: statusText(payment.status),
    paymentMemo: String(payment.memo),
    balances: {
      payerBefore: String(before.payer),
      payerAfter: String(after.payer),
      merchantBefore: String(before.merchant),
      merchantAfter: String(after.merchant),
      treasuryBefore: String(before.treasury),
      treasuryAfter: String(after.treasury),
    },
    events: {
      invoice: eventSummary(invoiceEvent),
      paid: eventSummary(paidEvent),
      payment: eventSummary(paymentEvent),
    },
  };
}

async function runCheckoutMemoPayment(tokenId, merchantId) {
  console.log("== direct PaymentRouter payment with invoice-number memo (checkout path)");
  const before = {
    payer: await balanceOf(tokenId, payer.publicKey()),
    merchant: await balanceOf(tokenId, merchant.publicKey()),
    treasury: await balanceOf(tokenId, treasury.publicKey()),
  };
  const paid = await invoke(
    ids.paymentRouter,
    "create_payment",
    [
      scvAddress(payer.publicKey()),
      scvU64(merchantId),
      scvAddress(tokenId),
      scvI128(CHECKOUT_AMOUNT),
      scvString(CHECKOUT_MEMO),
    ],
    [payer],
  );
  const paymentId = BigInt(paid.returnValue);
  const payment = await call(ids.paymentRouter, "get_payment", [scvU64(paymentId)]);
  const after = {
    payer: await balanceOf(tokenId, payer.publicKey()),
    merchant: await balanceOf(tokenId, merchant.publicKey()),
    treasury: await balanceOf(tokenId, treasury.publicKey()),
  };
  const expectedFee = (CHECKOUT_AMOUNT * BigInt(FEE_BPS)) / 10_000n;
  const expectedNet = CHECKOUT_AMOUNT - expectedFee;
  if (statusText(payment.status) !== "Settled") {
    throw new Error(`checkout payment is ${statusText(payment.status)}`);
  }
  if (String(payment.memo) !== CHECKOUT_MEMO) {
    throw new Error("checkout payment memo does not match the invoice number");
  }
  if (BigInt(payment.fee) !== expectedFee || BigInt(payment.net) !== expectedNet) {
    throw new Error("checkout payment fee/net mismatch");
  }
  if (before.payer - after.payer !== CHECKOUT_AMOUNT) throw new Error("checkout payer delta mismatch");
  if (after.merchant - before.merchant !== expectedNet) throw new Error("checkout merchant delta mismatch");
  if (after.treasury - before.treasury !== expectedFee) throw new Error("checkout treasury delta mismatch");
  const paymentEvent = await findEvent(
    ids.paymentRouter,
    (candidate) =>
      candidate.txHash === paid.hash &&
      scValToNative(candidate.topic[0]) === "payment" &&
      BigInt(scValToNative(candidate.topic[1])) === paymentId,
    paid.ledger,
  );
  if (!paymentEvent) throw new Error("checkout payment event not found");
  return {
    paymentId: String(paymentId),
    memo: CHECKOUT_MEMO,
    amount: String(CHECKOUT_AMOUNT),
    fee: String(expectedFee),
    net: String(expectedNet),
    invokeContract: ids.paymentRouter,
    invokeFunction: "create_payment",
    paymentTxHash: paid.hash,
    paymentLedger: paid.ledger,
    paymentStatus: statusText(payment.status),
    paymentMemo: String(payment.memo),
    balances: {
      payerBefore: String(before.payer),
      payerAfter: String(after.payer),
      merchantBefore: String(before.merchant),
      merchantAfter: String(after.merchant),
      treasuryBefore: String(before.treasury),
      treasuryAfter: String(after.treasury),
    },
    paymentEvent: eventSummary(paymentEvent),
  };
}

async function runRefunds(tokenId, invoice) {
  console.log("== refunds: net cap, partial approve, reject, full net approve");
  const paymentId = BigInt(invoice.paymentId);
  const payment = await call(ids.paymentRouter, "get_payment", [scvU64(paymentId)]);
  const net = BigInt(payment.net);
  const gross = BigInt(payment.amount);
  const partialAmount = 1_000_000n;
  const rejectedAmount = 500_000n;
  const finalAmount = net - partialAmount;
  const before = {
    payer: await balanceOf(tokenId, payer.publicKey()),
    merchant: await balanceOf(tokenId, merchant.publicKey()),
    treasury: await balanceOf(tokenId, treasury.publicKey()),
  };

  const negatives = [];
  negatives.push(
    await expectSimulationError(
      "refund request above merchant net proceeds (gross cap)",
      ids.refundManager,
      "request",
      [
        scvAddress(payer.publicKey()),
        scvU64(paymentId),
        scvI128(gross),
        scvString("gross-cap-should-reject"),
      ],
      payer,
      /LimitExceeded|#10/,
    ),
  );

  const requested = await invoke(
    ids.refundManager,
    "request",
    [
      scvAddress(payer.publicKey()),
      scvU64(paymentId),
      scvI128(partialAmount),
      scvString("partial-refund"),
    ],
    [payer],
  );
  const partialRefundId = BigInt(requested.returnValue);
  const approvedPartial = await invoke(
    ids.refundManager,
    "approve",
    [scvAddress(merchant.publicKey()), scvU64(partialRefundId)],
    [merchant],
  );
  const partialRefund = await call(ids.refundManager, "get", [scvU64(partialRefundId)]);
  const partialPayment = await call(ids.paymentRouter, "get_payment", [scvU64(paymentId)]);
  if (statusText(partialRefund.status) !== "Approved") {
    throw new Error(`partial refund is ${statusText(partialRefund.status)}`);
  }
  if (statusText(partialPayment.status) !== "PartiallyRefunded") {
    throw new Error(`payment after partial refund is ${statusText(partialPayment.status)}`);
  }
  if (BigInt(partialPayment.refunded) !== partialAmount) throw new Error("partial refunded total mismatch");
  const afterPartial = {
    payer: await balanceOf(tokenId, payer.publicKey()),
    merchant: await balanceOf(tokenId, merchant.publicKey()),
  };
  if (afterPartial.payer - before.payer !== partialAmount) throw new Error("partial payer delta mismatch");
  if (before.merchant - afterPartial.merchant !== partialAmount) {
    throw new Error("partial merchant delta mismatch");
  }
  const partialEvent = await findTxEvent(
    ids.refundManager,
    approvedPartial.hash,
    "approve",
    approvedPartial.ledger,
  );
  const partialRouterEvent = await findEvent(
    ids.paymentRouter,
    (candidate) =>
      candidate.txHash === approvedPartial.hash &&
      scValToNative(candidate.topic[0]) === "refund" &&
      BigInt(scValToNative(candidate.topic[1])) === paymentId,
    approvedPartial.ledger,
  );
  if (!partialRouterEvent) throw new Error("router refund event not found for partial refund");

  const secondRequest = await invoke(
    ids.refundManager,
    "request",
    [
      scvAddress(payer.publicKey()),
      scvU64(paymentId),
      scvI128(rejectedAmount),
      scvString("to-be-rejected"),
    ],
    [payer],
  );
  const rejectedRefundId = BigInt(secondRequest.returnValue);
  const rejected = await invoke(
    ids.refundManager,
    "reject",
    [
      scvAddress(merchant.publicKey()),
      scvU64(rejectedRefundId),
      scvString("request declined"),
    ],
    [merchant],
  );
  const rejectedRefund = await call(ids.refundManager, "get", [scvU64(rejectedRefundId)]);
  if (statusText(rejectedRefund.status) !== "Rejected") {
    throw new Error(`rejected refund is ${statusText(rejectedRefund.status)}`);
  }
  const afterReject = {
    payer: await balanceOf(tokenId, payer.publicKey()),
    merchant: await balanceOf(tokenId, merchant.publicKey()),
  };
  if (afterReject.payer !== afterPartial.payer || afterReject.merchant !== afterPartial.merchant) {
    throw new Error("rejected refund moved funds");
  }
  const rejectEvent = await findTxEvent(ids.refundManager, rejected.hash, "reject", rejected.ledger);

  const remaining = net - partialAmount;
  negatives.push(
    await expectSimulationError(
      "refund request above remaining net proceeds",
      ids.refundManager,
      "request",
      [
        scvAddress(payer.publicKey()),
        scvU64(paymentId),
        scvI128(remaining + 1n),
        scvString("remaining-cap-should-reject"),
      ],
      payer,
      /LimitExceeded|#10/,
    ),
  );

  const finalRequest = await invoke(
    ids.refundManager,
    "request",
    [
      scvAddress(payer.publicKey()),
      scvU64(paymentId),
      scvI128(finalAmount),
      scvString("full-net-remaining"),
    ],
    [payer],
  );
  const finalRefundId = BigInt(finalRequest.returnValue);
  const approvedFinal = await invoke(
    ids.refundManager,
    "approve",
    [scvAddress(merchant.publicKey()), scvU64(finalRefundId)],
    [merchant],
  );
  const finalRefund = await call(ids.refundManager, "get", [scvU64(finalRefundId)]);
  const finalPayment = await call(ids.paymentRouter, "get_payment", [scvU64(paymentId)]);
  if (statusText(finalRefund.status) !== "Approved") {
    throw new Error(`final refund is ${statusText(finalRefund.status)}`);
  }
  if (statusText(finalPayment.status) !== "Refunded") {
    throw new Error(`payment after full net refund is ${statusText(finalPayment.status)}`);
  }
  if (BigInt(finalPayment.refunded) !== net) throw new Error("final refunded total mismatch");
  const after = {
    payer: await balanceOf(tokenId, payer.publicKey()),
    merchant: await balanceOf(tokenId, merchant.publicKey()),
    treasury: await balanceOf(tokenId, treasury.publicKey()),
  };
  if (after.payer - before.payer !== net) throw new Error("total payer refund delta mismatch");
  if (before.merchant - after.merchant !== net) throw new Error("total merchant refund delta mismatch");
  if (after.treasury !== before.treasury) throw new Error("treasury fee changed during refunds");
  const finalEvent = await findTxEvent(
    ids.refundManager,
    approvedFinal.hash,
    "approve",
    approvedFinal.ledger,
  );
  const finalRouterEvent = await findEvent(
    ids.paymentRouter,
    (candidate) =>
      candidate.txHash === approvedFinal.hash &&
      scValToNative(candidate.topic[0]) === "refund" &&
      BigInt(scValToNative(candidate.topic[1])) === paymentId,
    approvedFinal.ledger,
  );
  if (!finalRouterEvent) throw new Error("router refund event not found for final refund");

  return {
    paymentId: String(paymentId),
    grossAmount: String(gross),
    netProceeds: String(net),
    feeKeptByTreasury: String(BigInt(payment.fee)),
    partial: {
      refundId: String(partialRefundId),
      amount: String(partialAmount),
      requestTxHash: requested.hash,
      requestLedger: requested.ledger,
      approveTxHash: approvedPartial.hash,
      approveLedger: approvedPartial.ledger,
      status: statusText(partialRefund.status),
      paymentStatus: statusText(partialPayment.status),
      paymentRefunded: String(partialPayment.refunded),
      balances: {
        payerBefore: String(before.payer),
        payerAfter: String(afterPartial.payer),
        merchantBefore: String(before.merchant),
        merchantAfter: String(afterPartial.merchant),
      },
      approveEvent: partialEvent,
      routerRefundEvent: eventSummary(partialRouterEvent),
    },
    rejected: {
      refundId: String(rejectedRefundId),
      amount: String(rejectedAmount),
      requestTxHash: secondRequest.hash,
      requestLedger: secondRequest.ledger,
      rejectTxHash: rejected.hash,
      rejectLedger: rejected.ledger,
      status: statusText(rejectedRefund.status),
      noFundsMoved: true,
      rejectEvent,
    },
    full: {
      refundId: String(finalRefundId),
      amount: String(finalAmount),
      requestTxHash: finalRequest.hash,
      requestLedger: finalRequest.ledger,
      approveTxHash: approvedFinal.hash,
      approveLedger: approvedFinal.ledger,
      status: statusText(finalRefund.status),
      paymentStatus: statusText(finalPayment.status),
      paymentRefunded: String(finalPayment.refunded),
      balances: {
        payerBeforeTotalRefund: String(before.payer),
        payerAfterTotalRefund: String(after.payer),
        merchantBeforeTotalRefund: String(before.merchant),
        merchantAfterTotalRefund: String(after.merchant),
        treasuryBefore: String(before.treasury),
        treasuryAfter: String(after.treasury),
      },
      approveEvent: finalEvent,
      routerRefundEvent: eventSummary(finalRouterEvent),
    },
    negatives,
  };
}

async function runEscrow(tokenId) {
  console.log("== escrow create/release and dispute/resolve");
  const payerBefore = await balanceOf(tokenId, payer.publicKey());
  const payeeBefore = await balanceOf(tokenId, payee.publicKey());
  const lockedBefore = BigInt(await call(ids.escrowManager, "locked", [scvAddress(tokenId)]));
  const now = Math.floor(Date.now() / 1000);

  const created = await invoke(
    ids.escrowManager,
    "create",
    [
      scvAddress(payer.publicKey()),
      scvAddress(payee.publicKey()),
      scvAddress(arbiter.publicKey()),
      scvAddress(tokenId),
      scvI128(ESCODE_AMOUNT),
      scvU64(now + 3600),
    ],
    [payer],
  );
  const releaseEscrowId = BigInt(created.returnValue);
  const afterCreate = await call(ids.escrowManager, "get", [scvU64(releaseEscrowId)]);
  if (statusText(afterCreate.status) !== "Funded") throw new Error("escrow is not Funded after create");
  const payerAfterCreate = await balanceOf(tokenId, payer.publicKey());
  if (payerBefore - payerAfterCreate !== ESCODE_AMOUNT) throw new Error("escrow create payer delta mismatch");
  const lockedAfterCreate = BigInt(await call(ids.escrowManager, "locked", [scvAddress(tokenId)]));
  if (lockedAfterCreate - lockedBefore !== ESCODE_AMOUNT) throw new Error("escrow locked delta mismatch");
  const released = await invoke(
    ids.escrowManager,
    "release",
    [scvAddress(payer.publicKey()), scvU64(releaseEscrowId)],
    [payer],
  );
  const afterRelease = await call(ids.escrowManager, "get", [scvU64(releaseEscrowId)]);
  if (statusText(afterRelease.status) !== "Released") throw new Error("escrow is not Released");
  const payeeAfterRelease = await balanceOf(tokenId, payee.publicKey());
  if (payeeAfterRelease - payeeBefore !== ESCODE_AMOUNT) throw new Error("escrow release payee delta mismatch");
  const lockedAfterRelease = BigInt(await call(ids.escrowManager, "locked", [scvAddress(tokenId)]));
  if (lockedAfterRelease !== lockedBefore) throw new Error("escrow locked did not return after release");
  const releaseEvent = await findTxEvent(ids.escrowManager, released.hash, "release", released.ledger);

  const disputeCreated = await invoke(
    ids.escrowManager,
    "create",
    [
      scvAddress(payer.publicKey()),
      scvAddress(payee.publicKey()),
      scvAddress(arbiter.publicKey()),
      scvAddress(tokenId),
      scvI128(DISPUTE_AMOUNT),
      scvU64(now + 3600),
    ],
    [payer],
  );
  const disputeEscrowId = BigInt(disputeCreated.returnValue);
  const disputed = await invoke(
    ids.escrowManager,
    "dispute",
    [scvAddress(payee.publicKey()), scvU64(disputeEscrowId)],
    [payee],
  );
  const afterDispute = await call(ids.escrowManager, "get", [scvU64(disputeEscrowId)]);
  if (statusText(afterDispute.status) !== "Disputed") throw new Error("escrow is not Disputed");
  const disputeEvent = await findTxEvent(ids.escrowManager, disputed.hash, "dispute", disputed.ledger);
  const payeeBeforeResolve = await balanceOf(tokenId, payee.publicKey());
  const resolved = await invoke(
    ids.escrowManager,
    "resolve",
    [
      scvAddress(arbiter.publicKey()),
      scvU64(disputeEscrowId),
      xdr.ScVal.scvBool(true),
    ],
    [arbiter],
  );
  const afterResolve = await call(ids.escrowManager, "get", [scvU64(disputeEscrowId)]);
  if (statusText(afterResolve.status) !== "Released") throw new Error("disputed escrow did not release");
  const payeeAfterResolve = await balanceOf(tokenId, payee.publicKey());
  if (payeeAfterResolve - payeeBeforeResolve !== DISPUTE_AMOUNT) {
    throw new Error("escrow resolve payee delta mismatch");
  }
  const lockedAfterResolve = BigInt(await call(ids.escrowManager, "locked", [scvAddress(tokenId)]));
  if (lockedAfterResolve !== lockedBefore) throw new Error("escrow locked did not return after resolve");
  const resolveEvent = await findTxEvent(ids.escrowManager, resolved.hash, "resolve", resolved.ledger);

  return {
    release: {
      escrowId: String(releaseEscrowId),
      amount: String(ESCODE_AMOUNT),
      createTxHash: created.hash,
      createLedger: created.ledger,
      releaseTxHash: released.hash,
      releaseLedger: released.ledger,
      status: statusText(afterRelease.status),
      payerBefore: String(payerBefore),
      payerAfterCreate: String(payerAfterCreate),
      payeeBefore: String(payeeBefore),
      payeeAfter: String(payeeAfterRelease),
      lockedAfterCreate: String(lockedAfterCreate),
      lockedAfterRelease: String(lockedAfterRelease),
      releaseEvent,
    },
    dispute: {
      escrowId: String(disputeEscrowId),
      amount: String(DISPUTE_AMOUNT),
      createTxHash: disputeCreated.hash,
      createLedger: disputeCreated.ledger,
      disputeTxHash: disputed.hash,
      disputeLedger: disputed.ledger,
      resolveTxHash: resolved.hash,
      resolveLedger: resolved.ledger,
      statusAfterDispute: statusText(afterDispute.status),
      statusAfterResolve: statusText(afterResolve.status),
      resolvedTo: "payee",
      payeeBeforeResolve: String(payeeBeforeResolve),
      payeeAfterResolve: String(payeeAfterResolve),
      lockedAfterResolve: String(lockedAfterResolve),
      disputeEvent,
      resolveEvent,
    },
  };
}

async function runSubscription(tokenId, merchantId) {
  console.log("== subscription plan/create/subscribe/charge/cancel");
  const subscriberBefore = await balanceOf(tokenId, subscriber.publicKey());
  const merchantBefore = await balanceOf(tokenId, merchant.publicKey());
  const treasuryBefore = await balanceOf(tokenId, treasury.publicKey());
  const heldBefore = BigInt(await call(ids.subscriptionManager, "held", [scvAddress(tokenId)]));

  const planCreated = await invoke(
    ids.subscriptionManager,
    "create_plan",
    [
      scvAddress(merchant.publicKey()),
      scvU64(merchantId),
      scvAddress(tokenId),
      scvI128(PLAN_AMOUNT),
      scvU64(PLAN_INTERVAL_SECS),
    ],
    [merchant],
  );
  const planId = BigInt(planCreated.returnValue);
  const subscribe = await invoke(
    ids.subscriptionManager,
    "subscribe",
    [scvAddress(subscriber.publicKey()), scvU64(planId), xdr.ScVal.scvU32(PLAN_CYCLES)],
    [subscriber],
  );
  const subscriptionId = BigInt(subscribe.returnValue);
  const afterSubscribe = await call(ids.subscriptionManager, "get_subscription", [
    scvU64(subscriptionId),
  ]);
  const expectedFee = (PLAN_AMOUNT * BigInt(FEE_BPS)) / 10_000n;
  const expectedNet = PLAN_AMOUNT - expectedFee;
  const totalPrepaid = PLAN_AMOUNT * BigInt(PLAN_CYCLES);
  if (statusText(afterSubscribe.status) !== "Active") {
    throw new Error(`subscription is ${statusText(afterSubscribe.status)} after subscribe`);
  }
  if (BigInt(afterSubscribe.cycles_charged) !== 1n) throw new Error("subscribe did not charge cycle 1");
  if (BigInt(afterSubscribe.prepaid) !== totalPrepaid - PLAN_AMOUNT) {
    throw new Error("subscription prepaid mismatch after subscribe");
  }
  const subscriberAfterSubscribe = await balanceOf(tokenId, subscriber.publicKey());
  const merchantAfterSubscribe = await balanceOf(tokenId, merchant.publicKey());
  const treasuryAfterSubscribe = await balanceOf(tokenId, treasury.publicKey());
  if (subscriberBefore - subscriberAfterSubscribe !== totalPrepaid) {
    throw new Error("subscriber prepayment delta mismatch");
  }
  if (merchantAfterSubscribe - merchantBefore !== expectedNet) {
    throw new Error("merchant first cycle delta mismatch");
  }
  if (treasuryAfterSubscribe - treasuryBefore !== expectedFee) {
    throw new Error("treasury first cycle delta mismatch");
  }
  const heldAfterSubscribe = BigInt(await call(ids.subscriptionManager, "held", [scvAddress(tokenId)]));
  if (heldAfterSubscribe - heldBefore !== totalPrepaid - PLAN_AMOUNT) {
    throw new Error("subscription held mismatch after subscribe");
  }

  console.log("== waiting for the second subscription cycle to become due");
  let due = false;
  for (let attempt = 0; attempt < 60; attempt += 1) {
    due = await call(ids.subscriptionManager, "is_due", [scvU64(subscriptionId)]);
    if (due) break;
    await sleep(1500);
  }
  if (!due) throw new Error("subscription did not become due within 90 seconds");
  const charged = await invoke(ids.subscriptionManager, "charge", [scvU64(subscriptionId)], [deployer]);
  const afterCharge = await call(ids.subscriptionManager, "get_subscription", [
    scvU64(subscriptionId),
  ]);
  if (BigInt(afterCharge.cycles_charged) !== 2n) throw new Error("charge did not advance to cycle 2");
  if (statusText(afterCharge.status) !== "Active") {
    throw new Error(`subscription is ${statusText(afterCharge.status)} after second cycle`);
  }
  if (BigInt(afterCharge.prepaid) !== PLAN_AMOUNT) {
    throw new Error("subscription prepaid mismatch after second charge");
  }
  const merchantAfterCharge = await balanceOf(tokenId, merchant.publicKey());
  const treasuryAfterCharge = await balanceOf(tokenId, treasury.publicKey());
  if (merchantAfterCharge - merchantAfterSubscribe !== expectedNet) {
    throw new Error("merchant second cycle delta mismatch");
  }
  if (treasuryAfterCharge - treasuryAfterSubscribe !== expectedFee) {
    throw new Error("treasury second cycle delta mismatch");
  }
  const heldAfterCharge = BigInt(await call(ids.subscriptionManager, "held", [scvAddress(tokenId)]));
  if (heldAfterCharge - heldBefore !== PLAN_AMOUNT) {
    throw new Error("subscription held mismatch after second charge");
  }

  const cancelled = await invoke(
    ids.subscriptionManager,
    "cancel",
    [scvAddress(subscriber.publicKey()), scvU64(subscriptionId)],
    [subscriber],
  );
  const afterCancel = await call(ids.subscriptionManager, "get_subscription", [
    scvU64(subscriptionId),
  ]);
  if (statusText(afterCancel.status) !== "Cancelled") {
    throw new Error(`subscription is ${statusText(afterCancel.status)} after cancel`);
  }
  if (BigInt(afterCancel.prepaid) !== 0n) throw new Error("subscription prepaid not zero after cancel");
  const subscriberAfterCancel = await balanceOf(tokenId, subscriber.publicKey());
  const merchantAfterCancel = await balanceOf(tokenId, merchant.publicKey());
  const treasuryAfterCancel = await balanceOf(tokenId, treasury.publicKey());
  if (subscriberAfterCancel - subscriberAfterSubscribe !== PLAN_AMOUNT) {
    throw new Error("cancel refund delta mismatch");
  }
  if (subscriberBefore - subscriberAfterCancel !== PLAN_AMOUNT * 2n) {
    throw new Error("subscriber net subscription cost mismatch");
  }
  if (merchantAfterCancel - merchantBefore !== expectedNet * 2n) {
    throw new Error("merchant total subscription delta mismatch");
  }
  if (treasuryAfterCancel - treasuryBefore !== expectedFee * 2n) {
    throw new Error("treasury total subscription delta mismatch");
  }
  const heldAfterCancel = BigInt(await call(ids.subscriptionManager, "held", [scvAddress(tokenId)]));
  if (heldAfterCancel !== heldBefore) throw new Error("subscription held not restored after cancel");

  const subscribeEvent = await findTxEvent(
    ids.subscriptionManager,
    subscribe.hash,
    "subscribe",
    subscribe.ledger,
  );
  const chargeEvent = await findTxEvent(
    ids.subscriptionManager,
    charged.hash,
    "charge",
    charged.ledger,
  );
  const cancelEvent = await findTxEvent(
    ids.subscriptionManager,
    cancelled.hash,
    "cancel",
    cancelled.ledger,
  );

  return {
    planId: String(planId),
    subscriptionId: String(subscriptionId),
    amountPerCycle: String(PLAN_AMOUNT),
    feePerCycle: String(expectedFee),
    netPerCycle: String(expectedNet),
    intervalSecs: PLAN_INTERVAL_SECS,
    cyclesPurchased: PLAN_CYCLES,
    planTxHash: planCreated.hash,
    planLedger: planCreated.ledger,
    subscribeTxHash: subscribe.hash,
    subscribeLedger: subscribe.ledger,
    chargeTxHash: charged.hash,
    chargeLedger: charged.ledger,
    cancelTxHash: cancelled.hash,
    cancelLedger: cancelled.ledger,
    statusAfterSubscribe: statusText(afterSubscribe.status),
    statusAfterCharge: statusText(afterCharge.status),
    statusAfterCancel: statusText(afterCancel.status),
    cyclesCharged: Number(afterCancel.cycles_charged),
    refundOnCancel: String(PLAN_AMOUNT),
    heldBefore: String(heldBefore),
    heldAfterSubscribe: String(heldAfterSubscribe),
    heldAfterCharge: String(heldAfterCharge),
    heldAfterCancel: String(heldAfterCancel),
    balances: {
      subscriberBefore: String(subscriberBefore),
      subscriberAfterSubscribe: String(subscriberAfterSubscribe),
      subscriberAfterCancel: String(subscriberAfterCancel),
      merchantBefore: String(merchantBefore),
      merchantAfterSubscribe: String(merchantAfterSubscribe),
      merchantAfterCharge: String(merchantAfterCharge),
      treasuryBefore: String(treasuryBefore),
      treasuryAfterSubscribe: String(treasuryAfterSubscribe),
      treasuryAfterCharge: String(treasuryAfterCharge),
      treasuryAfterCancel: String(treasuryAfterCancel),
    },
    events: { subscribe: subscribeEvent, charge: chargeEvent, cancel: cancelEvent },
  };
}

async function runSettlement(tokenId) {
  console.log("== settlement window open/entry/close/fund/execute");
  const now = Math.floor(Date.now() / 1000);
  const payeeBefore = await balanceOf(tokenId, payee.publicKey());
  const poolBefore = BigInt(await call(ids.settlementManager, "pool", [scvAddress(tokenId)]));

  const opened = await invoke(
    ids.settlementManager,
    "open_window",
    [
      scvAddress(deployer.publicKey()),
      scvAddress(tokenId),
      scvU64(now - 600),
      scvU64(now + 600),
    ],
    [deployer],
  );
  const windowId = BigInt(opened.returnValue);
  const entry = await invoke(
    ids.settlementManager,
    "add_entry",
    [
      scvAddress(deployer.publicKey()),
      scvU64(windowId),
      scvAddress(payee.publicKey()),
      scvI128(SETTLEMENT_AMOUNT),
    ],
    [deployer],
  );
  const closed = await invoke(
    ids.settlementManager,
    "close_window",
    [scvAddress(deployer.publicKey()), scvU64(windowId)],
    [deployer],
  );
  const funded = await invoke(
    ids.settlementManager,
    "fund",
    [scvAddress(payer.publicKey()), scvAddress(tokenId), scvI128(SETTLEMENT_AMOUNT)],
    [payer],
  );
  const executed = await invoke(
    ids.settlementManager,
    "execute",
    [scvAddress(deployer.publicKey()), scvU64(windowId)],
    [deployer],
  );
  const window = await call(ids.settlementManager, "get_window", [scvU64(windowId)]);
  if (statusText(window.status) !== "Executed") {
    throw new Error(`settlement window is ${statusText(window.status)}`);
  }
  if (BigInt(window.total) !== SETTLEMENT_AMOUNT) throw new Error("settlement total mismatch");
  const payeeAfter = await balanceOf(tokenId, payee.publicKey());
  if (payeeAfter - payeeBefore !== SETTLEMENT_AMOUNT) throw new Error("settlement payee delta mismatch");
  const poolAfter = BigInt(await call(ids.settlementManager, "pool", [scvAddress(tokenId)]));
  if (poolAfter !== poolBefore) throw new Error("settlement pool not restored after execute");
  const executeEvent = await findTxEvent(
    ids.settlementManager,
    executed.hash,
    "execute",
    executed.ledger,
  );
  const duplicate = await expectSimulationError(
    "duplicate settlement execution",
    ids.settlementManager,
    "execute",
    [scvAddress(deployer.publicKey()), scvU64(windowId)],
    deployer,
    /InvalidState|#8/,
  );

  return {
    windowId: String(windowId),
    total: String(SETTLEMENT_AMOUNT),
    payee: payee.publicKey(),
    openTxHash: opened.hash,
    openLedger: opened.ledger,
    entryTxHash: entry.hash,
    entryLedger: entry.ledger,
    closeTxHash: closed.hash,
    closeLedger: closed.ledger,
    fundTxHash: funded.hash,
    fundLedger: funded.ledger,
    executeTxHash: executed.hash,
    executeLedger: executed.ledger,
    status: statusText(window.status),
    payeeBefore: String(payeeBefore),
    payeeAfter: String(payeeAfter),
    poolBefore: String(poolBefore),
    poolAfter: String(poolAfter),
    executeEvent,
    duplicateExecuteRejected: duplicate,
  };
}

function writeEvidence(record) {
  fs.mkdirSync(path.dirname(OUT_FILE), { recursive: true });
  fs.writeFileSync(OUT_FILE, `${json(record)}\n`);
}

async function main() {
  for (const account of [deployer, merchant, treasury, payer, payee, arbiter, subscriber]) {
    await fund(account.publicKey());
  }
  const record = {
    network: "testnet",
    rpcUrl: RPC_URL,
    deployer: deployer.publicKey(),
    contracts: ids,
    deploymentRecord: path.relative(ROOT, DEPLOYMENTS),
    accounts: {
      merchant: merchant.publicKey(),
      treasury: treasury.publicKey(),
      payer: payer.publicKey(),
      payee: payee.publicKey(),
      arbiter: arbiter.publicKey(),
      subscriber: subscriber.publicKey(),
    },
    startedAt: new Date().toISOString(),
  };

  const token = await ensureToken();
  record.token = {
    assetCode: token.assetCode,
    issuer: token.issuer,
    contractId: token.tokenId,
    deployTxHash: token.deployTx,
    mintTxHashes: token.mintTxs,
  };
  record.initialize = await initializeContracts();
  writeEvidence(record);

  const reactivation = await runReactivation();
  record.reactivation = reactivation;
  const merchantId = BigInt(reactivation.merchantId);
  writeEvidence(record);

  const invoice = await runInvoice(token.tokenId, merchantId);
  record.invoiceMemoBinding = invoice;
  writeEvidence(record);

  record.checkoutMemoPayment = await runCheckoutMemoPayment(token.tokenId, merchantId);
  writeEvidence(record);

  record.refunds = await runRefunds(token.tokenId, invoice);
  writeEvidence(record);

  record.escrow = await runEscrow(token.tokenId);
  writeEvidence(record);

  record.subscription = await runSubscription(token.tokenId, merchantId);
  writeEvidence(record);

  record.settlement = await runSettlement(token.tokenId);
  record.verifiedAt = new Date().toISOString();
  writeEvidence(record);

  console.log(`\nlifecycle evidence recorded in ${path.relative(ROOT, OUT_FILE)}`);
  console.log(`merchant reactivation tx ${reactivation.reactivateTx}`);
  console.log(`invoice payment tx ${invoice.paymentTxHash}`);
  console.log(`checkout memo payment tx ${record.checkoutMemoPayment.paymentTxHash}`);
  console.log(`refund full approve tx ${record.refunds.full.approveTxHash}`);
  console.log(`escrow release tx ${record.escrow.release.releaseTxHash}`);
  console.log(`escrow resolve tx ${record.escrow.dispute.resolveTxHash}`);
  console.log(`subscription cancel tx ${record.subscription.cancelTxHash}`);
  console.log(`settlement execute tx ${record.settlement.executeTxHash}`);
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
