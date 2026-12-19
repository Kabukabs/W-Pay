//! Generates deterministic Soroban contract event fixtures for the indexer.
//!
//! The fixtures are produced by invoking the real contracts on the Soroban test
//! host and serializing each emitted event's topics and data as base64 XDR —
//! exactly the shape the indexer receives from RPC. A checked-in copy lives at
//! `apps/indexer/fixtures/contract-events.json`; both this crate's tests and CI
//! fail when the contracts emit a different topic/data layout than the snapshot.

#![allow(deprecated)]

extern crate std;

use serde::Serialize;
use soroban_sdk::testutils::{Events as _, Ledger as _};
use soroban_sdk::token::StellarAssetClient;
use soroban_sdk::xdr::{ContractEvent, ContractEventBody, Limits, ScVal, WriteXdr};
use soroban_sdk::{
    contract, contractimpl, symbol_short, Address, Bytes as SorobanBytes, Env, IntoVal, Map,
    String as SorobanString, Symbol,
};
use wpay_common::Role;

pub const SCHEMA_VERSION: u32 = 1;

const ADMIN: &str = "CCGYOKUS3JLE6FXCFB6IHE4EUNJD4VBHDNB4QKTIQQ6O4ADC7NI7IWE2";
const TREASURY: &str = "CBURNFDKNAPXFVWMZSUNUEMKPHFVHOTNZC5FEIES76IVLDKAPINPMI2J";
const OWNER: &str = "CAO2LBV4PQXE5WQDTDW4NCCAA3VWKNWKHZCG4EU6PZDYZX4YJHQ5CN5Q";
const SETTLEMENT: &str = "CCWXSUCAWJYHZ2KYHU2QA5XH3RH6S2D3NCUUQ5NO46YGTI2SPLYFE3WX";
const PAYER: &str = "CBHW4CWGGBL3I4J6M2XAQCJEH4UO5PBFC3CE53VKCPD7HZQIFEUPZPL3";
const PAYEE: &str = "CCRRMK7K5SRYXDFNMN44NCTZ4N6VM35G455UTTYR7JTVM3UKM46OW2UG";
const ARBITER: &str = "CDDTW2ABSPZHQ76CICN2ZXBRVBAIV5XXZ3PBCZUO2SYBG7ITCSR3S3I5";
const SUBSCRIBER: &str = "CDLF47XORGRPRBIQOQMZSR5AXUDOW6KQ3TXSW66FQEMTA7GFH64VZJWO";
const OPERATOR: &str = "CCEKHUDBLYYKA6SLNYAM7CHEZI5H27BCMICJTMNCDFYG6QLIY6O3S6PX";
const SETTLEMENT_ROTATED: &str = "CCTPDMEC2SZBKRIUYSNNWX5LNWK2Y7AN5CKMCVU2DOHTXNDN4QU7TCTW";

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub struct FixtureEvent {
    pub id: std::string::String,
    pub contract: std::string::String,
    pub kind: std::string::String,
    pub shape: std::string::String,
    pub topics: std::vec::Vec<std::string::String>,
    pub value: std::string::String,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub struct FixtureFile {
    pub schema_version: u32,
    pub generated_by: std::string::String,
    pub events: std::vec::Vec<FixtureEvent>,
}

pub fn fixture_json() -> std::string::String {
    let mut events = std::vec::Vec::new();
    collect_payment_router(&mut events);
    collect_refund_manager(&mut events);
    collect_escrow_manager(&mut events);
    collect_invoice_manager(&mut events);
    collect_subscription_manager(&mut events);
    collect_settlement_manager(&mut events);
    collect_merchant_registry(&mut events);
    collect_shape_corpus(&mut events);
    let file = FixtureFile {
        schema_version: SCHEMA_VERSION,
        generated_by: std::string::String::from("wpay-event-fixtures"),
        events,
    };
    let mut json = serde_json::to_string_pretty(&file).expect("fixture serialization");
    json.push('\n');
    json
}

fn actor(env: &Env, key: &str) -> Address {
    Address::from_str(env, key)
}

fn text(env: &Env, value: &str) -> SorobanString {
    SorobanString::from_str(env, value)
}

fn scval_shape(value: &ScVal) -> &'static str {
    match value {
        ScVal::Bool(_) => "bool",
        ScVal::Void => "void",
        ScVal::Error(_) => "error",
        ScVal::U32(_) => "u32",
        ScVal::I32(_) => "i32",
        ScVal::U64(_) => "u64",
        ScVal::I64(_) => "i64",
        ScVal::Timepoint(_) => "timepoint",
        ScVal::Duration(_) => "duration",
        ScVal::U128(_) => "u128",
        ScVal::I128(_) => "i128",
        ScVal::U256(_) => "u256",
        ScVal::I256(_) => "i256",
        ScVal::Bytes(_) => "bytes",
        ScVal::String(_) => "string",
        ScVal::Symbol(_) => "symbol",
        ScVal::Vec(_) => "vec",
        ScVal::Map(_) => "map",
        ScVal::Address(_) => "address",
        ScVal::ContractInstance(_) => "contract_instance",
        ScVal::LedgerKeyContractInstance => "ledger_key_contract_instance",
        ScVal::LedgerKeyNonce(_) => "ledger_key_nonce",
        ScVal::ExecutableTag(_) => "executable_tag",
    }
}

fn symbol_text(value: &ScVal) -> std::string::String {
    match value {
        ScVal::Symbol(sym) => {
            let bytes: std::vec::Vec<u8> = sym.clone().into();
            std::string::String::from_utf8_lossy(&bytes).into_owned()
        }
        _ => std::string::String::from("unknown"),
    }
}

fn encode(env: &Env, contract: &str, id: &str, event: &ContractEvent) -> FixtureEvent {
    let ContractEventBody::V0(body) = &event.body;
    assert!(!body.topics.is_empty(), "event {id} has no topics");
    let kind = symbol_text(&body.topics[0]);
    let topics = body
        .topics
        .iter()
        .map(|topic| {
            topic
                .to_xdr_base64(Limits::none())
                .expect("topic XDR encoding")
        })
        .collect();
    let value = body
        .data
        .to_xdr_base64(Limits::none())
        .expect("data XDR encoding");
    let _ = env;
    FixtureEvent {
        id: id.into(),
        contract: contract.into(),
        kind,
        shape: scval_shape(&body.data).into(),
        topics,
        value,
    }
}

fn capture(env: &Env, contract_id: &Address, id: &str, contract: &str) -> FixtureEvent {
    let events = env.events().all().filter_by_contract(contract_id);
    let emitted = events.events();
    assert_eq!(
        emitted.len(),
        1,
        "expected one event for {id}, got {}",
        emitted.len()
    );
    encode(env, contract, id, &emitted[0])
}

fn capture_kind(
    env: &Env,
    contract_id: &Address,
    id: &str,
    contract: &str,
    kind: &str,
) -> FixtureEvent {
    let events = env.events().all().filter_by_contract(contract_id);
    let emitted = events.events();
    let matched: std::vec::Vec<_> = emitted
        .iter()
        .filter(|event| {
            let ContractEventBody::V0(body) = &event.body;
            symbol_text(&body.topics[0]) == kind
        })
        .collect();
    assert_eq!(
        matched.len(),
        1,
        "expected one {kind} event for {id}, got {}",
        matched.len()
    );
    encode(env, contract, id, matched[0])
}

fn collect_payment_router(out: &mut std::vec::Vec<FixtureEvent>) {
    let env = Env::default();
    env.mock_all_auths();
    env.ledger().set_timestamp(1_000);
    let admin = actor(&env, ADMIN);
    let treasury = actor(&env, TREASURY);
    let owner = actor(&env, OWNER);
    let settlement = actor(&env, SETTLEMENT);
    let payer = actor(&env, PAYER);
    let operator = actor(&env, OPERATOR);

    let registry_id = env.register(merchant_registry::MerchantRegistry, ());
    let registry = merchant_registry::MerchantRegistryClient::new(&env, &registry_id);
    registry.initialize(&admin);
    registry.grant_role(&admin, &Role::Operator, &admin);
    let merchant_id = registry.register(&owner, &settlement, &text(&env, "Fixture Merchant"), &250);
    registry.approve(&admin, &merchant_id);

    let fee_id = env.register(fee_manager::FeeManager, ());
    let fee = fee_manager::FeeManagerClient::new(&env, &fee_id);
    fee.initialize(&admin, &treasury, &250u32);

    let router_id = env.register(payment_router::PaymentRouter, ());
    let router = payment_router::PaymentRouterClient::new(&env, &router_id);
    router.initialize(&admin, &registry_id, &fee_id, &treasury);
    router.grant_role(&admin, &Role::Operator, &operator);

    let sac = env.register_stellar_asset_contract_v2(admin.clone());
    let token = sac.address();
    StellarAssetClient::new(&env, &token).mint(&payer, &100_000);

    let payment_id = router.create_payment(
        &payer,
        &merchant_id,
        &token,
        &10_000,
        &text(&env, "FIXTURE-1"),
    );
    out.push(capture(
        &env,
        &router_id,
        "paymentRouter.payment",
        "paymentRouter",
    ));

    router.record_refund(&operator, &payment_id, &2_000);
    out.push(capture(
        &env,
        &router_id,
        "paymentRouter.refund",
        "paymentRouter",
    ));
}

fn collect_refund_manager(out: &mut std::vec::Vec<FixtureEvent>) {
    let env = Env::default();
    env.mock_all_auths();
    env.ledger().set_timestamp(1_000);
    let admin = actor(&env, ADMIN);
    let treasury = actor(&env, TREASURY);
    let owner = actor(&env, OWNER);
    let settlement = actor(&env, SETTLEMENT);
    let payer = actor(&env, PAYER);

    let registry_id = env.register(merchant_registry::MerchantRegistry, ());
    let registry = merchant_registry::MerchantRegistryClient::new(&env, &registry_id);
    registry.initialize(&admin);
    registry.grant_role(&admin, &Role::Operator, &admin);
    let merchant_id = registry.register(&owner, &settlement, &text(&env, "Fixture Merchant"), &250);
    registry.approve(&admin, &merchant_id);

    let fee_id = env.register(fee_manager::FeeManager, ());
    let fee = fee_manager::FeeManagerClient::new(&env, &fee_id);
    fee.initialize(&admin, &treasury, &250u32);

    let router_id = env.register(payment_router::PaymentRouter, ());
    let router = payment_router::PaymentRouterClient::new(&env, &router_id);
    router.initialize(&admin, &registry_id, &fee_id, &treasury);

    let refunds_id = env.register(refund_manager::RefundManager, ());
    let refunds = refund_manager::RefundManagerClient::new(&env, &refunds_id);
    refunds.initialize(&admin, &router_id, &registry_id);
    router.grant_role(&admin, &Role::Operator, &refunds_id);

    let sac = env.register_stellar_asset_contract_v2(admin.clone());
    let token = sac.address();
    StellarAssetClient::new(&env, &token).mint(&payer, &100_000);

    let payment_id = router.create_payment(
        &payer,
        &merchant_id,
        &token,
        &10_000,
        &text(&env, "FIXTURE-2"),
    );
    let refund_id = refunds.request(&payer, &payment_id, &500, &text(&env, "damaged"));
    out.push(capture(
        &env,
        &refunds_id,
        "refundManager.request",
        "refundManager",
    ));

    refunds.reject(&settlement, &refund_id, &text(&env, "declined"));
    out.push(capture(
        &env,
        &refunds_id,
        "refundManager.reject",
        "refundManager",
    ));

    let second_refund = refunds.request(&payer, &payment_id, &750, &text(&env, "late"));
    refunds.approve(&settlement, &second_refund);
    out.push(capture(
        &env,
        &refunds_id,
        "refundManager.approve",
        "refundManager",
    ));
}

fn collect_escrow_manager(out: &mut std::vec::Vec<FixtureEvent>) {
    let env = Env::default();
    env.mock_all_auths();
    env.ledger().set_timestamp(1_000);
    let admin = actor(&env, ADMIN);
    let payer = actor(&env, PAYER);
    let payee = actor(&env, PAYEE);
    let arbiter = actor(&env, ARBITER);

    let escrow_id = env.register(escrow_manager::EscrowManager, ());
    let escrow = escrow_manager::EscrowManagerClient::new(&env, &escrow_id);
    escrow.initialize(&admin);

    let sac = env.register_stellar_asset_contract_v2(admin.clone());
    let token = sac.address();
    StellarAssetClient::new(&env, &token).mint(&payer, &100_000);

    let released = escrow.create(&payer, &payee, &arbiter, &token, &1_000, &5_000);
    out.push(capture(
        &env,
        &escrow_id,
        "escrowManager.escrow",
        "escrowManager",
    ));
    escrow.release(&payer, &released);
    out.push(capture(
        &env,
        &escrow_id,
        "escrowManager.release",
        "escrowManager",
    ));

    let refunded = escrow.create(&payer, &payee, &arbiter, &token, &2_000, &5_000);
    escrow.refund(&payer, &refunded);
    out.push(capture(
        &env,
        &escrow_id,
        "escrowManager.refund",
        "escrowManager",
    ));

    let disputed = escrow.create(&payer, &payee, &arbiter, &token, &3_000, &5_000);
    escrow.dispute(&payer, &disputed);
    out.push(capture(
        &env,
        &escrow_id,
        "escrowManager.dispute",
        "escrowManager",
    ));
    escrow.resolve(&arbiter, &disputed, &true);
    out.push(capture(
        &env,
        &escrow_id,
        "escrowManager.resolve_release",
        "escrowManager",
    ));

    let disputed_refund = escrow.create(&payer, &payee, &arbiter, &token, &4_000, &5_000);
    escrow.dispute(&payee, &disputed_refund);
    escrow.resolve(&arbiter, &disputed_refund, &false);
    out.push(capture(
        &env,
        &escrow_id,
        "escrowManager.resolve_refund",
        "escrowManager",
    ));
}

fn collect_invoice_manager(out: &mut std::vec::Vec<FixtureEvent>) {
    let env = Env::default();
    env.mock_all_auths();
    env.ledger().set_timestamp(1_000);
    let admin = actor(&env, ADMIN);
    let treasury = actor(&env, TREASURY);
    let owner = actor(&env, OWNER);
    let settlement = actor(&env, SETTLEMENT);
    let payer = actor(&env, PAYER);

    let registry_id = env.register(merchant_registry::MerchantRegistry, ());
    let registry = merchant_registry::MerchantRegistryClient::new(&env, &registry_id);
    registry.initialize(&admin);
    registry.grant_role(&admin, &Role::Operator, &admin);
    let merchant_id = registry.register(&owner, &settlement, &text(&env, "Fixture Merchant"), &250);
    registry.approve(&admin, &merchant_id);

    let fee_id = env.register(fee_manager::FeeManager, ());
    let fee = fee_manager::FeeManagerClient::new(&env, &fee_id);
    fee.initialize(&admin, &treasury, &250u32);

    let router_id = env.register(payment_router::PaymentRouter, ());
    let router = payment_router::PaymentRouterClient::new(&env, &router_id);
    router.initialize(&admin, &registry_id, &fee_id, &treasury);

    let invoices_id = env.register(invoice_manager::InvoiceManager, ());
    let invoices = invoice_manager::InvoiceManagerClient::new(&env, &invoices_id);
    invoices.initialize(&admin, &router_id, &registry_id);

    let sac = env.register_stellar_asset_contract_v2(admin.clone());
    let token = sac.address();
    StellarAssetClient::new(&env, &token).mint(&payer, &100_000);

    let paid_invoice = invoices.create(
        &owner,
        &merchant_id,
        &token,
        &2_000,
        &5_000,
        &text(&env, "FIXTURE-INV"),
    );
    out.push(capture(
        &env,
        &invoices_id,
        "invoiceManager.invoice",
        "invoiceManager",
    ));
    invoices.pay(&payer, &paid_invoice);
    out.push(capture(
        &env,
        &invoices_id,
        "invoiceManager.paid",
        "invoiceManager",
    ));

    let cancelled_invoice = invoices.create(
        &owner,
        &merchant_id,
        &token,
        &3_000,
        &5_000,
        &text(&env, "CANCEL"),
    );
    invoices.cancel(&owner, &cancelled_invoice);
    out.push(capture(
        &env,
        &invoices_id,
        "invoiceManager.cancel",
        "invoiceManager",
    ));

    let expiring_invoice = invoices.create(
        &owner,
        &merchant_id,
        &token,
        &4_000,
        &1_500,
        &text(&env, "EXPIRE"),
    );
    env.ledger().set_timestamp(2_000);
    invoices.mark_expired(&expiring_invoice);
    out.push(capture(
        &env,
        &invoices_id,
        "invoiceManager.expire",
        "invoiceManager",
    ));
}

fn collect_subscription_manager(out: &mut std::vec::Vec<FixtureEvent>) {
    let env = Env::default();
    env.mock_all_auths();
    env.ledger().set_timestamp(1_000);
    let admin = actor(&env, ADMIN);
    let treasury = actor(&env, TREASURY);
    let owner = actor(&env, OWNER);
    let settlement = actor(&env, SETTLEMENT);
    let subscriber = actor(&env, SUBSCRIBER);

    let registry_id = env.register(merchant_registry::MerchantRegistry, ());
    let registry = merchant_registry::MerchantRegistryClient::new(&env, &registry_id);
    registry.initialize(&admin);
    registry.grant_role(&admin, &Role::Operator, &admin);
    let merchant_id = registry.register(&owner, &settlement, &text(&env, "Fixture Merchant"), &250);
    registry.approve(&admin, &merchant_id);

    let fee_id = env.register(fee_manager::FeeManager, ());
    let fee = fee_manager::FeeManagerClient::new(&env, &fee_id);
    fee.initialize(&admin, &treasury, &250u32);

    let subs_id = env.register(subscription_manager::SubscriptionManager, ());
    let subs = subscription_manager::SubscriptionManagerClient::new(&env, &subs_id);
    subs.initialize(&admin, &registry_id, &fee_id);

    let sac = env.register_stellar_asset_contract_v2(admin.clone());
    let token = sac.address();
    StellarAssetClient::new(&env, &token).mint(&subscriber, &100_000);

    let plan_id = subs.create_plan(&owner, &merchant_id, &token, &1_000, &100);
    out.push(capture(
        &env,
        &subs_id,
        "subscriptionManager.plan",
        "subscriptionManager",
    ));

    let sub_id = subs.subscribe(&subscriber, &plan_id, &3);
    out.push(capture(
        &env,
        &subs_id,
        "subscriptionManager.subscribe",
        "subscriptionManager",
    ));

    subs.set_plan_active(&owner, &plan_id, &false);
    out.push(capture(
        &env,
        &subs_id,
        "subscriptionManager.planact_false",
        "subscriptionManager",
    ));
    subs.set_plan_active(&owner, &plan_id, &true);
    out.push(capture(
        &env,
        &subs_id,
        "subscriptionManager.planact_true",
        "subscriptionManager",
    ));

    env.ledger().set_timestamp(1_100);
    subs.charge(&sub_id);
    out.push(capture(
        &env,
        &subs_id,
        "subscriptionManager.charge",
        "subscriptionManager",
    ));
    subs.cancel(&subscriber, &sub_id);
    out.push(capture(
        &env,
        &subs_id,
        "subscriptionManager.cancel",
        "subscriptionManager",
    ));

    // A one-cycle subscription lapses on its first charge; topping it up
    // reactivates it.
    let lapsed_id = subs.subscribe(&subscriber, &plan_id, &1);
    out.push(capture_kind(
        &env,
        &subs_id,
        "subscriptionManager.lapse",
        "subscriptionManager",
        "lapse",
    ));
    subs.top_up(&subscriber, &lapsed_id, &1);
    out.push(capture(
        &env,
        &subs_id,
        "subscriptionManager.topup",
        "subscriptionManager",
    ));
}

fn collect_settlement_manager(out: &mut std::vec::Vec<FixtureEvent>) {
    let env = Env::default();
    env.mock_all_auths();
    env.ledger().set_timestamp(1_000);
    let admin = actor(&env, ADMIN);
    let payer = actor(&env, PAYER);
    let payee = actor(&env, PAYEE);

    let settlement_id = env.register(settlement_manager::SettlementManager, ());
    let settlement = settlement_manager::SettlementManagerClient::new(&env, &settlement_id);
    settlement.initialize(&admin);
    settlement.grant_role(&admin, &Role::Operator, &admin);

    let sac = env.register_stellar_asset_contract_v2(admin.clone());
    let token = sac.address();
    StellarAssetClient::new(&env, &token).mint(&payer, &100_000);

    let window_id = settlement.open_window(&admin, &token, &0, &3_600);
    out.push(capture(
        &env,
        &settlement_id,
        "settlementManager.open",
        "settlementManager",
    ));

    settlement.add_entry(&admin, &window_id, &payee, &250);
    out.push(capture(
        &env,
        &settlement_id,
        "settlementManager.entry",
        "settlementManager",
    ));

    settlement.close_window(&admin, &window_id);
    out.push(capture(
        &env,
        &settlement_id,
        "settlementManager.close",
        "settlementManager",
    ));

    settlement.fund(&payer, &token, &500);
    out.push(capture(
        &env,
        &settlement_id,
        "settlementManager.fund",
        "settlementManager",
    ));

    settlement.execute(&admin, &window_id);
    out.push(capture(
        &env,
        &settlement_id,
        "settlementManager.execute",
        "settlementManager",
    ));

    let cancelled = settlement.open_window(&admin, &token, &0, &3_600);
    settlement.cancel(&admin, &cancelled);
    out.push(capture(
        &env,
        &settlement_id,
        "settlementManager.cancel",
        "settlementManager",
    ));
}

fn collect_merchant_registry(out: &mut std::vec::Vec<FixtureEvent>) {
    let env = Env::default();
    env.mock_all_auths();
    env.ledger().set_timestamp(1_000);
    let admin = actor(&env, ADMIN);
    let owner = actor(&env, OWNER);
    let settlement = actor(&env, SETTLEMENT);
    let rotated = actor(&env, SETTLEMENT_ROTATED);

    let registry_id = env.register(merchant_registry::MerchantRegistry, ());
    let registry = merchant_registry::MerchantRegistryClient::new(&env, &registry_id);
    registry.initialize(&admin);
    registry.grant_role(&admin, &Role::Operator, &admin);

    let id = registry.register(&owner, &settlement, &text(&env, "Fixture Merchant"), &250);
    out.push(capture(
        &env,
        &registry_id,
        "merchantRegistry.register",
        "merchantRegistry",
    ));

    registry.approve(&admin, &id);
    out.push(capture(
        &env,
        &registry_id,
        "merchantRegistry.approve",
        "merchantRegistry",
    ));

    registry.suspend(&admin, &id);
    out.push(capture(
        &env,
        &registry_id,
        "merchantRegistry.suspend",
        "merchantRegistry",
    ));

    registry.reactivate(&admin, &id);
    registry.update_settlement(&owner, &id, &rotated);
    out.push(capture(
        &env,
        &registry_id,
        "merchantRegistry.settle",
        "merchantRegistry",
    ));

    registry.close(&owner, &id);
    out.push(capture(
        &env,
        &registry_id,
        "merchantRegistry.close",
        "merchantRegistry",
    ));
}

#[contract]
pub struct ShapeEmitter;

#[contractimpl]
impl ShapeEmitter {
    fn publish_shape(env: &Env, variant: Symbol, data: soroban_sdk::Val) {
        env.events()
            .publish((symbol_short!("shape"), variant), data);
    }

    pub fn scalar(env: Env, value: i128) {
        Self::publish_shape(&env, Symbol::new(&env, "scalar"), value.into_val(&env));
    }

    pub fn map(env: Env, value: i128) {
        let mut data = Map::new(&env);
        data.set(Symbol::new(&env, "amount"), value);
        data.set(Symbol::new(&env, "fee"), 7i128);
        Self::publish_shape(&env, Symbol::new(&env, "map"), data.into_val(&env));
    }

    pub fn tuple(env: Env, id: u64, amount: i128, active: bool) {
        Self::publish_shape(
            &env,
            Symbol::new(&env, "tuple"),
            (id, amount, active).into_val(&env),
        );
    }

    pub fn bytes(env: Env, data: SorobanBytes) {
        Self::publish_shape(&env, Symbol::new(&env, "bytes"), data.into_val(&env));
    }

    pub fn large_i128(env: Env, value: i128) {
        Self::publish_shape(&env, Symbol::new(&env, "i128"), value.into_val(&env));
    }

    pub fn symbol(env: Env, value: Symbol) {
        Self::publish_shape(&env, Symbol::new(&env, "symbol"), value.into_val(&env));
    }

    pub fn optional_some(env: Env, value: u64) {
        let data: Option<u64> = Some(value);
        Self::publish_shape(&env, Symbol::new(&env, "optional"), data.into_val(&env));
    }

    pub fn optional_none(env: Env) {
        let data: Option<u64> = None;
        Self::publish_shape(&env, Symbol::new(&env, "optional"), data.into_val(&env));
    }
}

fn collect_shape_corpus(out: &mut std::vec::Vec<FixtureEvent>) {
    let env = Env::default();
    env.mock_all_auths();
    let id = env.register(ShapeEmitter, ());
    let emitter = ShapeEmitterClient::new(&env, &id);

    emitter.scalar(&-42i128);
    out.push(capture(&env, &id, "shape.scalar", "shape"));
    emitter.map(&123_456_789i128);
    out.push(capture(&env, &id, "shape.map", "shape"));
    emitter.tuple(&9u64, &5_000i128, &true);
    out.push(capture(&env, &id, "shape.tuple", "shape"));
    emitter.bytes(&SorobanBytes::from_slice(&env, &[0xde, 0xad, 0xbe, 0xef]));
    out.push(capture(&env, &id, "shape.bytes", "shape"));
    emitter.large_i128(&9_000_000_000_000_000_000i128);
    out.push(capture(&env, &id, "shape.i128", "shape"));
    emitter.symbol(&Symbol::new(&env, "payment"));
    out.push(capture(&env, &id, "shape.symbol", "shape"));
    emitter.optional_some(&42u64);
    out.push(capture(&env, &id, "shape.optional_some", "shape"));
    emitter.optional_none();
    out.push(capture(&env, &id, "shape.optional_none", "shape"));
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    fn checked_in_fixture_path() -> std::path::PathBuf {
        std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("../../../apps/indexer/fixtures/contract-events.json")
    }

    #[test]
    fn generation_is_deterministic() {
        assert_eq!(fixture_json(), fixture_json());
    }

    #[test]
    fn checked_in_fixture_matches_contract_events() {
        let path = checked_in_fixture_path();
        let actual = fixture_json();
        let expected = fs::read_to_string(&path).unwrap_or_else(|error| {
            panic!(
                "missing {}: {error}. Regenerate with:\n  cargo run --manifest-path packages/contracts/Cargo.toml -p wpay-event-fixtures --bin export-event-fixtures -- --output apps/indexer/fixtures/contract-events.json",
                path.display()
            )
        });
        assert_eq!(
            actual, expected,
            "contract event fixture drifted; regenerate with:\n  cargo run --manifest-path packages/contracts/Cargo.toml -p wpay-event-fixtures --bin export-event-fixtures -- --output apps/indexer/fixtures/contract-events.json"
        );
    }
}
