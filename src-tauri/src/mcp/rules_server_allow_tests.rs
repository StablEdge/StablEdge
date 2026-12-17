//! 服务器级「始终允许此服务器全部工具」（硬规则 1，用户 11-17 定：点了全部就是全部）。
//!
//! 由 `rules_tests.rs` 的 `server_allow_does_not_cover_destructive_or_default_tools`、
//! `allowlist_mode_ignores_server_wide_allow` 与 `rules_shared_tests.rs` 中 `server_allow_covers`
//! 的三条断言改写而来：原来断言「破坏性 / 未声明注解 / 白名单档不被服务器级 allow 覆盖」，
//! 现在断言覆盖；保留的两条保护（定义变化先问、deny 优先）单独成用例。

use super::*;
use crate::mcp::codes::LOCAL_MCP_APPROVAL_DENIED;
use crate::mcp::constants_text::APPROVAL_ALLOWLIST;

/// 没有任何注解的工具：缺省按破坏性算。
fn facts() -> ToolFacts {
    ToolFacts {
        server_id: "sid".into(),
        server_name: "blender".into(),
        tool: "x".into(),
        canonical_tool: "x".into(),
        read_only_hint: None,
        destructive_hint: None,
        requires_interaction: false,
        changed: false,
    }
}

fn server(approval: &str) -> ServerApproval {
    ServerApproval {
        approval: approval.into(),
        trust_read_only_hint: true,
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

fn server_rule() -> RuleSpec {
    let target = RuleTarget::Server {
        server_id: "sid".into(),
    };
    rule(target, RuleKind::Allow)
}

fn tool_rule(kind: RuleKind) -> RuleSpec {
    let target = RuleTarget::Tool {
        server_id: "sid".into(),
        tool: "x".into(),
    };
    rule(target, kind)
}

const BY_SERVER: Verdict = Verdict::Allow {
    source: SOURCE_SERVER_RULE,
};

/// 实机 bug：点了「始终允许此服务器全部工具」，没声明注解、声明了破坏性的工具仍反复弹卡。
/// 三个审批档（含白名单档）都放行，来源记 `server_rule`。
#[test]
fn server_allow_covers_undeclared_and_destructive_tools_in_every_mode() {
    let rules = [server_rule()];
    let destructive = ToolFacts {
        destructive_hint: Some(true),
        ..facts()
    };
    let read_only = ToolFacts {
        read_only_hint: Some(true),
        ..facts()
    };
    for mode in ["always", APPROVAL_WRITES, APPROVAL_ALLOWLIST] {
        for tool in [&facts(), &destructive, &read_only] {
            let verdict = evaluate(&rules, tool, &server(mode), false);
            assert_eq!(verdict, BY_SERVER, "{mode} {tool:?}");
        }
    }
}

/// 工具级与服务器级同时命中时，审计记更具体的工具级来源；工具级规则在白名单档照样放行。
#[test]
fn tool_rule_source_wins_over_server_rule() {
    let by_tool = Verdict::Allow {
        source: SOURCE_RULE,
    };
    let both = [server_rule(), tool_rule(RuleKind::Allow)];
    let verdict = evaluate(&both, &facts(), &server("always"), false);
    assert_eq!(verdict, by_tool);
    let listed = server(APPROVAL_ALLOWLIST);
    let only_tool = [tool_rule(RuleKind::Allow)];
    assert_eq!(evaluate(&only_tool, &facts(), &listed, false), by_tool);
}

/// 保护一：工具定义变化时「始终允许」暂停，先问；暂停的服务器规则不放行。
#[test]
fn changed_definition_or_paused_rule_still_asks() {
    let changed = ToolFacts {
        changed: true,
        ..facts()
    };
    let verdict = evaluate(&[server_rule()], &changed, &server("always"), false);
    assert!(matches!(verdict, Verdict::Ask { .. }));
    let mut paused = server_rule();
    paused.paused = true;
    let verdict = evaluate(&[paused], &facts(), &server("always"), false);
    assert!(matches!(verdict, Verdict::Ask { .. }));
}

/// 保护二：deny 规则优先于服务器级 allow；用户为单个工具写的 ask 也优先。
#[test]
fn deny_and_ask_rules_beat_server_allow() {
    let rules = [server_rule(), tool_rule(RuleKind::Deny)];
    let verdict = evaluate(&rules, &facts(), &server("always"), false);
    assert_eq!(
        verdict,
        Verdict::Deny {
            code: LOCAL_MCP_APPROVAL_DENIED,
            source: SOURCE_DENY_RULE
        }
    );
    let rules = [server_rule(), tool_rule(RuleKind::Ask)];
    let verdict = evaluate(&rules, &facts(), &server("always"), false);
    assert!(matches!(verdict, Verdict::Ask { .. }));
}

/// 企业禁止持久允许时，用户的服务器级「始终允许」一并失效（硬规则 3）。
#[test]
fn server_allow_needs_persistent_approval() {
    let mut no_persist = server("always");
    no_persist.allow_persistent = false;
    let verdict = evaluate(&[server_rule()], &facts(), &no_persist, false);
    assert!(matches!(verdict, Verdict::Ask { .. }));
}
