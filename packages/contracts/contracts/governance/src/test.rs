use super::*;
use soroban_sdk::testutils::{Address as _, Events as _, Ledger as _};
use soroban_sdk::{BytesN, Env, String};

struct World {
    env: Env,
    gov: GovernanceClient<'static>,
    admin: Address,
    alice: Address,
    bob: Address,
    payload: BytesN<32>,
}

fn world() -> World {
    let env = Env::default();
    env.mock_all_auths();
    env.ledger().set_timestamp(1_000);
    let admin = Address::generate(&env);
    let alice = Address::generate(&env);
    let bob = Address::generate(&env);
    let id = env.register(Governance, ());
    let gov = GovernanceClient::new(&env, &id);
    gov.initialize(&admin, &1_000, &2);
    gov.add_member(&admin, &alice);
    gov.add_member(&admin, &bob);
    let payload = BytesN::from_array(&env, &[3u8; 32]);
    World {
        env,
        gov,
        admin,
        alice,
        bob,
        payload,
    }
}

fn describe(env: &Env, text: &str) -> String {
    String::from_str(env, text)
}

#[test]
fn proposal_passes_with_quorum_and_majority() {
    let w = world();
    let id = w
        .gov
        .propose(&w.alice, &w.payload, &describe(&w.env, "raise fee cap"));
    assert_eq!(w.gov.proposal_count(), 1);

    w.gov.vote(&w.alice, &id, &true);
    w.gov.vote(&w.bob, &id, &true);
    assert_eq!(w.gov.try_finalize(&id), Err(Ok(Error::InvalidState)));

    w.env.ledger().set_timestamp(2_000);
    assert_eq!(w.gov.finalize(&id), ProposalStatus::Passed);
    w.gov.mark_executed(&w.admin, &id, &w.payload);
    assert_eq!(w.gov.get(&id).status, ProposalStatus::Executed);
}

#[test]
fn quorum_is_required() {
    let w = world();
    let id = w.gov.propose(&w.alice, &w.payload, &describe(&w.env, "x"));
    w.gov.vote(&w.alice, &id, &true);
    w.env.ledger().set_timestamp(2_000);
    assert_eq!(w.gov.finalize(&id), ProposalStatus::Rejected);
}

#[test]
fn majority_must_be_strict() {
    let w = world();
    let id = w.gov.propose(&w.alice, &w.payload, &describe(&w.env, "x"));
    w.gov.add_member(&w.admin, &Address::generate(&w.env));
    let carol = w.gov.members().get(2).unwrap();
    w.gov.vote(&w.alice, &id, &true);
    w.gov.vote(&w.bob, &id, &false);
    w.gov.vote(&carol, &id, &true);
    w.env.ledger().set_timestamp(2_000);
    // 2 for, 1 against, quorum 2: passes.
    assert_eq!(w.gov.finalize(&id), ProposalStatus::Passed);
}

#[test]
fn one_vote_per_member() {
    let w = world();
    let id = w.gov.propose(&w.alice, &w.payload, &describe(&w.env, "x"));
    w.gov.vote(&w.alice, &id, &true);
    assert_eq!(
        w.gov.try_vote(&w.alice, &id, &false),
        Err(Ok(Error::AlreadyVoted))
    );
    assert!(w.gov.has_voted(&id, &w.alice));
}

#[test]
fn non_members_cannot_propose_or_vote() {
    let w = world();
    let stranger = Address::generate(&w.env);
    assert_eq!(
        w.gov
            .try_propose(&stranger, &w.payload, &describe(&w.env, "x")),
        Err(Ok(Error::Unauthorized))
    );
    let id = w.gov.propose(&w.alice, &w.payload, &describe(&w.env, "x"));
    assert_eq!(
        w.gov.try_vote(&stranger, &id, &true),
        Err(Ok(Error::Unauthorized))
    );
}

#[test]
fn voting_closes_at_deadline() {
    let w = world();
    let id = w.gov.propose(&w.alice, &w.payload, &describe(&w.env, "x"));
    w.env.ledger().set_timestamp(2_000);
    assert_eq!(
        w.gov.try_vote(&w.bob, &id, &true),
        Err(Ok(Error::InvalidState))
    );
}

#[test]
fn cancelled_proposal_cannot_be_voted_or_finalized() {
    let w = world();
    let id = w.gov.propose(&w.alice, &w.payload, &describe(&w.env, "x"));
    w.gov.cancel(&w.admin, &id);
    assert_eq!(
        w.gov.try_vote(&w.alice, &id, &true),
        Err(Ok(Error::InvalidState))
    );
    w.env.ledger().set_timestamp(2_000);
    assert_eq!(w.gov.try_finalize(&id), Err(Ok(Error::InvalidState)));
}

#[test]
fn only_passed_proposals_can_be_marked_executed() {
    let w = world();
    let id = w.gov.propose(&w.alice, &w.payload, &describe(&w.env, "x"));
    assert_eq!(
        w.gov.try_mark_executed(&w.admin, &id, &w.payload),
        Err(Ok(Error::InvalidState))
    );
}

#[test]
fn membership_is_capped_and_unique() {
    let w = world();
    assert_eq!(
        w.gov.try_add_member(&w.admin, &w.alice),
        Err(Ok(Error::AlreadyExists))
    );
    w.gov.remove_member(&w.admin, &w.bob);
    assert!(!w.gov.is_member(&w.bob));
    assert_eq!(w.gov.member_count(), 1);
}

#[test]
fn init_validates_parameters() {
    let env = Env::default();
    env.mock_all_auths();
    let admin = Address::generate(&env);
    let id = env.register(Governance, ());
    let gov = GovernanceClient::new(&env, &id);
    assert_eq!(
        gov.try_initialize(&admin, &0, &1),
        Err(Ok(Error::InvalidInput))
    );
    assert_eq!(
        gov.try_initialize(&admin, &100, &0),
        Err(Ok(Error::InvalidInput))
    );
    assert_eq!(
        gov.try_initialize(&admin, &(MIN_VOTING_PERIOD_SECS - 1), &1),
        Err(Ok(Error::InvalidInput))
    );
    assert_eq!(
        gov.try_initialize(&admin, &(MAX_VOTING_PERIOD_SECS + 1), &1),
        Err(Ok(Error::InvalidInput))
    );
    assert_eq!(
        gov.try_initialize(&admin, &1_000, &(MAX_MEMBERS + 1)),
        Err(Ok(Error::InvalidInput))
    );
}

#[test]
fn bounds_accept_boundary_values() {
    let env = Env::default();
    env.mock_all_auths();
    let admin = Address::generate(&env);

    let id = env.register(Governance, ());
    let gov = GovernanceClient::new(&env, &id);
    gov.initialize(&admin, &MIN_VOTING_PERIOD_SECS, &MIN_QUORUM);
    assert_eq!(gov.voting_period(), MIN_VOTING_PERIOD_SECS);
    assert_eq!(gov.quorum(), MIN_QUORUM);

    let id = env.register(Governance, ());
    let gov = GovernanceClient::new(&env, &id);
    gov.initialize(&admin, &MAX_VOTING_PERIOD_SECS, &MAX_MEMBERS);
    assert_eq!(gov.voting_period(), MAX_VOTING_PERIOD_SECS);
    assert_eq!(gov.quorum(), MAX_MEMBERS);
}

#[test]
fn setters_are_admin_only_validated_and_emitted() {
    let w = world();
    let stranger = Address::generate(&w.env);

    assert_eq!(
        w.gov.try_set_voting_period(&stranger, &2_000),
        Err(Ok(Error::Unauthorized))
    );
    assert_eq!(
        w.gov.try_set_quorum(&stranger, &1),
        Err(Ok(Error::Unauthorized))
    );

    for bad in [0, MIN_VOTING_PERIOD_SECS - 1, MAX_VOTING_PERIOD_SECS + 1] {
        assert_eq!(
            w.gov.try_set_voting_period(&w.admin, &bad),
            Err(Ok(Error::InvalidInput))
        );
    }
    for bad in [0, MAX_MEMBERS + 1] {
        assert_eq!(
            w.gov.try_set_quorum(&w.admin, &bad),
            Err(Ok(Error::InvalidInput))
        );
    }

    let _ = w.env.events().all();
    w.gov.set_voting_period(&w.admin, &MIN_VOTING_PERIOD_SECS);
    assert_eq!(w.env.events().all().events().len(), 1);
    let _ = w.env.events().all();
    w.gov.set_quorum(&w.admin, &1);
    assert_eq!(w.env.events().all().events().len(), 1);
    assert_eq!(w.gov.voting_period(), MIN_VOTING_PERIOD_SECS);
    assert_eq!(w.gov.quorum(), 1);

    let id = w.gov.propose(&w.alice, &w.payload, &describe(&w.env, "x"));
    let proposal = w.gov.get(&id);
    assert_eq!(proposal.voting_ends, 1_000 + MIN_VOTING_PERIOD_SECS);
    assert_eq!(proposal.quorum, 1);
}

#[test]
fn quorum_above_member_count_is_unachievable() {
    let env = Env::default();
    env.mock_all_auths();
    env.ledger().set_timestamp(1_000);
    let admin = Address::generate(&env);
    let alice = Address::generate(&env);
    let bob = Address::generate(&env);
    let id = env.register(Governance, ());
    let gov = GovernanceClient::new(&env, &id);
    gov.initialize(&admin, &1_000, &3);
    gov.add_member(&admin, &alice);
    gov.add_member(&admin, &bob);

    let payload = BytesN::from_array(&env, &[4u8; 32]);
    let proposal_id = gov.propose(&alice, &payload, &describe(&env, "x"));
    gov.vote(&alice, &proposal_id, &true);
    gov.vote(&bob, &proposal_id, &true);
    env.ledger().set_timestamp(2_000);
    assert_eq!(gov.finalize(&proposal_id), ProposalStatus::Rejected);
}

#[test]
fn quorum_is_snapshotted_per_proposal() {
    let w = world();
    let carol = Address::generate(&w.env);
    w.gov.add_member(&w.admin, &carol);

    // Proposal 1 is created while quorum is 2.
    let first = w
        .gov
        .propose(&w.alice, &w.payload, &describe(&w.env, "first"));
    assert_eq!(w.gov.get(&first).quorum, 2);

    // Raising quorum to 3 must not change the active proposal.
    w.gov.set_quorum(&w.admin, &3);
    w.gov.vote(&w.alice, &first, &true);
    w.gov.vote(&w.bob, &first, &true);
    w.env.ledger().set_timestamp(2_000);
    assert_eq!(w.gov.finalize(&first), ProposalStatus::Passed);

    // New proposals pick up the updated quorum.
    let second = w
        .gov
        .propose(&w.alice, &w.payload, &describe(&w.env, "second"));
    assert_eq!(w.gov.get(&second).quorum, 3);
    w.gov.vote(&w.alice, &second, &true);
    w.gov.vote(&w.bob, &second, &true);
    w.env.ledger().set_timestamp(3_000);
    assert_eq!(w.gov.finalize(&second), ProposalStatus::Rejected);
}

#[test]
fn removed_members_cannot_vote_but_prior_votes_count() {
    let w = world();
    let first = w
        .gov
        .propose(&w.alice, &w.payload, &describe(&w.env, "first"));
    let second = w
        .gov
        .propose(&w.alice, &w.payload, &describe(&w.env, "second"));

    w.gov.vote(&w.alice, &first, &true);
    w.gov.vote(&w.bob, &first, &true);
    w.gov.remove_member(&w.admin, &w.bob);

    // Membership is checked live when a vote is cast.
    assert_eq!(
        w.gov.try_vote(&w.bob, &second, &true),
        Err(Ok(Error::Unauthorized))
    );
    // The vote bob cast before removal stays counted.
    w.env.ledger().set_timestamp(2_000);
    assert_eq!(w.gov.finalize(&first), ProposalStatus::Passed);
    let proposal = w.gov.get(&first);
    assert_eq!(proposal.for_votes, 2);
}

#[test]
fn finalize_and_execute_are_not_repeatable() {
    let w = world();
    let id = w.gov.propose(&w.alice, &w.payload, &describe(&w.env, "x"));
    w.gov.vote(&w.alice, &id, &true);
    w.gov.vote(&w.bob, &id, &true);
    w.env.ledger().set_timestamp(2_000);
    assert_eq!(w.gov.finalize(&id), ProposalStatus::Passed);
    assert_eq!(w.gov.try_finalize(&id), Err(Ok(Error::InvalidState)));

    w.gov.mark_executed(&w.admin, &id, &w.payload);
    assert_eq!(
        w.gov.try_mark_executed(&w.admin, &id, &w.payload),
        Err(Ok(Error::InvalidState))
    );
}

#[test]
fn mark_executed_validates_payload_binding_and_emits_event() {
    let w = world();
    let id = w.gov.propose(&w.alice, &w.payload, &describe(&w.env, "x"));
    w.gov.vote(&w.alice, &id, &true);
    w.gov.vote(&w.bob, &id, &true);
    w.env.ledger().set_timestamp(2_000);
    assert_eq!(w.gov.finalize(&id), ProposalStatus::Passed);

    let stranger = Address::generate(&w.env);
    assert_eq!(
        w.gov.try_mark_executed(&stranger, &id, &w.payload),
        Err(Ok(Error::Unauthorized))
    );

    let wrong_hash = BytesN::from_array(&w.env, &[9u8; 32]);
    assert_eq!(
        w.gov.try_mark_executed(&w.admin, &id, &wrong_hash),
        Err(Ok(Error::InvalidInput))
    );
    assert_eq!(w.gov.get(&id).status, ProposalStatus::Passed);

    let _ = w.env.events().all();
    w.gov.mark_executed(&w.admin, &id, &w.payload);
    assert_eq!(w.env.events().all().events().len(), 1);
    assert_eq!(w.gov.get(&id).status, ProposalStatus::Executed);
}
