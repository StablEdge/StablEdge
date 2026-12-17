use super::*;
use crate::mcp::codes::LOCAL_MCP_APPROVAL_DENIED;

fn facts(tool: &str) -> ToolFacts {
    ToolFacts {
        server_id: "sid".into(),
        server_name: "gh".into(),
        tool: tool.into(),
        canonical_tool: tool.into(),
        read_only_hint: None,
        destructive_hint: None,
        requires_interaction: false,
        changed: false,
    }
}

fn read_only(tool: &str) -> ToolFacts {
    ToolFacts {
        read_only_hint: Some(true),
        ..facts(tool)
    }
}

fn server() -> ServerApproval {
    ServerApproval {
        approval: "always".into(),
        trust_read_only_hint: false,
        allow_persistent: true,
    }
}

fn rule(target: RuleTarget, kind: RuleKind) -> RuleSpec {
    RuleSpec {
        target,
        kind,
        paused: false,
        from_policy: false,
    }
}

fn tool_target(tool: &str) -> RuleTarget {
    RuleTarget::Tool {
        server_id: "sid".into(),
        tool: tool.into(),
    }
}

fn is_allow(v: &Verdict) -> bool {
    matches!(v, Verdict::Allow { .. })
}

fn is_ask(v: &Verdict) -> bool {
    matches!(v, Verdict::Ask { .. })
}

#[test]
fn default_is_ask_with_all_choices() {
    let v = evaluate(&[], &facts("x"), &server(), false);
    let Verdict::Ask {
        choices,
        requires_interaction,
    } = v
    else {
        panic!("{v:?}")
    };
    assert!(!requires_interaction);
    assert_eq!(
        choices,
        vec!["once", "thread", "always_tool", "always_server", "deny"]
    );
}

#[test]
fn deny_beats_ask_beats_allow() {
    let rules = vec![
        rule(tool_target("x"), RuleKind::Allow),
        rule(tool_target("x"), RuleKind::Ask),
        rule(tool_target("x"), RuleKind::Deny),
    ];
    let v = evaluate(&rules, &facts("x"), &server(), true);
    assert_eq!(
        v,
        Verdict::Deny {
            code: LOCAL_MCP_APPROVAL_DENIED,
            source: SOURCE_DENY_RULE
        }
    );
    let v = evaluate(&rules[..2], &facts("x"), &server(), true);
    assert!(is_ask(&v), "ask beats allow and thread allowance");
    assert!(is_allow(&evaluate(
        &rules[..1],
        &facts("x"),
        &server(),
        false
    )));
}

#[test]
fn global_allow_is_ignored_but_global_deny_works() {
    let allow_all = vec![rule(RuleTarget::All, RuleKind::Allow)];
    assert!(is_ask(&evaluate(
        &allow_all,
        &read_only("x"),
        &server(),
        false
    )));
    let deny_all = vec![rule(RuleTarget::All, RuleKind::Deny)];
    assert!(matches!(
        evaluate(&deny_all, &read_only("x"), &server(), false),
        Verdict::Deny { .. }
    ));
}

#[test]
fn allow_is_anchored_to_server() {
    let other = vec![rule(
        RuleTarget::Tool {
            server_id: "other".into(),
            tool: "x".into(),
        },
        RuleKind::Allow,
    )];
    assert!(is_ask(&evaluate(&other, &facts("x"), &server(), false)));
}

#[test]
fn requires_interaction_always_asks_without_persistence() {
    let tool = ToolFacts {
        requires_interaction: true,
        ..read_only("x")
    };
    let rules = vec![rule(tool_target("x"), RuleKind::Allow)];
    let v = evaluate(&rules, &tool, &server(), true);
    let Verdict::Ask {
        choices,
        requires_interaction,
    } = v
    else {
        panic!()
    };
    assert!(requires_interaction);
    assert_eq!(choices, vec!["once", "deny"]);
}

#[test]
fn persistent_approval_disabled_by_policy() {
    let mut no_persist = server();
    no_persist.allow_persistent = false;
    let Verdict::Ask { choices, .. } = evaluate(&[], &facts("x"), &no_persist, false) else {
        panic!()
    };
    assert_eq!(choices, vec!["once", "thread", "deny"]);
    let rules = vec![rule(tool_target("x"), RuleKind::Allow)];
    assert!(is_ask(&evaluate(&rules, &facts("x"), &no_persist, false)));
    assert!(
        is_allow(&evaluate(&[], &facts("x"), &no_persist, true)),
        "thread allowance stays"
    );
}

#[test]
fn paused_and_changed_tools_ask_again() {
    let mut paused = rule(tool_target("x"), RuleKind::Allow);
    paused.paused = true;
    assert!(is_ask(&evaluate(&[paused], &facts("x"), &server(), false)));
    let changed = ToolFacts {
        changed: true,
        ..facts("x")
    };
    let rules = vec![rule(tool_target("x"), RuleKind::Allow)];
    assert!(is_ask(&evaluate(&rules, &changed, &server(), true)));
}

#[test]
fn writes_mode_needs_trusted_read_only_hint() {
    let mut writes = server();
    writes.approval = "writes".into();
    assert!(is_ask(&evaluate(&[], &read_only("x"), &writes, false)));
    writes.trust_read_only_hint = true;
    assert!(is_allow(&evaluate(&[], &read_only("x"), &writes, false)));
    assert!(is_ask(&evaluate(&[], &facts("x"), &writes, false)));
}

#[test]
fn policy_block_wins_and_reports_policy_code() {
    let mut blocked = rule(tool_target("x"), RuleKind::Deny);
    blocked.from_policy = true;
    let user_deny = rule(tool_target("x"), RuleKind::Deny);
    let v = evaluate(&[user_deny, blocked], &facts("x"), &server(), false);
    assert_eq!(
        v,
        Verdict::Deny {
            code: LOCAL_MCP_POLICY_BLOCKED,
            source: SOURCE_POLICY
        }
    );
}

fn list(entries: &[&str]) -> Vec<String> {
    entries.iter().map(|s| (*s).to_owned()).collect()
}

#[test]
fn unattended_requires_allowlist_in_every_mode() {
    for mode in ["read-only", "workspace-write", "full"] {
        let v = evaluate_unattended(&[], &read_only("x"), true, mode, &[]);
        assert!(is_ask(&v), "{mode}");
    }
    let v = evaluate_unattended(&[], &read_only("x"), true, "unknown", &list(&["mcp:gh/x"]));
    assert!(is_ask(&v));
}

#[test]
fn unattended_read_only_needs_trusted_hint() {
    let entries = list(&["mcp:gh/*"]);
    assert!(is_ask(&evaluate_unattended(
        &[],
        &read_only("x"),
        false,
        "read-only",
        &entries
    )));
    assert!(is_allow(&evaluate_unattended(
        &[],
        &read_only("x"),
        true,
        "read-only",
        &entries
    )));
    let safe = ToolFacts {
        destructive_hint: Some(false),
        ..facts("x")
    };
    assert!(is_ask(&evaluate_unattended(
        &[],
        &safe,
        true,
        "read-only",
        &entries
    )));
}

#[test]
fn unattended_workspace_write_rejects_destructive() {
    let entries = list(&["mcp:gh/x"]);
    assert!(is_ask(&evaluate_unattended(
        &[],
        &facts("x"),
        false,
        "workspace-write",
        &entries
    )));
    let safe = ToolFacts {
        destructive_hint: Some(false),
        ..facts("x")
    };
    assert!(is_allow(&evaluate_unattended(
        &[],
        &safe,
        false,
        "workspace-write",
        &entries
    )));
}

#[test]
fn unattended_full_needs_tool_level_entry_for_destructive() {
    let wildcard = list(&["mcp:gh/*"]);
    assert!(is_ask(&evaluate_unattended(
        &[],
        &facts("x"),
        false,
        "full",
        &wildcard
    )));
    let exact = list(&["mcp:gh/x"]);
    assert!(is_allow(&evaluate_unattended(
        &[],
        &facts("x"),
        false,
        "full",
        &exact
    )));
    let canonical = list(&["mcp__gh__x"]);
    assert!(is_allow(&evaluate_unattended(
        &[],
        &facts("x"),
        false,
        "full",
        &canonical
    )));
    let other_server = list(&["mcp:other/x"]);
    assert!(is_ask(&evaluate_unattended(
        &[],
        &facts("x"),
        false,
        "full",
        &other_server
    )));
}

#[test]
fn unattended_ignores_user_always_allow_and_honours_deny() {
    let allow = vec![rule(tool_target("x"), RuleKind::Allow)];
    assert!(is_ask(&evaluate_unattended(
        &allow,
        &facts("x"),
        false,
        "full",
        &[]
    )));
    let deny = vec![rule(tool_target("x"), RuleKind::Deny)];
    let entries = list(&["mcp:gh/x"]);
    assert!(matches!(
        evaluate_unattended(&deny, &facts("x"), false, "full", &entries),
        Verdict::Deny { .. }
    ));
    let interactive = ToolFacts {
        requires_interaction: true,
        ..facts("x")
    };
    assert!(is_ask(&evaluate_unattended(
        &[],
        &interactive,
        false,
        "full",
        &entries
    )));
}
