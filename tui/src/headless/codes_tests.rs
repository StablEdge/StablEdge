use super::*;

#[test]
fn classifies_by_list_prefix_suffix_and_infix() {
    let cases = [
        ("TUI_BRIDGE_NOT_READY", Category::Auth),
        ("DESKTOP_TOKEN_EXPIRED", Category::Auth),
        ("PERSONAL_PASSWORD_CHANGE_REQUIRED", Category::Auth),
        ("QUOTA_EXHAUSTED", Category::Quota),
        ("PERSONAL_BALANCE_INSUFFICIENT", Category::Quota),
        ("REAL_NAME_REQUIRED", Category::Denied),
        ("MODEL_POLICY_BLOCKED", Category::Denied),
        (codes::UPDATE_REQUIRED, Category::Denied),
        (codes::TURN_BUSY, Category::Busy),
        ("TUI_BRIDGE_BAD_REQUEST", Category::BadRequest),
        (" QUOTA_EXHAUSTED ", Category::Quota),
        ("SOMETHING_ELSE", Category::Other),
        ("", Category::Other),
    ];
    for (code, category) in cases {
        assert_eq!(classify(code), category, "{code}");
    }
}

#[test]
fn truncation_is_found_in_code_or_error_text_ignoring_case() {
    assert!(truncated(Some("max_tokens_truncated"), None));
    assert!(truncated(Some(" MAX_TOKENS_TRUNCATED "), None));
    assert!(truncated(
        None,
        Some("Backend LLM error: max_tokens_truncated: model output hit the limit")
    ));
    assert!(truncated(Some(""), Some("Max_Tokens_Truncated")));
    assert!(!truncated(None, None));
    assert!(!truncated(Some("QUOTA_EXHAUSTED"), Some("max tokens")));
}

#[test]
fn exit_codes_are_distinct_per_category() {
    let all = [
        Category::Auth,
        Category::Quota,
        Category::Denied,
        Category::Busy,
        Category::BadRequest,
        Category::Other,
    ];
    let codes: Vec<i32> = all.into_iter().map(exit_for).collect();
    let mut unique = codes.clone();
    unique.sort_unstable();
    unique.dedup();
    assert_eq!(unique.len(), codes.len());
    assert_eq!(exit_for(Category::BadRequest), EXIT_USAGE);
    assert!(!codes.contains(&EXIT_SUCCESS));
}

#[test]
fn frontend_codes_do_not_collide_with_reserved_exits() {
    let reserved = [
        EXIT_UNAVAILABLE,
        EXIT_LOST,
        EXIT_REJECTED,
        EXIT_TIMEOUT,
        EXIT_INTERRUPTED,
    ];
    for code in [
        EXIT_AUTH,
        EXIT_QUOTA,
        EXIT_DENIED,
        EXIT_BUSY,
        EXIT_FAILED,
        EXIT_USAGE,
    ] {
        assert!(!reserved.contains(&code), "{code}");
    }
}
