//! 命令层访问 user.db 的薄封装：后台线程开库、错误统一映射成 `POWER_PACK_STORE_FAILED`，
//! 以及几条命令共用的「按 id 取包，不存在报 404」「当前毫秒」。

use rusqlite::Connection;

use super::codes::{POWER_PACK_NOT_FOUND, POWER_PACK_STORE_FAILED};
use crate::commands::error::{CommandResult, SerializableError};
use crate::state::AppState;
use crate::storage::db::open_user_db;
use crate::storage::db::power_pack::{get_pack, PowerPack};

pub(super) fn store_failed<E: std::fmt::Display>(error: E) -> SerializableError {
    SerializableError::internal(POWER_PACK_STORE_FAILED, error)
}

/// 在 blocking 线程池里开 user.db 跑 `job`；开库失败、线程失败都报 `POWER_PACK_STORE_FAILED`。
pub(super) async fn with_db<T, F>(state: &AppState, job: F) -> CommandResult<T>
where
    T: Send + 'static,
    F: FnOnce(&Connection) -> CommandResult<T> + Send + 'static,
{
    let root = state.user_root();
    tokio::task::spawn_blocking(move || {
        let conn = open_user_db(&root).map_err(store_failed)?;
        job(&conn)
    })
    .await
    .map_err(store_failed)?
}

/// 按 id 取包；不存在报 `POWER_PACK_NOT_FOUND`。
pub(super) fn require_pack(conn: &Connection, pack_id: &str) -> CommandResult<PowerPack> {
    get_pack(conn, pack_id)
        .map_err(store_failed)?
        .ok_or_else(|| SerializableError::new(POWER_PACK_NOT_FOUND, "power pack not found"))
}

pub(super) fn now_ms() -> i64 {
    chrono::Utc::now().timestamp_millis()
}

pub(super) fn new_pack_id() -> String {
    uuid::Uuid::new_v4().to_string()
}
