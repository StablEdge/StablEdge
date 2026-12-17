//! 执行层推送阻断（Q136-C9 P0）：档位探测、注入的环境变量、哨兵识别、探测补项、令牌拒绝。
//! 真实 git 的用例在 `push_guard_git_tests.rs`。

use super::fixtures::*;
use crate::issues::audit;
use crate::issues::codes::{
    ISSUE_GATE_LOOKUP_FAILED, ISSUE_GATE_PARENT_MISSING, ISSUE_GATE_THREAD_UNKNOWN,
    ISSUE_MANDATE_DENIED,
};
use crate::issues::push_guard::constants as c;
use crate::issues::push_guard::probe::{entries_from_config, is_local};
use crate::issues::push_guard::{self, detect_blocked, profile_for, PushDenyProfile};
use crate::issues::tier::Tier;
use std::ffi::OsStr;

const PLAIN: &str = "thread-plain";
const GHOST: &str = "thread-ghost";
const CHILD: &str = "subagent-child";

fn value_of<'a>(env: &'a [(String, String)], key: &str) -> Option<&'a str> {
    env.iter()
        .rev()
        .find(|(k, _)| k == key)
        .map(|(_, v)| v.as_str())
}

fn profile() -> PushDenyProfile {
    PushDenyProfile {
        code: ISSUE_MANDATE_DENIED,
        why: "test".into(),
    }
}

/// 测试点 1：普通会话零变化。
#[test]
fn free_session_has_no_profile() {
    let empty = tempfile::tempdir().unwrap();
    assert_eq!(profile_for(empty.path(), AGENT, &parents(&[])), None);

    let (dir, mut conn) = db();
    create(&mut conn);
    assert_eq!(profile_for(dir.path(), PLAIN, &parents(&[])), None);
}

/// 测试点 1：授权已到推送档的会话不阻断。
#[test]
fn push_tier_mandate_has_no_profile() {
    let (dir, mut conn) = db();
    create_with(&mut conn, |i| tier(i, Tier::PushPr));
    assert_eq!(profile_for(dir.path(), AGENT, &parents(&[])), None);
}

/// 测试点 2：受约束且授权为 Commit 时阻断；子代理沿归属链继承。探测只读：不写审计、不转审。
#[test]
fn commit_tier_session_is_blocked_without_side_effects() {
    let (dir, mut conn) = db();
    let issue = create_with(&mut conn, |i| tier(i, Tier::Commit));
    let found = profile_for(dir.path(), AGENT, &parents(&[])).expect("应阻断");
    assert_eq!(found.code, ISSUE_MANDATE_DENIED);
    assert!(found.why.contains(&issue.id), "{}", found.why);
    let child = profile_for(dir.path(), CHILD, &parents(&[(CHILD, AGENT)]));
    assert_eq!(child.map(|p| p.code), Some(ISSUE_MANDATE_DENIED));

    let record = crate::issues::rows::get(&conn, &issue.id, NOW)
        .unwrap()
        .record;
    assert_eq!(record.escalation_tier, None, "只读探测不转「等我审」");
    assert_eq!(
        audit::count(&conn, &issue.id, audit::KIND_ESCALATION).unwrap(),
        0
    );
    assert_eq!(
        audit::count(&conn, &issue.id, audit::KIND_REVALIDATE).unwrap(),
        0
    );
}

/// 测试点 2：归属链查不清时 fail-closed，带对应的 `ISSUE_GATE_*`。
#[test]
fn unclear_chain_is_blocked_with_gate_codes() {
    let (dir, mut conn) = db();
    create(&mut conn);
    let mut ghost = parents(&[(CHILD, GHOST)]);
    ghost.1 = vec![GHOST.to_owned()];
    let code = |thread| profile_for(dir.path(), thread, &ghost).map(|p| p.code);
    assert_eq!(code(GHOST), Some(ISSUE_GATE_THREAD_UNKNOWN));
    assert_eq!(code(CHILD), Some(ISSUE_GATE_PARENT_MISSING));
    let mut broken = parents(&[]);
    broken.2 = true;
    let found = profile_for(dir.path(), PLAIN, &broken).map(|p| p.code);
    assert_eq!(found, Some(ISSUE_GATE_LOOKUP_FAILED));
}

#[tokio::test]
async fn no_thread_has_no_profile() {
    let (dir, mut conn) = db();
    create(&mut conn);
    let root = dir.path().to_path_buf();
    assert_eq!(push_guard::profile(root.clone(), None).await, None);
    assert_eq!(push_guard::profile(root, Some("  ".into())).await, None);
}

/// 注入项：四个协议前缀的 pushInsteadOf、shim、卫生项、令牌哨兵；longpaths 在前，序号连续。
#[test]
fn env_covers_all_blocking_entries() {
    let env = profile().env(None, &[]);
    let prefixes = c::NETWORK_URL_PREFIXES;
    let expected_count = prefixes.len() + 1;
    assert_eq!(
        value_of(&env, "GIT_CONFIG_COUNT"),
        Some(expected_count.to_string().as_str())
    );
    assert_eq!(value_of(&env, "GIT_CONFIG_KEY_0"), Some("core.longpaths"));
    for (offset, prefix) in prefixes.iter().enumerate() {
        let index = offset + 1;
        let key = value_of(&env, &format!("GIT_CONFIG_KEY_{index}"));
        assert_eq!(key, Some(c::PUSH_INSTEAD_OF_KEY));
        let value = value_of(&env, &format!("GIT_CONFIG_VALUE_{index}"));
        assert_eq!(value, Some(*prefix));
    }
    assert_eq!(value_of(&env, "GIT_SSH_COMMAND"), Some(c::SSH_SHIM));
    assert_eq!(value_of(&env, "GIT_TERMINAL_PROMPT"), Some("0"));
    assert_eq!(value_of(&env, "GCM_INTERACTIVE"), Some("never"));
    for name in ["GH_TOKEN", "GITLAB_TOKEN"] {
        assert_eq!(value_of(&env, name), Some(c::FORGE_TOKEN_SENTINEL));
    }
}

/// 测试点 6：已有 `GIT_CONFIG_COUNT` 时顺延追加，探测补项排在通用前缀之后。
#[test]
fn env_appends_after_existing_count_with_probed_entries() {
    let probed = vec![(c::INSTEAD_OF_KEY.to_owned(), "https://h/p.git".to_owned())];
    let env = profile().env(Some(OsStr::new("2")), &probed);
    assert!(value_of(&env, "GIT_CONFIG_KEY_0").is_none(), "不覆盖已有项");
    assert_eq!(value_of(&env, "GIT_CONFIG_KEY_2"), Some("core.longpaths"));
    let last = 2 + c::NETWORK_URL_PREFIXES.len() + 1;
    assert_eq!(
        value_of(&env, &format!("GIT_CONFIG_KEY_{last}")),
        Some(c::INSTEAD_OF_KEY)
    );
    assert_eq!(
        value_of(&env, "GIT_CONFIG_COUNT"),
        Some((last + 1).to_string().as_str())
    );
    // 已有计数不合法时 git 本来就会报错，不改写配置项，但其余阻断项照常注入。
    let bogus = profile().env(Some(OsStr::new("abc")), &[]);
    assert!(value_of(&bogus, "GIT_CONFIG_COUNT").is_none());
    assert_eq!(value_of(&bogus, "GIT_SSH_COMMAND"), Some(c::SSH_SHIM));
}

#[test]
fn detect_blocked_recognizes_markers_only() {
    let helper = format!(
        "git: 'remote-{}' is not a git command.",
        c::PUSH_BLOCK_SCHEME
    );
    assert!(detect_blocked("", &helper));
    let localized = format!("致命错误：无法找到远程助手 '{}'", c::PUSH_BLOCK_SCHEME);
    assert!(detect_blocked(&localized, ""));
    assert!(detect_blocked("", c::BLOCKED_MARKERS[1]));

    // 只是展示改写后的 URL、打印环境变量或令牌哨兵，不算被拦。
    let shown = format!(
        "origin\t{}://example.invalid/x.git (push)",
        c::PUSH_BLOCK_SCHEME
    );
    assert!(!detect_blocked(&shown, ""));
    let dumped: String = profile()
        .env(None, &[])
        .iter()
        .map(|(k, v)| format!("{k}={v}\n"))
        .collect();
    assert!(!detect_blocked(&dumped, ""), "{dumped}");
    assert!(!detect_blocked(
        "everything up-to-date",
        "fatal: could not read"
    ));
}

#[test]
fn probe_entries_cover_pushurl_remote_url_and_shorthand() {
    let raw = [
        "remote.origin.url\nhttps://h/x.git",
        "remote.origin.pushurl\nhttps://h/push.git",
        "remote.scp.url\ngit@h:x.git",
        "remote.local.url\nC:\\repos\\x.git",
        "remote.local.pushurl\n../peer.git",
        "url.https://h/.insteadof\ngh:",
        "url.file:///srv/.insteadof\nlocal:",
        "remote.origin.url\nhttps://h/x.git",
        "",
    ]
    .join("\0");
    let entries = entries_from_config(&raw);
    let entry = |key: &str, value: &str| (key.to_owned(), value.to_owned());
    assert_eq!(
        entries,
        vec![
            entry(c::PUSH_INSTEAD_OF_KEY, "https://h/x.git"),
            entry(c::INSTEAD_OF_KEY, "https://h/push.git"),
            entry(c::PUSH_INSTEAD_OF_KEY, "git@h:x.git"),
            entry(c::PUSH_INSTEAD_OF_KEY, "gh:"),
        ]
    );
}

#[test]
fn probe_entries_are_capped() {
    let raw: String = (0..c::PROBED_ENTRIES_MAX * 2)
        .map(|i| format!("remote.r{i}.url\nhttps://h/{i}.git\0"))
        .collect();
    assert_eq!(entries_from_config(&raw).len(), c::PROBED_ENTRIES_MAX);
}

#[test]
fn local_urls_are_recognized() {
    for local in [
        "/srv/x.git",
        "C:\\x.git",
        "c:/x.git",
        "../x",
        "file:///x",
        "x.git",
    ] {
        assert!(is_local(local), "{local}");
    }
    // 单字母加冒号（`h:x`）git 在 Windows 上也按盘符处理，这里同口径按本机算。
    for remote in [
        "https://h/x",
        "ssh://git@h/x",
        "git@h:x.git",
        "host:x",
        "gh:",
    ] {
        assert!(!is_local(remote), "{remote}");
    }
}

/// 测试点 8（宿主侧）：受约束会话拒绝注入真实令牌，码为 `ISSUE_MANDATE_DENIED`；普通会话放行。
#[tokio::test]
async fn forge_tokens_are_denied_for_blocked_sessions() {
    let (dir, mut conn) = db();
    create(&mut conn);
    let root = dir.path().to_path_buf();
    let users = crate::storage::db::open_user_db(&root).unwrap();
    users
        .execute(
            "INSERT INTO thread (id, title, meta_json, updated_at) VALUES (?1, '', '{}', '1')",
            [AGENT],
        )
        .unwrap();
    let denied = push_guard::deny_forge_tokens(root.clone(), Some(AGENT))
        .await
        .unwrap_err();
    assert!(denied.starts_with(ISSUE_MANDATE_DENIED), "{denied}");
    assert!(push_guard::deny_forge_tokens(root.clone(), None)
        .await
        .is_ok());
    let empty = tempfile::tempdir().unwrap();
    let free = push_guard::deny_forge_tokens(empty.path().to_path_buf(), Some(AGENT)).await;
    assert!(free.is_ok());
}
