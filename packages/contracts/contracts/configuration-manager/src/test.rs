use super::*;
use soroban_sdk::testutils::{Address as _, Events as _};
use soroban_sdk::{Address, BytesN, Env, Symbol};

fn setup() -> (Env, ConfigurationManagerClient<'static>, Address) {
    let env = Env::default();
    env.mock_all_auths();
    let admin = Address::generate(&env);
    let id = env.register(ConfigurationManager, ());
    let client = ConfigurationManagerClient::new(&env, &id);
    client.initialize(&admin);
    (env, client, admin)
}

fn symbol(env: &Env, text: &str) -> Symbol {
    Symbol::new(env, text)
}

#[test]
fn set_and_get_typed_values() {
    let (env, client, admin) = setup();
    let treasury = Address::generate(&env);

    client.set(&admin, &ConfigKey::PlatformFeeBps, &ConfigValue::U32(250));
    client.set(
        &admin,
        &ConfigKey::Treasury,
        &ConfigValue::Address(treasury.clone()),
    );

    assert_eq!(client.get_u32(&ConfigKey::PlatformFeeBps), 250);
    assert_eq!(client.get_address(&ConfigKey::Treasury), treasury);
    assert_eq!(client.version(), 3); // init + two writes
}

#[test]
fn missing_key_is_not_found() {
    let (_env, client, _admin) = setup();
    assert_eq!(
        client.try_get_u32(&ConfigKey::PlatformFeeBps),
        Err(Ok(Error::NotFound))
    );
    assert!(client.get(&ConfigKey::PlatformFeeBps).is_none());
}

#[test]
fn type_mismatch_is_reported() {
    let (_, client, admin) = setup();
    client.set(
        &admin,
        &ConfigKey::MinPaymentAmount,
        &ConfigValue::I128(100),
    );
    assert_eq!(
        client.try_get_u32(&ConfigKey::MinPaymentAmount),
        Err(Ok(Error::InvalidInput))
    );
}

#[test]
fn fee_ceiling_is_enforced() {
    let (_env, client, admin) = setup();
    assert_eq!(
        client.try_set(
            &admin,
            &ConfigKey::PlatformFeeBps,
            &ConfigValue::U32(ABSOLUTE_MAX_FEE_BPS + 1)
        ),
        Err(Ok(Error::LimitExceeded))
    );
    assert_eq!(
        client.try_set(
            &admin,
            &ConfigKey::MaxFeeBps,
            &ConfigValue::U32(ABSOLUTE_MAX_FEE_BPS + 1)
        ),
        Err(Ok(Error::LimitExceeded))
    );
}

#[test]
fn non_admin_cannot_write() {
    let (env, client, _admin) = setup();
    let stranger = Address::generate(&env);
    assert_eq!(
        client.try_set(&stranger, &ConfigKey::PlatformFeeBps, &ConfigValue::U32(1)),
        Err(Ok(Error::Unauthorized))
    );
}

#[test]
fn negative_minimum_payment_rejected() {
    let (_env, client, admin) = setup();
    assert_eq!(
        client.try_set(&admin, &ConfigKey::MinPaymentAmount, &ConfigValue::I128(-1)),
        Err(Ok(Error::InvalidInput))
    );
}

#[test]
fn every_known_key_accepts_its_expected_variant_and_boundaries() {
    let (env, client, admin) = setup();
    let address = Address::generate(&env);

    client.set(&admin, &ConfigKey::PlatformFeeBps, &ConfigValue::U32(0));
    client.set(
        &admin,
        &ConfigKey::PlatformFeeBps,
        &ConfigValue::U32(ABSOLUTE_MAX_FEE_BPS),
    );
    assert_eq!(
        client.get_u32(&ConfigKey::PlatformFeeBps),
        ABSOLUTE_MAX_FEE_BPS
    );

    client.set(&admin, &ConfigKey::MaxFeeBps, &ConfigValue::U32(0));
    client.set(
        &admin,
        &ConfigKey::MaxFeeBps,
        &ConfigValue::U32(ABSOLUTE_MAX_FEE_BPS),
    );
    assert_eq!(client.get_u32(&ConfigKey::MaxFeeBps), ABSOLUTE_MAX_FEE_BPS);

    for key in [
        ConfigKey::Treasury,
        ConfigKey::PriceOracle,
        ConfigKey::EmergencyPause,
    ] {
        client.set(&admin, &key, &ConfigValue::Address(address.clone()));
        assert_eq!(client.get_address(&key), address);
    }

    client.set(
        &admin,
        &ConfigKey::SettlementWindowSecs,
        &ConfigValue::U64(MIN_SETTLEMENT_WINDOW_SECS),
    );
    assert_eq!(
        client.get(&ConfigKey::SettlementWindowSecs),
        Some(ConfigValue::U64(MIN_SETTLEMENT_WINDOW_SECS))
    );
    client.set(
        &admin,
        &ConfigKey::SettlementWindowSecs,
        &ConfigValue::U64(MAX_SETTLEMENT_WINDOW_SECS),
    );
    assert_eq!(
        client.get(&ConfigKey::SettlementWindowSecs),
        Some(ConfigValue::U64(MAX_SETTLEMENT_WINDOW_SECS))
    );

    client.set(&admin, &ConfigKey::MinPaymentAmount, &ConfigValue::I128(0));
    assert_eq!(client.get_i128(&ConfigKey::MinPaymentAmount), 0);
    client.set(
        &admin,
        &ConfigKey::MinPaymentAmount,
        &ConfigValue::I128(MAX_MIN_PAYMENT_AMOUNT),
    );
    assert_eq!(
        client.get_i128(&ConfigKey::MinPaymentAmount),
        MAX_MIN_PAYMENT_AMOUNT
    );
}

#[test]
fn known_keys_reject_wrong_variants() {
    let (env, client, admin) = setup();
    let address = Address::generate(&env);
    let bytes = BytesN::from_array(&env, &[7u8; 32]);
    let sym = symbol(&env, "custom");

    let wrong_for_fee = [
        ConfigValue::U64(1),
        ConfigValue::I128(1),
        ConfigValue::Bool(true),
        ConfigValue::Address(address.clone()),
        ConfigValue::Symbol(sym.clone()),
        ConfigValue::Bytes32(bytes.clone()),
    ];
    for value in wrong_for_fee.iter() {
        assert_eq!(
            client.try_set(&admin, &ConfigKey::PlatformFeeBps, value),
            Err(Ok(Error::InvalidInput))
        );
        assert_eq!(
            client.try_set(&admin, &ConfigKey::MaxFeeBps, value),
            Err(Ok(Error::InvalidInput))
        );
    }

    let wrong_for_window = [
        ConfigValue::U32(1),
        ConfigValue::I128(1),
        ConfigValue::Bool(true),
        ConfigValue::Address(address.clone()),
        ConfigValue::Symbol(sym.clone()),
        ConfigValue::Bytes32(bytes.clone()),
    ];
    for value in wrong_for_window.iter() {
        assert_eq!(
            client.try_set(&admin, &ConfigKey::SettlementWindowSecs, value),
            Err(Ok(Error::InvalidInput))
        );
    }

    let wrong_for_amount = [
        ConfigValue::U32(1),
        ConfigValue::U64(1),
        ConfigValue::Bool(true),
        ConfigValue::Address(address),
        ConfigValue::Symbol(sym.clone()),
        ConfigValue::Bytes32(bytes.clone()),
    ];
    for value in wrong_for_amount.iter() {
        assert_eq!(
            client.try_set(&admin, &ConfigKey::MinPaymentAmount, value),
            Err(Ok(Error::InvalidInput))
        );
    }

    // Address keys reject every non-address variant.
    let non_address = [
        ConfigValue::U32(1),
        ConfigValue::U64(1),
        ConfigValue::I128(1),
        ConfigValue::Bool(false),
        ConfigValue::Symbol(sym),
        ConfigValue::Bytes32(bytes),
    ];
    for key in [
        ConfigKey::Treasury,
        ConfigKey::PriceOracle,
        ConfigKey::EmergencyPause,
    ] {
        for value in non_address.iter() {
            assert_eq!(
                client.try_set(&admin, &key, value),
                Err(Ok(Error::InvalidInput))
            );
        }
    }
}

#[test]
fn numeric_bounds_are_enforced_for_every_numeric_key() {
    let (env, client, admin) = setup();

    // The exact bypass from issue #42: an I128 under a fee key must not skip
    // validation or be stored.
    assert_eq!(
        client.try_set(
            &admin,
            &ConfigKey::PlatformFeeBps,
            &ConfigValue::I128(999_999_999)
        ),
        Err(Ok(Error::InvalidInput))
    );
    assert_eq!(
        client.try_set(
            &admin,
            &ConfigKey::MaxFeeBps,
            &ConfigValue::I128(999_999_999)
        ),
        Err(Ok(Error::InvalidInput))
    );
    assert!(!client.has(&ConfigKey::PlatformFeeBps));
    assert!(!client.has(&ConfigKey::MaxFeeBps));

    assert_eq!(
        client.try_set(
            &admin,
            &ConfigKey::SettlementWindowSecs,
            &ConfigValue::U64(0)
        ),
        Err(Ok(Error::InvalidInput))
    );
    assert_eq!(
        client.try_set(
            &admin,
            &ConfigKey::SettlementWindowSecs,
            &ConfigValue::U64(MAX_SETTLEMENT_WINDOW_SECS + 1)
        ),
        Err(Ok(Error::LimitExceeded))
    );

    assert_eq!(
        client.try_set(&admin, &ConfigKey::MinPaymentAmount, &ConfigValue::I128(-1)),
        Err(Ok(Error::InvalidInput))
    );
    assert_eq!(
        client.try_set(
            &admin,
            &ConfigKey::MinPaymentAmount,
            &ConfigValue::I128(MAX_MIN_PAYMENT_AMOUNT + 1)
        ),
        Err(Ok(Error::LimitExceeded))
    );

    let address = Address::generate(&env);
    assert_eq!(
        client.try_set(&admin, &ConfigKey::Treasury, &ConfigValue::Bool(true)),
        Err(Ok(Error::InvalidInput))
    );
    assert_eq!(
        client.try_set(
            &admin,
            &ConfigKey::SettlementWindowSecs,
            &ConfigValue::Address(address)
        ),
        Err(Ok(Error::InvalidInput))
    );
}

#[test]
fn custom_keys_are_rejected_without_a_schema() {
    let (env, client, admin) = setup();
    let key = ConfigKey::Custom(symbol(&env, "feature"));
    let values = [
        ConfigValue::U32(1),
        ConfigValue::Bool(true),
        ConfigValue::Address(Address::generate(&env)),
    ];
    for value in values.iter() {
        assert_eq!(
            client.try_set(&admin, &key, value),
            Err(Ok(Error::InvalidInput))
        );
    }
    assert!(!client.has(&key));
}

#[test]
fn rejected_writes_leave_state_version_and_events_unchanged() {
    let (env, client, admin) = setup();
    client.set(&admin, &ConfigKey::PlatformFeeBps, &ConfigValue::U32(250));
    let version = client.version();

    let _ = env.events().all();
    assert_eq!(
        client.try_set(
            &admin,
            &ConfigKey::PlatformFeeBps,
            &ConfigValue::U32(ABSOLUTE_MAX_FEE_BPS + 1)
        ),
        Err(Ok(Error::LimitExceeded))
    );
    assert_eq!(env.events().all().events().len(), 0);
    assert_eq!(
        client.try_set(
            &admin,
            &ConfigKey::PlatformFeeBps,
            &ConfigValue::I128(999_999_999)
        ),
        Err(Ok(Error::InvalidInput))
    );
    assert_eq!(env.events().all().events().len(), 0);
    assert_eq!(
        client.try_set(
            &admin,
            &ConfigKey::SettlementWindowSecs,
            &ConfigValue::U64(0)
        ),
        Err(Ok(Error::InvalidInput))
    );
    assert_eq!(env.events().all().events().len(), 0);

    // Only the earlier successful write is observable.
    assert_eq!(client.get_u32(&ConfigKey::PlatformFeeBps), 250);
    assert!(!client.has(&ConfigKey::SettlementWindowSecs));
    assert_eq!(client.version(), version);
}
