use super::super::carrier_backfill::{backfill_declared_links, PublishedCheck};
use super::*;
use crate::commands::skills::db::{list_skills, upsert_skill};
use crate::storage::db::skill_ability_link::{links_for_owner, ORIGIN_MANUAL};
use std::sync::Arc;

fn meta(bins: &[&str], mcp: &[&str]) -> DeclaredRequires {
    DeclaredRequires {
        bins: bins.iter().map(|s| s.to_string()).collect(),
        mcp: mcp.iter().map(|s| s.to_string()).collect(),
    }
}

fn target(kind: &'static str, r: &str) -> CarrierTarget {
    CarrierTarget {
        kind,
        target_ref: r.to_string(),
    }
}

fn check(state: PublishState) -> PublishedCheck {
    Arc::new(move |_: PathBuf, _: String| -> PublishFuture { Box::pin(async move { state }) })
}

const NESTED_MD: &str = "---\nname: demo\ndescription: d\nmetadata:\n  category: office\n  requires:\n    bins: [lark-cli, lark-cli, '']\n    mcp: lark-mcp\n---\nbody";

/// 建一个来源为 `source`、目录里有 `skill_md` 的注册表行，返回 uuid。
fn seed(root: &Path, name: &str, source: &str, skill_md: &str) -> String {
    let dir = root.join("skills").join("user").join(name);
    std::fs::create_dir_all(&dir).unwrap();
    std::fs::write(dir.join(SKILL_MD_FILE_NAME), skill_md).unwrap();
    upsert_skill(
        root,
        SkillRow {
            name: name.to_string(),
            source: source.to_string(),
            source_path: dir.to_string_lossy().to_string(),
            ..Default::default()
        },
    )
    .unwrap();
    find_skill_by_name(root, name).unwrap().unwrap().uuid
}

fn kinds(root: &Path, uuid: &str) -> Vec<(String, String)> {
    let conn = open_skill_conn(root).unwrap();
    links_for_owner(&conn, OWNER_KIND_SKILL, uuid)
        .unwrap()
        .into_iter()
        .map(|l| (l.target_kind, l.target_ref))
        .collect()
}

#[test]
fn parses_nested_requires_and_ignores_non_strings() {
    let parsed = parse_declared_requires(NESTED_MD).unwrap();
    assert_eq!(parsed, meta(&["lark-cli"], &["lark-mcp"]));
    let mixed = "---\nname: x\nmetadata:\n  requires:\n    bins: [1, {a: b}, gh]\n---\n";
    assert_eq!(parse_declared_requires(mixed).unwrap(), meta(&["gh"], &[]));
    assert_eq!(
        parse_declared_requires("---\nname: x\n---\n").unwrap(),
        DeclaredRequires::default()
    );
    assert!(parse_declared_requires("no frontmatter").is_none());
    assert!(parse_declared_requires("---\nname: [unclosed\n---\n").is_none());
}

#[test]
fn rule_one_bins_each_become_cli_links() {
    let got = detect_carriers_with_roots(&meta(&["gh", "jq"], &[]), None, &[]);
    assert_eq!(
        got,
        vec![target(TARGET_KIND_CLI, "gh"), target(TARGET_KIND_CLI, "jq")]
    );
}

#[test]
fn rule_two_known_cli_dir_uses_first_bin_or_unknown() {
    let root = PathBuf::from("/home/u/.agents/skills");
    let src = root.join("lark-doc");
    let roots = vec![root];
    assert_eq!(
        detect_carriers_with_roots(&meta(&[], &[]), Some(&src), &roots),
        vec![target(TARGET_KIND_CLI, UNKNOWN_CLI_REF)]
    );
    // 与规则 1 的同名关联去重。
    assert_eq!(
        detect_carriers_with_roots(&meta(&["lark-cli"], &[]), Some(&src), &roots),
        vec![target(TARGET_KIND_CLI, "lark-cli")]
    );
    let elsewhere = PathBuf::from("/home/u/projects/skill");
    assert!(detect_carriers_with_roots(&meta(&[], &[]), Some(&elsewhere), &roots).is_empty());
}

#[test]
fn rule_three_mcp_and_nothing_matches_yields_empty() {
    assert_eq!(
        detect_carriers_with_roots(&meta(&[], &["fs"]), None, &[]),
        vec![target(TARGET_KIND_MCP, "fs")]
    );
    assert!(detect_carriers_with_roots(&meta(&[], &[]), None, &[]).is_empty());
}

#[test]
fn carrier_priority_prefers_cli_and_ignores_none() {
    assert_eq!(CARRIER_PRIORITY, &[TARGET_KIND_CLI, TARGET_KIND_MCP]);
    assert_eq!(
        pick_carrier([TARGET_KIND_MCP, TARGET_KIND_CLI]),
        Some("cli")
    );
    assert_eq!(pick_carrier([TARGET_KIND_MCP]), Some("mcp"));
    assert_eq!(pick_carrier([TARGET_KIND_NONE]), None);
    assert_eq!(pick_carrier(Vec::<&str>::new()), None);
}

#[test]
fn attach_carriers_derives_from_links() {
    let temp = tempfile::tempdir().unwrap();
    let root = temp.path();
    let both = seed(root, "both", "upload", NESTED_MD);
    let none = seed(root, "plain", "upload", "---\nname: plain\n---\n");
    replace_declared_links(
        root,
        &both,
        &[target(TARGET_KIND_MCP, "m"), target(TARGET_KIND_CLI, "c")],
    )
    .unwrap();
    replace_declared_links(root, &none, &[]).unwrap();
    let mut rows = list_skills(root).unwrap();
    attach_carriers(root, &mut rows);
    let carrier = |name: &str| {
        rows.iter()
            .find(|r| r.name == name)
            .unwrap()
            .carrier
            .clone()
    };
    assert_eq!(carrier("both").as_deref(), Some("cli"));
    assert_eq!(carrier("plain"), None);
}

#[test]
fn enterprise_install_writes_none_without_reading_skill_md() {
    let temp = tempfile::tempdir().unwrap();
    let dir = temp.path().join("installed");
    std::fs::create_dir_all(&dir).unwrap();
    std::fs::write(dir.join(SKILL_MD_FILE_NAME), NESTED_MD).unwrap();
    assert!(install_targets(true, &dir, None).is_empty());
    assert_eq!(install_targets(false, &dir, None).len(), 2);
}

#[test]
fn install_replace_keeps_manual_links() {
    let temp = tempfile::tempdir().unwrap();
    let root = temp.path();
    let uuid = seed(root, "demo", "upload", NESTED_MD);
    let conn = open_skill_conn(root).unwrap();
    insert_link(
        &conn,
        &SkillAbilityLink {
            owner_kind: OWNER_KIND_SKILL.into(),
            owner_id: uuid.clone(),
            target_kind: TARGET_KIND_MCP.into(),
            target_ref: "hand".into(),
            origin: ORIGIN_MANUAL.into(),
            created_at: 1,
        },
    )
    .unwrap();
    drop(conn);
    replace_declared_links(root, &uuid, &[target(TARGET_KIND_CLI, "gh")]).unwrap();
    replace_declared_links(root, &uuid, &[]).unwrap();
    let mut got = kinds(root, &uuid);
    got.sort();
    assert_eq!(
        got,
        vec![
            (TARGET_KIND_MCP.to_string(), "hand".to_string()),
            (TARGET_KIND_NONE.to_string(), NONE_TARGET_REF.to_string()),
        ]
    );
}

#[tokio::test]
async fn backfill_is_idempotent_and_respects_whitelist() {
    let temp = tempfile::tempdir().unwrap();
    let root = temp.path();
    let declared = seed(root, "declared", "agent", NESTED_MD);
    let plain = seed(root, "plain", "thirdparty", "---\nname: plain\n---\n");
    let plugin = seed(root, "from-plugin", "plugin", NESTED_MD);
    let ok = check(PublishState::NotPublished);
    assert_eq!(backfill_declared_links(root, &ok).await.unwrap(), 2);
    assert_eq!(backfill_declared_links(root, &ok).await.unwrap(), 0);
    assert_eq!(kinds(root, &declared).len(), 2);
    assert_eq!(
        kinds(root, &plain),
        vec![(TARGET_KIND_NONE.to_string(), NONE_TARGET_REF.to_string())]
    );
    assert!(kinds(root, &plugin).is_empty(), "白名单外不补写");
}

#[tokio::test]
async fn backfill_skips_owner_with_none_sentinel() {
    let temp = tempfile::tempdir().unwrap();
    let root = temp.path();
    let uuid = seed(root, "decided", "upload", NESTED_MD);
    replace_declared_links(root, &uuid, &[]).unwrap();
    let ok = check(PublishState::NotPublished);
    assert_eq!(backfill_declared_links(root, &ok).await.unwrap(), 0);
    assert_eq!(kinds(root, &uuid).len(), 1);
}

#[tokio::test]
async fn backfill_writes_none_for_published_and_waits_on_unknown() {
    let temp = tempfile::tempdir().unwrap();
    let root = temp.path();
    let uuid = seed(root, "published", "upload", NESTED_MD);
    let unknown = check(PublishState::Unknown);
    assert_eq!(backfill_declared_links(root, &unknown).await.unwrap(), 0);
    assert!(kinds(root, &uuid).is_empty());
    let published = check(PublishState::Published);
    assert_eq!(backfill_declared_links(root, &published).await.unwrap(), 1);
    assert_eq!(
        kinds(root, &uuid),
        vec![(TARGET_KIND_NONE.to_string(), NONE_TARGET_REF.to_string())]
    );
}
