use super::*;
use soroban_sdk::testutils::{Address as _, Ledger as _};
use soroban_sdk::token::{StellarAssetClient, TokenClient};
use soroban_sdk::Env;

struct World {
    env: Env,
    vault: TreasuryVaultClient<'static>,
    token: Address,
    admin: Address,
    funder: Address,
    recipient: Address,
}

fn world() -> World {
    let env = Env::default();
    env.mock_all_auths();
    env.ledger().set_timestamp(1_000);
    let admin = Address::generate(&env);
    let funder = Address::generate(&env);
    let id = env.register(TreasuryVault, ());
    let vault = TreasuryVaultClient::new(&env, &id);
    vault.initialize(&admin);

    let sac = env.register_stellar_asset_contract_v2(admin.clone());
    let token = sac.address();
    StellarAssetClient::new(&env, &token).mint(&funder, &10_000);

    let recipient = Address::generate(&env);
    World {
        env,
        vault,
        token,
        admin,
        funder,
        recipient,
    }
}

fn set_threshold_now(w: &World, amount: i128) {
    w.vault.set_threshold(&w.admin, &w.token, &amount);
    w.env
        .ledger()
        .set_timestamp(w.env.ledger().timestamp() + TIMELOCK_SECS);
    w.vault.execute_threshold_change(&w.admin, &w.token);
}

#[test]
fn deposit_and_small_withdrawal() {
    let w = world();
    assert_eq!(w.vault.deposit(&w.funder, &w.token, &1_000), 1_000);
    assert_eq!(w.vault.balance(&w.token), 1_000);

    set_threshold_now(&w, 500);
    w.vault.withdraw(&w.admin, &w.token, &w.recipient, &400);
    assert_eq!(w.vault.balance(&w.token), 600);
    assert_eq!(
        TokenClient::new(&w.env, &w.token).balance(&w.recipient),
        400
    );
}

#[test]
fn large_withdrawal_requires_timelock() {
    let w = world();
    w.vault.deposit(&w.funder, &w.token, &1_000);
    set_threshold_now(&w, 500);
    assert_eq!(
        w.vault.try_withdraw(&w.admin, &w.token, &w.recipient, &501),
        Err(Ok(Error::TimelockActive))
    );

    let id = w
        .vault
        .schedule_withdrawal(&w.admin, &w.token, &w.recipient, &1_000);
    assert_eq!(
        w.vault.try_execute_withdrawal(&w.admin, &id),
        Err(Ok(Error::TimelockNotElapsed))
    );

    w.env
        .ledger()
        .set_timestamp(w.env.ledger().timestamp() + TIMELOCK_SECS);
    w.vault.execute_withdrawal(&w.admin, &id);
    assert_eq!(w.vault.balance(&w.token), 0);
    assert_eq!(
        TokenClient::new(&w.env, &w.token).balance(&w.recipient),
        1_000
    );
    assert_eq!(
        w.vault.get_withdrawal(&id).status,
        WithdrawalStatus::Executed
    );
    assert_eq!(
        w.vault.try_execute_withdrawal(&w.admin, &id),
        Err(Ok(Error::InvalidState))
    );
}

#[test]
fn cancelled_withdrawal_cannot_execute() {
    let w = world();
    w.vault.deposit(&w.funder, &w.token, &1_000);
    let id = w
        .vault
        .schedule_withdrawal(&w.admin, &w.token, &w.recipient, &500);
    w.vault.cancel_withdrawal(&w.admin, &id);
    w.env
        .ledger()
        .set_timestamp(w.env.ledger().timestamp() + TIMELOCK_SECS);
    assert_eq!(
        w.vault.try_execute_withdrawal(&w.admin, &id),
        Err(Ok(Error::InvalidState))
    );
}

#[test]
fn cannot_withdraw_more_than_balance() {
    let w = world();
    w.vault.deposit(&w.funder, &w.token, &100);
    assert_eq!(
        w.vault
            .try_schedule_withdrawal(&w.admin, &w.token, &w.recipient, &101),
        Err(Ok(Error::InsufficientFunds))
    );
}

#[test]
fn non_admin_cannot_withdraw() {
    let w = world();
    w.vault.deposit(&w.funder, &w.token, &100);
    let stranger = Address::generate(&w.env);
    assert_eq!(
        w.vault.try_withdraw(&stranger, &w.token, &w.recipient, &1),
        Err(Ok(Error::Unauthorized))
    );
    assert_eq!(
        w.vault
            .try_schedule_withdrawal(&stranger, &w.token, &w.recipient, &1),
        Err(Ok(Error::Unauthorized))
    );
}

#[test]
fn pause_blocks_outflows_but_not_deposits() {
    let w = world();
    set_threshold_now(&w, 1_000);
    w.vault.deposit(&w.funder, &w.token, &100);
    w.vault.set_paused(&w.admin, &true);
    assert_eq!(
        w.vault.try_withdraw(&w.admin, &w.token, &w.recipient, &10),
        Err(Ok(Error::Paused))
    );
    // Deposits still work during an incident.
    assert_eq!(w.vault.deposit(&w.funder, &w.token, &100), 200);
}

#[test]
fn negative_threshold_rejected() {
    let w = world();
    assert_eq!(
        w.vault.try_set_threshold(&w.admin, &w.token, &-1),
        Err(Ok(Error::InvalidInput))
    );
}

#[test]
fn raising_threshold_is_timelocked_and_cannot_enable_immediate_withdrawal() {
    let w = world();
    w.vault.deposit(&w.funder, &w.token, &1_000);

    // Raising from the initial zero threshold must not take effect immediately.
    w.vault.set_threshold(&w.admin, &w.token, &1_000);
    assert_eq!(w.vault.threshold(&w.token), 0);
    let pending = w.vault.pending_threshold(&w.token).unwrap();
    assert_eq!(pending.amount, 1_000);
    assert_eq!(pending.execute_after, 1_000 + TIMELOCK_SECS);

    // The compromised-admin bypass: raise then withdraw in the next call.
    assert_eq!(
        w.vault
            .try_withdraw(&w.admin, &w.token, &w.recipient, &1_000),
        Err(Ok(Error::TimelockActive))
    );
    assert_eq!(
        w.vault.try_execute_threshold_change(&w.admin, &w.token),
        Err(Ok(Error::TimelockNotElapsed))
    );

    // Rejection at the exact boundary keeps the old threshold effective.
    w.env.ledger().set_timestamp(1_000 + TIMELOCK_SECS - 1);
    assert_eq!(
        w.vault.try_execute_threshold_change(&w.admin, &w.token),
        Err(Ok(Error::TimelockNotElapsed))
    );

    w.env.ledger().set_timestamp(1_000 + TIMELOCK_SECS);
    w.vault.execute_threshold_change(&w.admin, &w.token);
    assert_eq!(w.vault.threshold(&w.token), 1_000);
    assert!(w.vault.pending_threshold(&w.token).is_none());

    // Once the timelock has elapsed the new threshold applies normally.
    w.vault.withdraw(&w.admin, &w.token, &w.recipient, &400);
    assert_eq!(w.vault.balance(&w.token), 600);
}

#[test]
fn pending_threshold_increase_can_be_cancelled() {
    let w = world();
    w.vault.deposit(&w.funder, &w.token, &1_000);
    w.vault.set_threshold(&w.admin, &w.token, &1_000);
    assert!(w.vault.pending_threshold(&w.token).is_some());

    w.vault.cancel_threshold_change(&w.admin, &w.token);
    assert!(w.vault.pending_threshold(&w.token).is_none());
    assert_eq!(
        w.vault.try_cancel_threshold_change(&w.admin, &w.token),
        Err(Ok(Error::NotFound))
    );

    w.env.ledger().set_timestamp(1_000 + TIMELOCK_SECS);
    assert_eq!(
        w.vault.try_execute_threshold_change(&w.admin, &w.token),
        Err(Ok(Error::NotFound))
    );
    assert_eq!(w.vault.threshold(&w.token), 0);
    assert_eq!(
        w.vault
            .try_withdraw(&w.admin, &w.token, &w.recipient, &1_000),
        Err(Ok(Error::TimelockActive))
    );
}

#[test]
fn threshold_decreases_apply_immediately_and_clear_pending_increase() {
    let w = world();
    set_threshold_now(&w, 1_000);
    w.vault.deposit(&w.funder, &w.token, &1_000);
    w.vault.set_threshold(&w.admin, &w.token, &2_000);
    assert!(w.vault.pending_threshold(&w.token).is_some());
    assert_eq!(w.vault.threshold(&w.token), 1_000);

    // Lowering below the current effective threshold is immediate and cancels
    // the pending increase.
    w.vault.set_threshold(&w.admin, &w.token, &100);
    assert_eq!(w.vault.threshold(&w.token), 100);
    assert!(w.vault.pending_threshold(&w.token).is_none());
    assert_eq!(
        w.vault.try_withdraw(&w.admin, &w.token, &w.recipient, &101),
        Err(Ok(Error::TimelockActive))
    );
    w.vault.withdraw(&w.admin, &w.token, &w.recipient, &100);

    // Setting the same value is a no-op update rather than scheduling a delay.
    w.vault.set_threshold(&w.admin, &w.token, &100);
    assert_eq!(w.vault.threshold(&w.token), 100);
    assert!(w.vault.pending_threshold(&w.token).is_none());
}

#[test]
fn threshold_changes_are_bounded_and_admin_only() {
    let w = world();
    let stranger = Address::generate(&w.env);
    assert_eq!(
        w.vault.try_set_threshold(&stranger, &w.token, &100),
        Err(Ok(Error::Unauthorized))
    );
    assert_eq!(
        w.vault.try_execute_threshold_change(&stranger, &w.token),
        Err(Ok(Error::Unauthorized))
    );
    assert_eq!(
        w.vault.try_cancel_threshold_change(&stranger, &w.token),
        Err(Ok(Error::Unauthorized))
    );
    assert_eq!(
        w.vault.try_set_threshold(&w.admin, &w.token, &-1),
        Err(Ok(Error::InvalidInput))
    );
    assert_eq!(
        w.vault
            .try_set_threshold(&w.admin, &w.token, &(MAX_THRESHOLD + 1)),
        Err(Ok(Error::LimitExceeded))
    );
    assert_eq!(
        w.vault.try_set_threshold(&w.admin, &w.token, &i128::MAX),
        Err(Ok(Error::LimitExceeded))
    );

    // The upper bound itself is accepted (and still timelocked when raising).
    w.vault.set_threshold(&w.admin, &w.token, &MAX_THRESHOLD);
    assert_eq!(
        w.vault.pending_threshold(&w.token).unwrap().amount,
        MAX_THRESHOLD
    );
}
