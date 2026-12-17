//! 单测共用：临时 user.db（走完整迁移）、建对话、登记请求与时刻解析、入队 / 认领 / 开跑。

use chrono::{DateTime, Utc};
use rusqlite::Connection;
use tempfile::{tempdir, TempDir};

use super::delivery::{claim, ClaimOutcome};
use super::routes::ScheduleCreateRequest;
use super::run_start::start;
use super::service;
use super::store::{self, ScheduleRow};
use super::store_run::{self, RunRow};
use super::tick::tick_once;
use super::types::{ScheduleWhen, ThreadScheduleDto};
use super::vocab::{PROFILE_READ_ONLY, TARGET_ORIGIN_THREAD};
use crate::storage::db::open_user_db;

pub(crate) const THREAD: &str = "t1";
pub(crate) const OTHER_THREAD: &str = "t2";
pub(crate) const HIDDEN_THREAD: &str = "hidden";
pub(crate) const TIMEZONE_UTC: &str = "UTC";
/// 投递单测里「本进程」的租约持有者与另一个（已退出的）进程。
pub(crate) const LEASE_OWNER: &str = "this-process";
pub(crate) const OTHER_LEASE_OWNER: &str = "another-process";
pub(crate) const CREATED_AT: &str = "2027-01-04T08:00:00Z";

pub(crate) fn utc(text: &str) -> DateTime<Utc> {
    DateTime::parse_from_rfc3339(text)
        .expect("rfc3339 instant")
        .with_timezone(&Utc)
}

pub(crate) fn add_thread(conn: &Connection, id: &str, hidden: bool) {
    conn.execute(
        "INSERT INTO thread (id, title, meta_json, updated_at, is_hidden, workspace_uuid) \
         VALUES (?1, ?1, '{}', 0, ?2, NULL)",
        rusqlite::params![id, hidden],
    )
    .expect("insert thread");
}

/// 走完整迁移的临时库，带两个可见对话与一个隐藏对话。
pub(crate) fn setup() -> (TempDir, Connection) {
    let dir = tempdir().expect("tempdir");
    let conn = open_user_db(dir.path()).expect("open user db");
    add_thread(&conn, THREAD, false);
    add_thread(&conn, OTHER_THREAD, false);
    add_thread(&conn, HIDDEN_THREAD, true);
    (dir, conn)
}

pub(crate) fn request(thread_id: &str, when: ScheduleWhen) -> ScheduleCreateRequest {
    ScheduleCreateRequest {
        from_thread_id: thread_id.to_owned(),
        title: "日报".to_owned(),
        prompt: "汇总今天的提交".to_owned(),
        when,
        timezone: Some(TIMEZONE_UTC.to_owned()),
        target: TARGET_ORIGIN_THREAD.to_owned(),
        permission_profile: PROFILE_READ_ONLY.to_owned(),
        unattended: false,
    }
}

pub(crate) fn daily(time: &str) -> ScheduleWhen {
    ScheduleWhen::Daily(time.to_owned())
}

/// 登记一条（UTC 时区），返回 Dto。
pub(crate) fn create(
    conn: &Connection,
    thread_id: &str,
    when: ScheduleWhen,
    now: DateTime<Utc>,
) -> ThreadScheduleDto {
    service::create(conn, &request(thread_id, when), now)
        .expect("create schedule")
        .value
}

pub(crate) fn row(conn: &Connection, id: &str) -> Option<ScheduleRow> {
    store::get(conn, id).expect("read schedule")
}

/// 模拟「库里的下次时间停在过去」（睡眠 / 关机期间错过）。
pub(crate) fn force_next_due(conn: &Connection, id: &str, next_due_at: i64) {
    conn.execute(
        "UPDATE thread_schedule SET next_due_at = ?2 WHERE id = ?1",
        rusqlite::params![id, next_due_at],
    )
    .expect("force next_due_at");
}

pub(crate) fn anywhere(_: &str, _: Option<&str>) -> bool {
    true
}

/// 登记一条每天 09:00 的定时并跑到点，返回（定时项 id，运行记录 id，到点毫秒）。
pub(crate) fn enqueue_daily(conn: &Connection) -> (String, String, i64) {
    let dto = create(conn, THREAD, daily("09:00"), utc(CREATED_AT));
    enqueue_due(conn, dto.id, dto.next_due_at.expect("next due"))
}

pub(crate) fn enqueue_due(
    conn: &Connection,
    schedule_id: String,
    due: i64,
) -> (String, String, i64) {
    let changes = tick_once(conn, LEASE_OWNER, due).expect("tick");
    let run_id = changes.runs[0].run_id.clone();
    (schedule_id, run_id, due)
}

pub(crate) fn run_row(conn: &Connection, id: &str) -> RunRow {
    store_run::get(conn, id)
        .expect("read run")
        .expect("run exists")
}

pub(crate) fn claim_now(conn: &Connection, run_id: &str, now_ms: i64) -> ClaimOutcome {
    claim(conn, run_id, LEASE_OWNER, &anywhere, now_ms)
        .expect("claim")
        .value
}

/// 认领并开跑（`THREAD` 是 origin_thread 去处的执行对话）。
pub(crate) fn start_running(conn: &Connection, run_id: &str, now_ms: i64) {
    claim_now(conn, run_id, now_ms);
    let started = start(conn, run_id, THREAD, LEASE_OWNER, now_ms).expect("start");
    assert!(started.value, "claimed run starts");
}

pub(crate) fn run_statuses(conn: &Connection, schedule_id: &str) -> Vec<(String, bool, i64)> {
    let mut stmt = conn
        .prepare(
            "SELECT status, delayed, due_at FROM thread_schedule_run \
             WHERE schedule_id = ?1 ORDER BY due_at",
        )
        .expect("prepare runs");
    stmt.query_map([schedule_id], |row| {
        Ok((row.get(0)?, row.get::<_, i64>(1)? != 0, row.get(2)?))
    })
    .expect("query runs")
    .collect::<rusqlite::Result<_>>()
    .expect("collect runs")
}
