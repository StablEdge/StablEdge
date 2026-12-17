use super::*;

const NOW: i64 = 1_000;
const APPROVAL: &str = "thread-1:skill_install:call-1";
const THREAD: &str = "thread-1";
const TOKEN: &str = "token-1";

fn candidate() -> TicketBinding {
    TicketBinding::Candidate {
        id: "c1".to_string(),
        hash: "h1".to_string(),
    }
}

fn request(binding: TicketBinding) -> TicketRequest<'static> {
    TicketRequest {
        kind: InstallKind::Skill,
        approval_id: APPROVAL,
        thread_id: THREAD,
        preview_token: TOKEN,
        binding,
    }
}

fn approved_store(binding: TicketBinding) -> TicketStore {
    let store = TicketStore::default();
    store.register(request(binding), NOW).unwrap();
    store.resolve(APPROVAL, true, NOW).unwrap();
    store
}

#[test]
fn approved_ticket_consumes_once() {
    let store = approved_store(candidate());
    assert_eq!(store.consume(&request(candidate()), NOW), Ok(()));
    assert_eq!(
        store.consume(&request(candidate()), NOW),
        Err(codes::SKILL_INSTALL_APPROVAL_REPLAYED)
    );
}

#[test]
fn missing_ticket_rejected() {
    let store = TicketStore::default();
    assert_eq!(
        store.consume(&request(candidate()), NOW),
        Err(codes::SKILL_INSTALL_APPROVAL_MISSING)
    );
}

#[test]
fn pending_and_denied_rejected() {
    let store = TicketStore::default();
    store.register(request(candidate()), NOW).unwrap();
    assert_eq!(
        store.consume(&request(candidate()), NOW),
        Err(codes::SKILL_INSTALL_APPROVAL_PENDING)
    );
    store.resolve(APPROVAL, false, NOW).unwrap();
    assert_eq!(
        store.consume(&request(candidate()), NOW),
        Err(codes::SKILL_INSTALL_APPROVAL_DENIED)
    );
}

#[test]
fn resolve_only_once() {
    let store = approved_store(candidate());
    assert_eq!(
        store.resolve(APPROVAL, true, NOW),
        Err(codes::SKILL_INSTALL_APPROVAL_REPLAYED)
    );
    assert_eq!(
        TicketStore::default().resolve(APPROVAL, true, NOW),
        Err(codes::SKILL_INSTALL_APPROVAL_MISSING)
    );
}

#[test]
fn resolve_reports_scope_and_thread() {
    let store = TicketStore::default();
    let sub = "subagent-thread-1:subagent:w1:model:m1:skill_install:call-9";
    let mut req = request(candidate());
    req.approval_id = sub;
    store.register(req, NOW).unwrap();
    let resolved = store.resolve(sub, true, NOW).unwrap();
    assert_eq!(resolved.scope, "subagent-thread-1:subagent:w1:model:m1");
    assert_eq!(resolved.thread_id, THREAD);
}

#[test]
fn expired_ticket_rejected() {
    let store = approved_store(candidate());
    assert_eq!(
        store.consume(&request(candidate()), NOW + TICKET_TTL_SECS + 1),
        Err(codes::SKILL_INSTALL_APPROVAL_EXPIRED)
    );
}

#[test]
fn thread_mismatch_rejected_and_burns_ticket() {
    let store = approved_store(candidate());
    let mut other = request(candidate());
    other.thread_id = "thread-2";
    assert_eq!(
        store.consume(&other, NOW),
        Err(codes::SKILL_INSTALL_APPROVAL_THREAD_MISMATCH)
    );
    assert_eq!(
        store.consume(&request(candidate()), NOW),
        Err(codes::SKILL_INSTALL_APPROVAL_REPLAYED)
    );
}

#[test]
fn token_mismatch_rejected() {
    let store = approved_store(candidate());
    let mut other = request(candidate());
    other.preview_token = "token-2";
    assert_eq!(
        store.consume(&other, NOW),
        Err(codes::SKILL_INSTALL_APPROVAL_TOKEN_MISMATCH)
    );
}

#[test]
fn candidate_hash_mismatch_rejected() {
    let store = approved_store(candidate());
    let swapped = TicketBinding::Candidate {
        id: "c1".to_string(),
        hash: "h2".to_string(),
    };
    assert_eq!(
        store.consume(&request(swapped), NOW),
        Err(codes::SKILL_INSTALL_APPROVAL_CANDIDATES_MISMATCH)
    );
}

#[test]
fn batch_ids_compare_as_set_and_reject_additions() {
    let ids = |v: &[&str]| v.iter().map(|s| s.to_string()).collect::<Vec<_>>();
    let store = approved_store(TicketBinding::batch(&ids(&["b", "a"])));
    assert_eq!(
        store.consume(&request(TicketBinding::batch(&ids(&["a", "b"]))), NOW),
        Ok(())
    );
    let store = approved_store(TicketBinding::batch(&ids(&["a", "b"])));
    assert_eq!(
        store.consume(&request(TicketBinding::batch(&ids(&["a", "b", "c"]))), NOW),
        Err(codes::SKILL_INSTALL_APPROVAL_CANDIDATES_MISMATCH)
    );
}

#[test]
fn register_validates_id_and_rejects_duplicates() {
    let store = TicketStore::default();
    for bad in [
        "thread-1",
        "thread-1:skill:call-1",
        ":skill_install:c",
        "t:skill_install:",
    ] {
        let mut req = request(candidate());
        req.approval_id = bad;
        assert_eq!(
            store.register(req, NOW),
            Err(codes::SKILL_INSTALL_APPROVAL_INVALID)
        );
    }
    store.register(request(candidate()), NOW).unwrap();
    assert_eq!(
        store.register(request(candidate()), NOW),
        Err(codes::SKILL_INSTALL_APPROVAL_DUPLICATE)
    );
}

fn register_with(
    approval_id: &str,
    thread_id: &str,
    preview_token: &str,
) -> Result<(), &'static str> {
    TicketStore::default().register(
        TicketRequest {
            kind: InstallKind::Skill,
            approval_id,
            thread_id,
            preview_token,
            binding: candidate(),
        },
        NOW,
    )
}

#[test]
fn register_rejects_empty_approval_id() {
    for blank in ["", "  "] {
        assert_eq!(
            register_with(blank, THREAD, TOKEN),
            Err(codes::SKILL_INSTALL_APPROVAL_FIELD_REQUIRED)
        );
    }
}

#[test]
fn register_rejects_empty_thread_id() {
    for blank in ["", " \t"] {
        assert_eq!(
            register_with(APPROVAL, blank, TOKEN),
            Err(codes::SKILL_INSTALL_APPROVAL_FIELD_REQUIRED)
        );
    }
}

#[test]
fn register_rejects_empty_preview_token() {
    for blank in ["", "   "] {
        assert_eq!(
            register_with(APPROVAL, THREAD, blank),
            Err(codes::SKILL_INSTALL_APPROVAL_FIELD_REQUIRED)
        );
    }
}

#[test]
fn register_rejects_scope_of_another_thread() {
    assert_eq!(
        register_with("thread-2:skill_install:call-1", THREAD, TOKEN),
        Err(codes::SKILL_INSTALL_APPROVAL_SCOPE_MISMATCH)
    );
}

#[test]
fn register_rejects_subagent_scope_of_another_thread() {
    for scope in [
        "subagent-thread-2:subagent:w1:skill_install:call-1",
        // 前缀相同但对话不同（thread-10 不是 thread-1 的子代理）。
        "subagent-thread-10:subagent:w1:skill_install:call-1",
        "subagent-thread-1:skill_install:call-1",
    ] {
        assert_eq!(
            register_with(scope, THREAD, TOKEN),
            Err(codes::SKILL_INSTALL_APPROVAL_SCOPE_MISMATCH),
            "{scope}"
        );
    }
}

#[test]
fn register_accepts_own_thread_and_subagent_scope() {
    assert_eq!(register_with(APPROVAL, THREAD, TOKEN), Ok(()));
    assert_eq!(
        register_with(
            "subagent-thread-1:subagent:w1:model:m:skill_install:call-1",
            THREAD,
            TOKEN
        ),
        Ok(())
    );
}

#[test]
fn revoked_ticket_cannot_be_consumed() {
    let store = approved_store(candidate());
    store.revoke(APPROVAL);
    assert_eq!(
        store.consume(&request(candidate()), NOW),
        Err(codes::SKILL_INSTALL_APPROVAL_REPLAYED)
    );
}

#[test]
fn clear_drops_tickets() {
    let store = approved_store(candidate());
    store.clear();
    assert_eq!(
        store.consume(&request(candidate()), NOW),
        Err(codes::SKILL_INSTALL_APPROVAL_MISSING)
    );
}
