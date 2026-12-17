//! 平台规格表与外部来源 id 的定向单测（0.4.7 P1）。

use super::spec::{Adapter, Conflict, Credential, EditionGate};
use super::table::{EXTERNAL_TAG_GROUP, SOURCE_I18N_PREFIX, SPEC_DIR};
use super::{all, external_ids, spec_of, SourceId};
use crate::issues::intake::constants::{SourceRule, FEISHU_TEAM_ONLY};
use crate::issues::intake::gate::source_rule;
use crate::issues::intake::types::IntakeSource;
use crate::issues::model::IssueSource;
#[cfg(not(feature = "me"))]
use crate::issues::sync::{credentials::credential_fields, registry};
use crate::issues::tier::Tier;

const NEW_PLATFORMS: &[&str] = &[
    "feishu_task",
    "feishu_approval",
    "dingtalk_todo",
    "dingtalk_approval",
    "linear_issue",
    "gitlab_issue",
    "gitlab_mr",
];

#[test]
fn ids_are_unique_and_lowercase_snake() {
    let mut ids: Vec<_> = all().iter().map(|spec| spec.id).collect();
    for id in &ids {
        assert!(!id.is_empty(), "空 id");
        assert!(
            id.bytes()
                .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'_'),
            "{id} 只能是 [a-z0-9_]（白名单写 `<id>:<发起人>`，不能含 `:`）"
        );
    }
    let total = ids.len();
    ids.sort_unstable();
    ids.dedup();
    assert_eq!(ids.len(), total, "id 重复");
}

#[test]
fn builtin_strings_never_parse_as_external() {
    for source in IssueSource::ALL {
        assert_eq!(SourceId::parse(source.as_str()), None, "{source:?}");
        assert_eq!(IssueSource::parse(source.as_str()), Some(*source));
    }
    for source in IntakeSource::ALL {
        assert_eq!(SourceId::parse(source.as_str()), None, "{source:?}");
        assert_eq!(IntakeSource::parse(source.as_str()), Some(*source));
        assert_eq!(source.external(), None);
    }
}

#[test]
fn unknown_strings_are_not_sources() {
    for raw in [
        "",
        "stabledge",
        "GITLAB_ISSUE",
        "gitlab_issue:alice",
        "nope",
    ] {
        assert_eq!(SourceId::parse(raw), None, "{raw}");
        assert_eq!(IssueSource::parse(raw), None, "{raw}");
        assert_eq!(IntakeSource::parse(raw), None, "{raw}");
    }
}

#[test]
fn external_ids_round_trip_through_both_enums_and_serde() {
    let found: Vec<_> = external_ids().map(SourceId::as_str).collect();
    assert_eq!(found, NEW_PLATFORMS);
    for id in external_ids() {
        assert_eq!(id.spec().id, id.as_str());
        assert_eq!(id.to_string(), id.as_str());
        let intake = IntakeSource::parse(id.as_str()).unwrap();
        assert_eq!(intake, IntakeSource::External(id));
        assert_eq!(intake.as_str(), id.as_str());
        assert_eq!(intake.issue_source(), IssueSource::External(id));
        assert_eq!(intake.platform_spec().map(|s| s.id), Some(id.as_str()));

        let json = serde_json::to_string(&intake).unwrap();
        assert_eq!(json, format!("\"{}\"", id.as_str()));
        assert_eq!(serde_json::from_str::<IntakeSource>(&json).unwrap(), intake);
        assert_eq!(
            serde_json::from_str::<IssueSource>(&json).unwrap(),
            IssueSource::External(id)
        );
        assert_eq!(serde_json::from_str::<SourceId>(&json).unwrap(), id);
    }
    assert!(serde_json::from_str::<IntakeSource>("\"nope\"").is_err());
    assert!(serde_json::from_str::<IssueSource>("\"nope\"").is_err());
}

#[test]
fn builtin_serde_strings_unchanged() {
    for source in IssueSource::ALL {
        let json = serde_json::to_string(source).unwrap();
        assert_eq!(json, format!("\"{}\"", source.as_str()));
        assert_eq!(serde_json::from_str::<IssueSource>(&json).unwrap(), *source);
    }
}

/// 改造前散落的三张准入常量，按表查出来逐项不变。
#[test]
fn builtin_rules_match_the_old_constants() {
    let rule = |requires_directed, default_tier, team_only| SourceRule {
        requires_directed,
        default_tier,
        team_only,
    };
    // GitHub 接单两种形态都可用（391c1928d），Me 档只是不带任务同步。
    assert_eq!(
        source_rule(IntakeSource::Github),
        rule(true, Tier::Commit, false)
    );
    assert_eq!(
        source_rule(IntakeSource::Feishu),
        rule(true, Tier::LocalEdit, FEISHU_TEAM_ONLY)
    );
    assert_eq!(
        source_rule(IntakeSource::FeishuProject),
        rule(false, Tier::LocalEdit, true)
    );
    assert_eq!(
        source_rule(IntakeSource::Team),
        rule(true, Tier::Commit, true)
    );
    assert_eq!(
        source_rule(IntakeSource::Agent),
        rule(false, Tier::Commit, false)
    );
    assert_eq!(
        source_rule(IntakeSource::Colleague),
        rule(true, Tier::Commit, true)
    );
}

/// 同步平台清单、版本开关、凭据字段、写回冲突处理与改造前一致；外部平台都不是同步平台。
/// 任务同步只属于团队版。
#[cfg(not(feature = "me"))]
#[test]
fn builtin_sync_behaviour_unchanged() {
    let platforms: Vec<_> = registry::platforms().collect();
    assert_eq!(platforms, ["github", "feishu_project", "stabledge"]);
    assert_eq!(
        registry::ui_platforms().collect::<Vec<_>>(),
        ["github", "feishu_project"]
    );
    assert!(registry::available("github", false));
    assert!(!registry::available("feishu_project", false));
    assert!(registry::available("feishu_project", true));
    assert!(registry::available("stabledge", false));
    assert_eq!(credential_fields("github").unwrap(), ["token"]);
    assert_eq!(
        credential_fields("feishu_project").unwrap(),
        ["plugin_id", "plugin_secret", "user_key"]
    );
    assert!(credential_fields("stabledge").unwrap().is_empty());
    assert!(credential_fields("feishu").is_err());
    assert!(!spec_of("github").unwrap().holds_on_conflict());
    assert!(spec_of("feishu_project").unwrap().holds_on_conflict());
    for id in NEW_PLATFORMS {
        assert!(!registry::available(id, true), "{id}");
        assert!(credential_fields(id).is_err(), "{id}");
    }
}

/// 外部平台失败即关闭：准入开关关、规则可查、适配器都不是原生镜像、声明文件在约定目录。
#[test]
fn external_platforms_fail_closed() {
    let settings = crate::issues::intake::settings::IntakeSettings::default();
    for id in external_ids() {
        let source = IntakeSource::External(id);
        assert!(!settings.source_enabled(source), "{id}");
        let spec = id.spec();
        assert_eq!(source_rule(source), SourceRule::from_spec(spec));
        assert!(spec.adapter.native_mirror().is_none(), "{id}");
        match spec.adapter {
            Adapter::Cli { spec_file } | Adapter::Mcp { spec_file } => {
                assert!(spec_file.starts_with(SPEC_DIR), "{id}: {spec_file}");
                assert!(
                    spec_file.ends_with(&format!("{id}.json")),
                    "{id}: {spec_file}"
                );
            }
            Adapter::Native { .. } | Adapter::Plugin { .. } => panic!("{id} 适配器未约定"),
        }
        assert!(
            matches!(
                spec.credential,
                Credential::CliManaged { .. } | Credential::McpOAuth { .. }
            ),
            "{id}"
        );
        assert_eq!(spec.edition, EditionGate::All);
        assert_eq!(spec.sync.map(|s| s.conflict), Some(Conflict::HoldUntilPull));
    }
}

#[test]
fn every_platform_row_has_ui_and_origin() {
    for spec in all() {
        assert_eq!(spec.ui.i18n_prefix, SOURCE_I18N_PREFIX, "{}", spec.id);
        assert!(!spec.ui.tag_group.is_empty(), "{}", spec.id);
        assert!(!spec.ui.icon_ref.is_empty(), "{}", spec.id);
        assert!(!spec.origin.origin_platform.is_empty(), "{}", spec.id);
        assert!(!spec.origin.origin_kind.is_empty(), "{}", spec.id);
    }
    // 审批不镜像、能同意 / 拒绝。
    for id in ["feishu_approval", "dingtalk_approval"] {
        let spec = spec_of(id).unwrap();
        assert!(!spec.caps.mirror && spec.caps.writeback.decide, "{id}");
    }
    assert_eq!(
        spec_of("linear_issue").unwrap().ui.tag_group,
        EXTERNAL_TAG_GROUP
    );
}

/// 内置的外部来源（GitHub / 飞书 / 飞书项目）都在表里；本机 / 团队侧来源不在。
#[test]
fn builtin_platform_sources_have_rows() {
    for source in [
        IntakeSource::Github,
        IntakeSource::Feishu,
        IntakeSource::FeishuProject,
    ] {
        assert_eq!(source.platform_spec().map(|s| s.id), Some(source.as_str()));
    }
    for source in [
        IntakeSource::Team,
        IntakeSource::Agent,
        IntakeSource::Colleague,
    ] {
        assert!(source.platform_spec().is_none(), "{source:?}");
    }
}

// GitLab 远端引用的用例随适配器挪到 `adapters/remote_refs.rs`（Me 档不编外部平台适配器）。
