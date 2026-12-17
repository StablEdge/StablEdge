//! Q315 外部任务执行封顶：推导（含全局短路）、类别放行表、拒绝文案、放开后的状态、令牌跳过判定。

use super::fixtures::{create, db, parents, Parents, AGENT, NOW};
use super::intake_fixtures::{queued_id, save, settings_with, submit, trigger};
use crate::issues::codes::ISSUE_EXEC_CAP_DENIED;
use crate::issues::constants::ISSUES_DB_FILE;
use crate::issues::exec_cap::{
    self, exec_cap_allows, released_guard, ExecCap, ExecCategory, ExecOrigin,
    EXEC_CAP_RELEASE_SCOPE,
};
use crate::issues::exec_cap_derive::{derive, derive_on, is_external, released, Derived};
use crate::issues::intake::agent_types::IntakeAssignee;
use crate::issues::intake::decide::{self, Decider};
use crate::issues::intake::store::{add_event, event_kind};
use crate::issues::intake::types::{IntakeAcceptInput, IntakeMode, IntakeStrength};
use crate::issues::lifecycle;
use crate::issues::mandate::Policy;
use rusqlite::Connection;

const UNRELATED: &str = "thread-unrelated";
const CHILD: &str = "subagent-child";
const GHOST: &str = "thread-ghost";

/// 入列一条 GitHub 待接入，本人接入并交给 [`AGENT`]：返回 (intake id, 任务 id)。
pub(super) fn external_issue(conn: &mut Connection) -> (String, String) {
    save(conn, &settings_with(IntakeMode::Observe));
    let intake_id = queued_id(submit(conn, false, trigger(IntakeStrength::Explicit)));
    let input = IntakeAcceptInput {
        assignee: Some(IntakeAssignee::ExistingThread),
        assignee_thread_id: Some(AGENT.into()),
        ..IntakeAcceptInput::default()
    };
    let issue_id = decide::accept(
        conn,
        &intake_id,
        &input,
        Decider::SelfUser,
        &Policy::current(),
        NOW,
    )
    .unwrap();
    (intake_id, issue_id)
}

pub(super) fn release(conn: &Connection, intake_id: &str, issue_id: &str) {
    add_event(conn, intake_id, event_kind::EXEC_CAP, issue_id, NOW).unwrap();
}

fn cap(found: &Derived) -> Option<ExecCap> {
    found.cap()
}

fn ghost_parents() -> Parents {
    Parents(Default::default(), vec![GHOST.to_owned()], false)
}

#[test]
fn category_wire_values_round_trip() {
    for category in ExecCategory::ALL {
        assert_eq!(ExecCategory::parse(category.as_str()), Some(category));
    }
    assert_eq!(ExecCategory::parse("shell"), None);
    let mut seen: Vec<_> = ExecCategory::ALL.iter().map(|c| c.as_str()).collect();
    seen.sort_unstable();
    seen.dedup();
    assert_eq!(seen.len(), ExecCategory::ALL.len());
}

/// NoExec 拒全部类别；LocalEdit 按放开范围放行，且每一类都写明放开后由哪道守门接管。
#[test]
fn every_category_follows_the_release_scope() {
    for category in ExecCategory::ALL {
        assert!(!exec_cap_allows(ExecCap::NoExec, category), "{category:?}");
        assert_eq!(
            exec_cap_allows(ExecCap::LocalEdit, category),
            EXEC_CAP_RELEASE_SCOPE.contains(&category),
            "{category:?}"
        );
        assert!(!released_guard(category).is_empty());
    }
}

#[test]
fn denied_message_names_the_reason_and_release_entry() {
    let found = Derived::Capped {
        cap: ExecCap::NoExec,
        issue_id: Some("i1".into()),
        why: "会话在外部任务 i1 的归属链上".into(),
    };
    for category in ExecCategory::ALL {
        let denied = exec_cap::verdict(&found, category).unwrap_err();
        assert_eq!(denied.code, ISSUE_EXEC_CAP_DENIED);
        assert!(denied.message.starts_with(ISSUE_EXEC_CAP_DENIED));
        assert!(denied.message.contains("i1"));
        assert!(denied.message.contains("放开"));
        assert!(denied.message.contains(category.as_str()));
    }
    assert!(exec_cap::verdict(&Derived::Free, ExecCategory::OneShot).is_ok());
}

#[test]
fn local_issue_is_not_external() {
    let (_dir, mut conn) = db();
    let issue = create(&mut conn);
    assert!(!is_external(&conn, &issue.id).unwrap());
    let found = derive_on(&conn, Some(AGENT), &parents(&[]), NOW);
    assert_eq!(found, Derived::Free);
}

/// 0.4.7 P1：来源不是内置来源（规格表里的外部平台，或任何认不出的字符串）一律算外部，失败即关闭。
#[test]
fn non_builtin_source_is_external_fail_closed() {
    let (_dir, mut conn) = db();
    let issue = create(&mut conn);
    for source in ["gitlab_issue", "not_a_platform"] {
        conn.execute(
            "UPDATE issue SET source = ?1 WHERE id = ?2",
            rusqlite::params![source, issue.id],
        )
        .unwrap();
        assert!(is_external(&conn, &issue.id).unwrap(), "{source}");
    }
    // 内置来源与 UB 待办镜像（`issue.source = stabledge`）照旧按交接 / 发起人 / 准入事件推导。
    for source in [
        "manual",
        // UB 待办镜像只有团队版有。
        #[cfg(not(feature = "me"))]
        crate::issues::sync::stabledge_store::MIRROR_SOURCE,
    ] {
        conn.execute(
            "UPDATE issue SET source = ?1 WHERE id = ?2",
            rusqlite::params![source, issue.id],
        )
        .unwrap();
        assert!(!is_external(&conn, &issue.id).unwrap(), "{source}");
    }
}

// ---- 全局短路 ----

#[test]
fn short_circuit_without_external_and_without_thread_is_free() {
    let (_dir, mut conn) = db();
    create(&mut conn);
    assert_eq!(derive_on(&conn, None, &parents(&[]), NOW), Derived::Free);
}

#[test]
fn short_circuit_without_external_and_unknown_thread_is_free() {
    let (_dir, mut conn) = db();
    create(&mut conn);
    assert_eq!(
        derive_on(&conn, Some(GHOST), &ghost_parents(), NOW),
        Derived::Free
    );
}

#[test]
fn dispatched_external_without_thread_is_no_exec() {
    let (_dir, mut conn) = db();
    external_issue(&mut conn);
    let found = derive_on(&conn, None, &parents(&[]), NOW);
    assert_eq!(cap(&found), Some(ExecCap::NoExec));
}

#[test]
fn external_present_but_unrelated_thread_takes_strict_chain() {
    let (_dir, mut conn) = db();
    external_issue(&mut conn);
    // 无关会话：严格链路查得到、链上没有外部任务 → Free。
    assert_eq!(
        derive_on(&conn, Some(UNRELATED), &parents(&[]), NOW),
        Derived::Free
    );
    // 严格链路查不清 → NoExec（不再短路）。
    let found = derive_on(&conn, Some(GHOST), &ghost_parents(), NOW);
    assert_eq!(cap(&found), Some(ExecCap::NoExec));
    let failing = Parents(Default::default(), Vec::new(), true);
    assert_eq!(
        cap(&derive_on(&conn, Some(UNRELATED), &failing, NOW)),
        Some(ExecCap::NoExec)
    );
}

#[test]
fn ended_external_issue_is_free() {
    let (_dir, mut conn) = db();
    let (_, issue_id) = external_issue(&mut conn);
    lifecycle::stop(&mut conn, &issue_id, "不做了", NOW).unwrap();
    assert_eq!(derive_on(&conn, None, &parents(&[]), NOW), Derived::Free);
    assert_eq!(
        derive_on(&conn, Some(AGENT), &parents(&[]), NOW),
        Derived::Free
    );
}

#[test]
fn corrupt_store_is_no_exec() {
    let dir = tempfile::tempdir().unwrap();
    std::fs::write(dir.path().join(ISSUES_DB_FILE), b"not a sqlite database").unwrap();
    let found = derive(dir.path(), Some(AGENT), &parents(&[]));
    assert_eq!(cap(&found), Some(ExecCap::NoExec));
    let found = derive(dir.path(), None, &parents(&[]));
    assert_eq!(cap(&found), Some(ExecCap::NoExec));
}

#[test]
fn missing_store_is_free() {
    let dir = tempfile::tempdir().unwrap();
    assert_eq!(
        derive(dir.path(), Some(AGENT), &parents(&[])),
        Derived::Free
    );
    assert_eq!(derive(dir.path(), None, &parents(&[])), Derived::Free);
}

// ---- 严格链路与放开 ----

#[test]
fn assignee_and_subagent_are_capped_until_released() {
    let (_dir, mut conn) = db();
    let (intake_id, issue_id) = external_issue(&mut conn);
    assert!(is_external(&conn, &issue_id).unwrap());
    let tree = parents(&[(CHILD, AGENT)]);
    for thread in [AGENT, CHILD] {
        let found = derive_on(&conn, Some(thread), &tree, NOW);
        assert_eq!(cap(&found), Some(ExecCap::NoExec), "{thread}");
    }
    assert!(!released(&conn, &issue_id).unwrap());
    release(&conn, &intake_id, &issue_id);
    assert!(released(&conn, &issue_id).unwrap());
    for thread in [AGENT, CHILD] {
        let found = derive_on(&conn, Some(thread), &tree, NOW);
        assert_eq!(cap(&found), Some(ExecCap::LocalEdit), "{thread}");
    }
}

#[tokio::test]
async fn guard_lets_user_origin_through_and_denies_agent() {
    let (dir, mut conn) = db();
    external_issue(&mut conn);
    let root = dir.path().to_path_buf();
    let user = exec_cap::guard(root.clone(), None, ExecOrigin::User, ExecCategory::CodeRun).await;
    assert!(user.is_ok());
    let agent = exec_cap::guard(root, None, ExecOrigin::Agent, ExecCategory::CodeRun).await;
    assert_eq!(agent.unwrap_err().code, ISSUE_EXEC_CAP_DENIED);
}

/// 令牌跳过判定：外部会话（含已放开到 local_edit）是外部；本人会话不是。
#[test]
fn external_session_survives_release() {
    let (dir, mut conn) = db();
    let (intake_id, issue_id) = external_issue(&mut conn);
    release(&conn, &intake_id, &issue_id);
    let found = derive(dir.path(), Some(AGENT), &parents(&[]));
    assert_eq!(cap(&found), Some(ExecCap::LocalEdit));
    assert!(!matches!(found, Derived::Free));
    assert_eq!(
        derive(dir.path(), Some(UNRELATED), &parents(&[])),
        Derived::Free
    );
}

// ---- secret_env 注入跳过（cicd::token_env::names_for_session + 路由的 external_session） ----
// 外部任务会话不注入任何 secret_env：代码托管令牌与用户手工条目一样丢掉，放开执行也不注入。

const MANUAL: &str = "MY_API_KEY";

fn requested() -> Vec<String> {
    use crate::cicd::constants::{GH_TOKEN_ENV, GITLAB_TOKEN_ENV};
    vec![GH_TOKEN_ENV.into(), MANUAL.into(), GITLAB_TOKEN_ENV.into()]
}

/// 断言真实库推导（`exec_cap::derive_for`，父对话查 user.db）给出的封顶就是 `expected`，
/// 且归属到具体外部任务（`issue_id` 为 Some）：排除「查不清」的 NoExec。
pub(super) fn assert_derived_cap(root: &std::path::Path, thread: &str, expected: ExecCap) {
    match exec_cap::derive_for(root, Some(thread)) {
        Derived::Capped {
            cap,
            issue_id: Some(_),
            ..
        } => assert_eq!(cap, expected, "{thread}"),
        other => panic!("{thread}: expected cap {expected:?} on an external issue, got {other:?}"),
    }
}

/// 把 [`AGENT`] / [`UNRELATED`] 登记进 user.db 的 thread 表，真实库推导才查得清归属链。
pub(super) fn constrained_users(dir: &std::path::Path) {
    let users = crate::storage::db::open_user_db(dir).unwrap();
    for thread in [AGENT, UNRELATED] {
        users
            .execute(
                "INSERT INTO thread (id, title, meta_json, updated_at) VALUES (?1, '', '{}', '1')",
                [thread],
            )
            .unwrap();
    }
}

/// 外部会话（推导走真实库）在 `release` 为 true 时先放开到 local_edit。
async fn external_secret_names(release_exec: bool) -> (bool, Vec<String>) {
    use crate::security::server::routes::cicd::external_session;
    let (dir, mut conn) = db();
    let (intake_id, issue_id) = external_issue(&mut conn);
    if release_exec {
        release(&conn, &intake_id, &issue_id);
    }
    constrained_users(dir.path());
    let external = external_session(dir.path().to_path_buf(), Some(AGENT)).await;
    (
        external,
        crate::cicd::token_env::names_for_session(&requested(), external),
    )
}

/// external + 已放开执行 + 有自定义密钥：一个都不注入（令牌与手工条目都丢掉）。
#[tokio::test]
async fn released_external_session_gets_no_secret_env() {
    let (external, names) = external_secret_names(true).await;
    assert!(external);
    assert!(names.is_empty(), "{names:?}");
    let (tokens, rest) = crate::cicd::token_env::split(&names);
    assert!(tokens.is_empty() && rest.is_empty());
}

/// external + 未放开（no_exec）：同样一个都不注入。
#[tokio::test]
async fn capped_external_session_gets_no_secret_env() {
    let (external, names) = external_secret_names(false).await;
    assert!(external);
    assert!(names.is_empty(), "{names:?}");
}

/// 本人会话照常注入：令牌与手工条目都保留。
#[tokio::test]
async fn own_session_still_gets_secret_env() {
    use crate::cicd::constants::{GH_TOKEN_ENV, GITLAB_TOKEN_ENV};
    use crate::security::server::routes::cicd::external_session;
    let (dir, mut conn) = db();
    external_issue(&mut conn);
    constrained_users(dir.path());
    let external = external_session(dir.path().to_path_buf(), Some(UNRELATED)).await;
    assert!(!external);
    let names = crate::cicd::token_env::names_for_session(&requested(), external);
    assert_eq!(names, requested());
    let (tokens, rest) = crate::cicd::token_env::split(&names);
    assert_eq!(
        tokens,
        vec![GH_TOKEN_ENV.to_owned(), GITLAB_TOKEN_ENV.to_owned()]
    );
    assert_eq!(rest, vec![MANUAL.to_owned()]);
}

/// 只有手工条目：外部会话全部丢掉，本人会话原样。
#[test]
fn manual_secret_env_entries_follow_the_session() {
    let manual = vec![MANUAL.to_owned(), "OTHER".to_owned()];
    assert!(crate::cicd::token_env::names_for_session(&manual, true).is_empty());
    assert_eq!(
        crate::cicd::token_env::names_for_session(&manual, false),
        manual
    );
}

/// secret_env 工具入口（`/secure/secret-env/list`）：外部会话（放开与否）拒绝并带 `ISSUE_SECRET_ENV_DENIED`，
/// 本人会话放行。
#[tokio::test]
async fn secret_env_tool_is_denied_for_external_sessions() {
    use crate::issues::codes::ISSUE_SECRET_ENV_DENIED;
    use crate::security::server::routes::secret_env::guard;
    for release_exec in [false, true] {
        let (dir, mut conn) = db();
        let (intake_id, issue_id) = external_issue(&mut conn);
        if release_exec {
            release(&conn, &intake_id, &issue_id);
        }
        constrained_users(dir.path());
        let root = dir.path().to_path_buf();
        let denied = guard(root.clone(), Some(AGENT))
            .await
            .unwrap_err()
            .to_string();
        assert!(denied.contains(ISSUE_SECRET_ENV_DENIED), "{denied}");
        assert!(guard(root, Some(UNRELATED)).await.is_ok());
    }
}
