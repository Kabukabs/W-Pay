use super::*;
use soroban_sdk::testutils::{Address as _, Ledger as _};
use soroban_sdk::{BytesN, Env};

fn hash(env: &Env, byte: u8) -> BytesN<32> {
    BytesN::from_array(env, &[byte; 32])
}

fn setup(delay: u64) -> (Env, UpgradeManagerClient<'static>, Address, Address) {
    let env = Env::default();
    env.mock_all_auths();
    env.ledger().set_timestamp(1_000);
    let admin = Address::generate(&env);
    let target = Address::generate(&env);
    let id = env.register(UpgradeManager, ());
    let client = UpgradeManagerClient::new(&env, &id);
    client.initialize(&admin, &delay);
    (env, client, admin, target)
}

#[test]
fn delay_bounds_are_enforced() {
    let env = Env::default();
    env.mock_all_auths();
    let admin = Address::generate(&env);
    let id = env.register(UpgradeManager, ());
    let client = UpgradeManagerClient::new(&env, &id);
    assert_eq!(
        client.try_initialize(&admin, &(MIN_DELAY_SECS - 1)),
        Err(Ok(Error::InvalidInput))
    );
    assert_eq!(
        client.try_initialize(&admin, &(MAX_DELAY_SECS + 1)),
        Err(Ok(Error::InvalidInput))
    );
}

#[test]
fn execute_waits_for_timelock() {
    let (env, client, admin, target) = setup(MIN_DELAY_SECS);
    let wasm = hash(&env, 7);
    let executable_at = client.propose(&admin, &target, &wasm);
    assert_eq!(executable_at, 1_000 + MIN_DELAY_SECS);
    assert!(!client.is_ready());

    assert_eq!(
        client.try_execute(&admin, &target),
        Err(Ok(Error::TimelockNotElapsed))
    );

    env.ledger().set_timestamp(executable_at);
    assert!(client.is_ready());
    assert_eq!(client.execute(&admin, &target), wasm);
    assert_eq!(client.pending(), None);
    assert_eq!(client.approved(&target), Some(wasm.clone()));
    assert_eq!(
        client.try_execute(&admin, &target),
        Err(Ok(Error::NotFound))
    );
}

#[test]
fn wrong_target_cannot_execute_or_cancel() {
    let (env, client, admin, target) = setup(MIN_DELAY_SECS);
    let other = Address::generate(&env);
    let wasm = hash(&env, 3);
    let executable_at = client.propose(&admin, &target, &wasm);

    assert_eq!(
        client.try_execute(&admin, &other),
        Err(Ok(Error::Unauthorized))
    );
    assert_eq!(
        client.try_cancel(&admin, &other),
        Err(Ok(Error::Unauthorized))
    );
    env.ledger().set_timestamp(executable_at);
    assert_eq!(
        client.try_execute(&admin, &other),
        Err(Ok(Error::Unauthorized))
    );
    let pending = client.pending().unwrap();
    assert_eq!(pending.target, target);
    assert_eq!(pending.wasm_hash, wasm);
}

#[test]
fn cancel_clears_proposal_and_approval() {
    let (env, client, admin, target) = setup(MIN_DELAY_SECS);
    client.propose(&admin, &target, &hash(&env, 1));
    client.cancel(&admin, &target);
    assert_eq!(client.pending(), None);
    assert_eq!(client.try_cancel(&admin, &target), Err(Ok(Error::NotFound)));

    let wasm = hash(&env, 4);
    let executable_at = client.propose(&admin, &target, &wasm);
    env.ledger().set_timestamp(executable_at);
    client.execute(&admin, &target);
    assert_eq!(client.approved(&target), Some(wasm.clone()));
    client.cancel(&admin, &target);
    assert_eq!(client.approved(&target), None);
    assert_eq!(
        client.try_consume_upgrade(&target, &wasm),
        Err(Ok(Error::NotFound))
    );
}

#[test]
fn re_propose_restarts_the_timer() {
    let (env, client, admin, target) = setup(MIN_DELAY_SECS);
    client.propose(&admin, &target, &hash(&env, 1));
    env.ledger().set_timestamp(1_000 + MIN_DELAY_SECS - 1);
    let other = Address::generate(&env);
    let new_at = client.propose(&admin, &other, &hash(&env, 2));
    assert_eq!(new_at, 1_000 + MIN_DELAY_SECS - 1 + MIN_DELAY_SECS);
    assert_eq!(client.pending().unwrap().target, other);

    env.ledger().set_timestamp(1_000 + MIN_DELAY_SECS);
    assert_eq!(
        client.try_execute(&admin, &target),
        Err(Ok(Error::Unauthorized))
    );
    assert_eq!(
        client.try_execute(&admin, &other),
        Err(Ok(Error::TimelockNotElapsed))
    );
}

#[test]
fn only_admin_can_propose_execute_or_cancel() {
    let (env, client, _admin, target) = setup(MIN_DELAY_SECS);
    let stranger = Address::generate(&env);
    assert_eq!(
        client.try_propose(&stranger, &target, &hash(&env, 1)),
        Err(Ok(Error::Unauthorized))
    );
    assert_eq!(
        client.try_execute(&stranger, &target),
        Err(Ok(Error::Unauthorized))
    );
    assert_eq!(
        client.try_cancel(&stranger, &target),
        Err(Ok(Error::Unauthorized))
    );
}

#[test]
fn proposed_hash_is_visible() {
    let (env, client, admin, target) = setup(MIN_DELAY_SECS);
    let wasm = hash(&env, 9);
    client.propose(&admin, &target, &wasm);
    let pending = client.pending().unwrap();
    assert_eq!(pending.target, target);
    assert_eq!(pending.wasm_hash, wasm);
    assert_eq!(pending.proposed_at, 1_000);
    assert_eq!(pending.executable_at, 1_000 + MIN_DELAY_SECS);
}

#[test]
fn consume_requires_matching_hash_and_is_one_time() {
    let (env, client, admin, target) = setup(MIN_DELAY_SECS);
    let wasm = hash(&env, 8);
    let executable_at = client.propose(&admin, &target, &wasm);
    env.ledger().set_timestamp(executable_at);
    client.execute(&admin, &target);

    assert_eq!(
        client.try_consume_upgrade(&target, &hash(&env, 9)),
        Err(Ok(Error::InvalidInput))
    );
    assert_eq!(client.approved(&target), Some(wasm.clone()));
    client.consume_upgrade(&target, &wasm);
    assert_eq!(client.approved(&target), None);
    assert_eq!(
        client.try_consume_upgrade(&target, &wasm),
        Err(Ok(Error::NotFound))
    );
}

#[test]
fn upgrade_self_requires_pending_target_to_be_self() {
    let (env, client, admin, target) = setup(MIN_DELAY_SECS);
    let wasm = hash(&env, 5);
    let executable_at = client.propose(&admin, &target, &wasm);
    env.ledger().set_timestamp(executable_at);
    assert_eq!(
        client.try_upgrade_self(&admin),
        Err(Ok(Error::Unauthorized))
    );
    assert!(client.pending().is_some());
}
