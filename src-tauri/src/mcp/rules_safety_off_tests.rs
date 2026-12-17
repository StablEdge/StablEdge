//! 对话安全档为「不进行安全确认」时的有人值守判定（[`evaluate_safety_off`]）：
//! 不看服务器 approval 档与定义变化，不弹卡；deny 照拦，企业策略与用户自己的 ask 规则、
//! 服务器声明每次确认的工具照问。

use super::{evaluate_safety_off, safety_off_reason};
use crate::mcp::codes::{LOCAL_MCP_APPROVAL_DENIED, LOCAL_MCP_POLICY_BLOCKED};
use crate::mcp::constants_approval::{
    ASK_REASON_POLICY, ASK_REASON_SERVER_REQUIRES, ASK_REASON_USER_RULE, SOURCE_SAFETY_OFF,
};
use crate::mcp::constants_text::{
    APPROVAL_ALLOWLIST, APPROVAL_WRITES, CHOICE_ALWAYS_SERVER, CHOICE_ALWAYS_TOOL, CHOICE_THREAD,
};
use crate::mcp::rules_eval::{
    evaluate, RuleKind, RuleSpec, RuleTarget, ServerApproval, ToolFacts, Verdict,
};

const APPROVAL_ALWAYS: &str = "always";

fn facts() -> ToolFacts {
    ToolFacts {
        server_id: "blender-id".into(),
        server_name: "blender".into(),
        tool: "execute_blender_code".into(),
        canonical_tool: "execute_blender_code".into(),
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

fn rule(kind: RuleKind, from_policy: bool) -> RuleSpec {
    RuleSpec {
        target: RuleTarget::Tool {
            server_id: "blender-id".into(),
            tool: "execute_blender_code".into(),
        },
        kind,
        paused: false,
        from_policy,
    }
}

const SAFETY_OFF: Verdict = Verdict::Allow {
    source: SOURCE_SAFETY_OFF,
};

/// 实机复现的那次：破坏性工具，三种 approval 档在安全档开时都要问，关时都直接放行。
#[test]
fn every_approval_mode_runs_without_a_card() {
    for mode in [APPROVAL_ALWAYS, APPROVAL_WRITES, APPROVAL_ALLOWLIST] {
        let server = server(mode);
        assert!(
            matches!(evaluate(&[], &facts(), &server, false), Verdict::Ask { .. }),
            "{mode}"
        );
        assert_eq!(
            evaluate_safety_off(&[], &facts(), &server),
            SAFETY_OFF,
            "{mode}"
        );
    }
}

/// 定义变化的工具，安全档关时不弹卡。
#[test]
fn changed_definitions_do_not_force_a_card() {
    let server = server(APPROVAL_ALWAYS);
    let changed = ToolFacts {
        changed: true,
        ..facts()
    };
    assert_eq!(evaluate_safety_off(&[], &changed, &server), SAFETY_OFF);
}

/// 服务器声明每次确认的工具（硬规则 2）：安全档关也照问，卡片带原因，不提供任何「允许后续」。
/// 维护者 11-17 转达用户拍板；此前的实现在这里直接放行。
#[test]
fn requires_interaction_still_asks_with_a_reason() {
    let server = server(APPROVAL_ALWAYS);
    let interactive = ToolFacts {
        requires_interaction: true,
        changed: true,
        ..facts()
    };
    let verdict = evaluate_safety_off(&[], &interactive, &server);
    let Verdict::Ask {
        choices,
        requires_interaction,
    } = verdict
    else {
        panic!("{verdict:?}")
    };
    assert!(requires_interaction);
    for kept in [CHOICE_THREAD, CHOICE_ALWAYS_TOOL, CHOICE_ALWAYS_SERVER] {
        assert!(!choices.contains(&kept), "{kept}");
    }
    let reason = safety_off_reason(&[], &interactive);
    assert_eq!(reason, Some(ASK_REASON_SERVER_REQUIRES));
    let policy = [rule(RuleKind::Ask, true)];
    let reason = safety_off_reason(&policy, &interactive);
    assert_eq!(reason, Some(ASK_REASON_POLICY));
    let user = [rule(RuleKind::Ask, false)];
    let reason = safety_off_reason(&user, &interactive);
    assert_eq!(reason, Some(ASK_REASON_SERVER_REQUIRES));
}

/// 「不确认」不等于「解除禁止」：用户 deny、策略 blocked 照拦，策略 ask 照问。
#[test]
fn deny_rules_and_policy_asks_still_apply() {
    let server = server(APPROVAL_ALWAYS);
    let user_deny = evaluate_safety_off(&[rule(RuleKind::Deny, false)], &facts(), &server);
    assert!(matches!(
        user_deny,
        Verdict::Deny { code, .. } if code == LOCAL_MCP_APPROVAL_DENIED
    ));
    let policy_deny = evaluate_safety_off(&[rule(RuleKind::Deny, true)], &facts(), &server);
    assert!(matches!(
        policy_deny,
        Verdict::Deny { code, .. } if code == LOCAL_MCP_POLICY_BLOCKED
    ));
    let policy_ask = evaluate_safety_off(&[rule(RuleKind::Ask, true)], &facts(), &server);
    assert!(matches!(policy_ask, Verdict::Ask { .. }));
}

/// 用户为这个工具专门写的 ask 规则比「不确认」更具体：安全档关也照问，卡片带原因。
#[test]
fn user_ask_rules_still_ask_with_a_reason() {
    let server = server(APPROVAL_ALWAYS);
    let user_ask = [rule(RuleKind::Ask, false)];
    assert!(matches!(
        evaluate_safety_off(&user_ask, &facts(), &server),
        Verdict::Ask { .. }
    ));
    assert_eq!(
        safety_off_reason(&user_ask, &facts()),
        Some(ASK_REASON_USER_RULE)
    );
    let both = [rule(RuleKind::Ask, false), rule(RuleKind::Ask, true)];
    assert_eq!(safety_off_reason(&both, &facts()), Some(ASK_REASON_POLICY));
    assert_eq!(safety_off_reason(&[], &facts()), None);
}
