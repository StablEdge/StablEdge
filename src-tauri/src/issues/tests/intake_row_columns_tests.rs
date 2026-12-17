//! 待接入读取的列序防错位：同一行同时带 `sync_route`（列 44，Q307）与 `actor_trust`（列 45，Q308；
//! 列 46 是它 detail 里的 `actor_key`，Q332）事件时，`store::list_rows` 与 `store::get` 两个入口都读对——
//! 路由按 Agent 建议解析、发起人为外部人员、身份是数字 id。

use super::fixtures::{db, NOW};
use super::intake_fixtures::queued_id;
use super::intake_public_fixtures::{
    public_settings, stranger_issue, submit_now, STRANGER, STRANGER_ID,
};
use crate::issues::intake::agent_types::IntakeAssignee;
use crate::issues::intake::public_types::ActorTrust;
use crate::issues::intake::store::{self, event_kind};
use crate::issues::intake::types::{IntakeItem, IntakeMode};
use crate::issues::model::ReviewerKind;
use crate::issues::platform::adapters::native_constants::PLATFORM_GITHUB;
use crate::issues::sync_shared::route::IssueSyncRoute;
use rusqlite::{params, Connection};

const ROUTE_REPO: &str = "acme/app";
const ORIGIN_THREAD: &str = "thread-origin";

fn routes() -> Vec<IssueSyncRoute> {
    vec![IssueSyncRoute::new(PLATFORM_GITHUB, ROUTE_REPO)]
}

/// `map_agent` 只在 `issue_intake_agent` 有行时才解析 `sync_routes`，这里补一行最小的建议。
fn add_agent_row(conn: &Connection, intake_id: &str) {
    conn.execute(
        "INSERT INTO issue_intake_agent (intake_id, origin_thread_id, origin_workspace_uuid,
             description, acceptance, priority, due_at, assignee, assignee_thread_id,
             reviewer_kind, reviewer_thread_id, created_at)
         VALUES (?1, ?2, NULL, 'd', 'a', 2, NULL, ?3, NULL, ?4, NULL, ?5)",
        params![
            intake_id,
            ORIGIN_THREAD,
            IntakeAssignee::SelfUser.as_str(),
            ReviewerKind::Human.as_str(),
            NOW
        ],
    )
    .unwrap();
}

fn assert_columns(item: &IntakeItem, entry: &str) {
    assert_eq!(
        item.actor_trust,
        ActorTrust::External,
        "{entry}: actor_trust"
    );
    let agent = item
        .agent
        .as_ref()
        .unwrap_or_else(|| panic!("{entry}: 应有 agent"));
    assert_eq!(agent.origin_thread_id, ORIGIN_THREAD, "{entry}: origin");
    assert_eq!(agent.sync_routes, routes(), "{entry}: sync_routes");
}

#[test]
fn intake_row_reads_sync_route_and_actor_trust_columns() {
    let (_dir, mut conn) = db();
    super::intake_fixtures::save(&conn, &public_settings(IntakeMode::Observe));
    let id = queued_id(submit_now(
        &mut conn,
        stranger_issue(7, STRANGER, Some(STRANGER_ID)),
    ));
    add_agent_row(&conn, &id);
    let detail = serde_json::to_string(&routes()).unwrap();
    store::add_event(&conn, &id, event_kind::SYNC_ROUTE, &detail, NOW).unwrap();

    let expected_key = Some(format!("id:{STRANGER_ID}"));
    let got = store::get(&conn, &id).unwrap();
    assert_columns(&got.item, "get");
    assert_eq!(got.actor_key, expected_key, "get: actor_key");
    let listed = store::list_rows(&conn, false).unwrap();
    let row = listed
        .iter()
        .find(|r| r.item.id == id)
        .expect("list 应含这一条");
    assert_columns(&row.item, "list");
    assert_eq!(row.actor_key, expected_key, "list: actor_key");
}
