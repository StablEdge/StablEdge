//! 合集整组启停后通知 sidecar（契约 §4；复用 `commands::skills::enabled_state` 的批量接口）。
//!
//! 真相源是 `skill_registry.enabled`：调用方先在一个事务里写库，再调本函数推送。
//!
//! - 第一步 `patch`：整组停用时成员名放 `disabled`，整组启用时放 `enabled`；不用 `replace`，
//!   避免冲掉 DB 之外的状态；
//! - 第二步补推：单个 `skill_db_toggle` 没有锁、也不串行化（只做一条 UPDATE），与整组启停可能
//!   交错。patch 之后再用 [`push_disabled_from_db`] 按库内最新状态整批补推一次，最终收敛到 DB。
//!
//! 推送是降级项：失败返回 `Err` 由调用方只 `WARN`，DB 已经提交，不回滚。

use crate::commands::skills::enabled_state::{
    enabled_state_payload, push_disabled_from_db, put_enabled_state_with_retry,
    ENABLED_STATE_MODE_PATCH,
};
use std::path::Path;

/// 整组启停的 patch 请求体：成员名去空、去重、排序。
pub(crate) fn bundle_patch_payload(names: &[String], enabled: bool) -> serde_json::Value {
    let mut names: Vec<String> = names
        .iter()
        .map(|name| name.trim().to_string())
        .filter(|name| !name.is_empty())
        .collect();
    names.sort();
    names.dedup();
    if enabled {
        enabled_state_payload(ENABLED_STATE_MODE_PATCH, &[], &names)
    } else {
        enabled_state_payload(ENABLED_STATE_MODE_PATCH, &names, &[])
    }
}

/// patch 推送 + 按库补推。两步都尝试；返回第一处错误。
pub(crate) async fn notify_sidecar_enabled(
    generation: u64,
    user_root: &Path,
    names: &[String],
    enabled: bool,
) -> Result<(), String> {
    let payload = bundle_patch_payload(names, enabled);
    let patch = put_enabled_state_with_retry(generation, &payload).await;
    let resync = push_disabled_from_db(generation, user_root)
        .await
        .map(|_| ());
    patch.and(resync)
}

#[cfg(test)]
#[path = "bundle_notify_tests.rs"]
mod tests;
