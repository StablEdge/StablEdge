use super::*;
use serde_json::json;

fn mode(entries: &[(&str, Value)]) -> TokenMap {
    entries
        .iter()
        .map(|(name, value)| (name.to_string(), value.clone()))
        .collect()
}

fn codes_of(outcome: &TokenOutcome) -> Vec<&str> {
    outcome
        .errors
        .iter()
        .map(|issue| issue.code.as_str())
        .collect()
}

#[test]
fn unknown_tokens_are_dropped_not_rejected() {
    let tokens = ModeTokens {
        light: mode(&[("--fg", json!(" #111 ")), ("--made-up", json!("#fff"))]),
        dark: TokenMap::new(),
    };
    let outcome = validate_tokens(&tokens, false);
    assert!(outcome.errors.is_empty());
    assert_eq!(outcome.normalized.light.get("--fg"), Some(&json!("#111")));
    assert!(!outcome.normalized.light.contains_key("--made-up"));
    assert_eq!(outcome.dropped.len(), 1);
    assert_eq!(outcome.dropped[0].reason, REASON_NOT_WHITELISTED);
}

#[test]
fn invalid_values_and_non_strings_are_errors() {
    let tokens = ModeTokens {
        light: mode(&[("--fg", json!("url(x)")), ("--surface", json!(12))]),
        dark: TokenMap::new(),
    };
    let outcome = validate_tokens(&tokens, false);
    assert_eq!(codes_of(&outcome), vec![codes::TOKEN_VALUE_INVALID; 2]);
}

#[test]
fn opaque_solid_colors_pass_for_assistant_message_panel() {
    // 用户 12-01：AI 回复底板要能用不透明纯色（命名色整套主题格式都不收，不在此列）。
    for color in [
        "#fff",
        "#1c1c1c",
        "#1c1c1cff",
        "rgb(28, 28, 28)",
        "rgba(255, 255, 255, 1)",
        "hsla(0, 0%, 100%, 1)",
    ] {
        let tokens = ModeTokens {
            light: mode(&[
                ("--assistant-message-bg", json!(color)),
                ("--assistant-message-blur", json!("0px")),
            ]),
            dark: TokenMap::new(),
        };
        let outcome = validate_tokens(&tokens, false);
        assert!(
            outcome.errors.is_empty(),
            "{color}: {:?}",
            codes_of(&outcome)
        );
        assert!(outcome.dropped.is_empty(), "{color}");
        assert_eq!(
            outcome.normalized.light.get("--assistant-message-bg"),
            Some(&json!(color))
        );
    }
}

#[test]
fn references_must_target_whitelisted_tokens() {
    let tokens = ModeTokens {
        light: mode(&[("--fg", json!("var(--not-listed)"))]),
        dark: TokenMap::new(),
    };
    assert_eq!(
        codes_of(&validate_tokens(&tokens, false)),
        vec![codes::TOKEN_REFERENCE_INVALID]
    );
}

#[test]
fn reference_cycles_are_rejected() {
    let tokens = ModeTokens {
        light: TokenMap::new(),
        dark: mode(&[
            ("--fg", json!("var(--surface)")),
            ("--surface", json!("var(--fg)")),
        ]),
    };
    assert_eq!(
        codes_of(&validate_tokens(&tokens, false)),
        vec![codes::TOKEN_CYCLE]
    );
    let own = ModeTokens {
        light: mode(&[("--fg", json!("color-mix(in srgb, var(--fg) 50%, #fff)"))]),
        dark: TokenMap::new(),
    };
    assert_eq!(
        codes_of(&validate_tokens(&own, false)),
        vec![codes::TOKEN_CYCLE]
    );
}

#[test]
fn monotonic_groups_must_not_decrease() {
    let tokens = ModeTokens {
        light: mode(&[
            ("--radius-sm", json!("12px")),
            ("--radius-lg", json!("8px")),
        ]),
        dark: TokenMap::new(),
    };
    assert_eq!(
        codes_of(&validate_tokens(&tokens, false)),
        vec![codes::TOKEN_MONOTONIC]
    );
}

#[test]
fn login_scope_only_keeps_login_tokens() {
    let tokens = ModeTokens {
        // --chat-block-bg 在白名单里但不作用于登录页（login=false）。
        light: mode(&[("--fg", json!("#111")), ("--chat-block-bg", json!("#666"))]),
        dark: mode(&[("--surface", json!("var(--chat-block-bg)"))]),
    };
    let outcome = validate_tokens(&tokens, true);
    assert!(outcome.normalized.light.contains_key("--fg"));
    assert!(!outcome.normalized.light.contains_key("--chat-block-bg"));
    assert_eq!(outcome.dropped[0].scope, "login.light");
    assert_eq!(outcome.dropped[0].reason, REASON_NOT_LOGIN);
    assert_eq!(codes_of(&outcome), vec![codes::TOKEN_REFERENCE_INVALID]);
}
