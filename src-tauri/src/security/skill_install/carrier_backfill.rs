//! carrier 幂等补写（契约 #17：已装的 Skill 升级后补标）。
//!
//! 触发点：启动同步（`state::sidecar_skill_sync`）、安装 commit 之后、rescan 之后。只补还没有
//! 任何关联行的 Skill（含哨兵），manual 关联永不覆盖。企业已发布登记写哨兵、不读 SKILL.md。

use super::carrier::{
    detect_carriers, links_for, now_millis, read_declared_requires, CarrierTarget,
};
use super::carrier_constants::BACKFILL_SOURCES;
use crate::commands::skills::db::{list_skills, open_skill_conn, SkillRow};
use crate::storage::db::skill_ability_link::{insert_link, owners_with_links, OWNER_KIND_SKILL};
use std::future::Future;
use std::path::{Path, PathBuf};
use std::pin::Pin;
use std::sync::{Arc, OnceLock};

/// 企业发布状态。`Unknown`（会话 / 网络失败、账号已换）本轮跳过，下次再补，不写任何行。
#[cfg_attr(feature = "me", allow(dead_code))]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PublishState {
    Published,
    NotPublished,
    Unknown,
}

pub type PublishFuture = Pin<Box<dyn Future<Output = PublishState> + Send>>;
/// `(user_root, client_skill_uuid) -> 发布状态`；宿主装配时用 `published_registration` 实现。
pub type PublishedCheck = Arc<dyn Fn(PathBuf, String) -> PublishFuture + Send + Sync>;

static PUBLISHED_CHECK: OnceLock<PublishedCheck> = OnceLock::new();

/// 装配期注册一次（`state::skill_install_init`）；未注册时补写整体跳过。
#[cfg_attr(feature = "me", allow(dead_code))]
pub fn install_published_check(check: PublishedCheck) {
    let _ = PUBLISHED_CHECK.set(check);
}

/// 只给事务内仍无任何关联行的 owner 写（与安装路径并发时不覆盖其结果）。
fn insert_if_absent(
    user_root: &Path,
    pending: &[(String, Vec<CarrierTarget>)],
) -> Result<usize, String> {
    let mut conn = open_skill_conn(user_root)?;
    let tx = conn
        .transaction()
        .map_err(|e| format!("begin backfill tx: {e}"))?;
    let existing = owners_with_links(&tx, OWNER_KIND_SKILL).map_err(|e| format!("owners: {e}"))?;
    let now = now_millis();
    let mut written = 0;
    for (owner_id, targets) in pending.iter().filter(|(id, _)| !existing.contains(id)) {
        for link in links_for(owner_id, targets, now) {
            insert_link(&tx, &link).map_err(|e| format!("insert link: {e}"))?;
        }
        written += 1;
    }
    tx.commit()
        .map_err(|e| format!("commit backfill tx: {e}"))?;
    Ok(written)
}

/// 需要补写的行：来源在白名单内、有 uuid 和目录、还没有任何关联行。
fn backfill_candidates(user_root: &Path) -> Result<Vec<SkillRow>, String> {
    let rows = list_skills(user_root)?;
    let conn = open_skill_conn(user_root)?;
    let existing =
        owners_with_links(&conn, OWNER_KIND_SKILL).map_err(|e| format!("owners: {e}"))?;
    Ok(rows
        .into_iter()
        .filter(|row| BACKFILL_SOURCES.contains(&row.source.as_str()))
        .filter(|row| !row.uuid.trim().is_empty() && !row.source_path.trim().is_empty())
        .filter(|row| !existing.contains(&row.uuid))
        .collect())
}

/// 补写核心（可注入发布判断，便于测试）。返回写入的 Skill 数。
pub async fn backfill_declared_links(
    user_root: &Path,
    check: &PublishedCheck,
) -> Result<usize, String> {
    let root = user_root.to_path_buf();
    let rows = tokio::task::spawn_blocking(move || backfill_candidates(&root))
        .await
        .map_err(|e| format!("backfill candidates: {e}"))??;
    let mut pending = Vec::new();
    for row in rows {
        match check(user_root.to_path_buf(), row.uuid.clone()).await {
            PublishState::Published => pending.push((row.uuid, Vec::new())),
            PublishState::Unknown => continue,
            PublishState::NotPublished => {
                let dir = PathBuf::from(&row.source_path);
                let Some(meta) = read_declared_requires(&dir) else {
                    continue;
                };
                pending.push((row.uuid, detect_carriers(&meta, Some(&dir))));
            }
        }
    }
    if pending.is_empty() {
        return Ok(0);
    }
    let root = user_root.to_path_buf();
    tokio::task::spawn_blocking(move || insert_if_absent(&root, &pending))
        .await
        .map_err(|e| format!("backfill write: {e}"))?
}

/// 降级入口：未注册发布判断时跳过；失败只 `WARN`。
pub async fn backfill_after_sync(user_root: &Path) {
    let Some(check) = PUBLISHED_CHECK.get() else {
        tracing::debug!("carrier backfill skipped: published check not installed");
        return;
    };
    match backfill_declared_links(user_root, check).await {
        Ok(0) => {}
        Ok(count) => tracing::info!(count, "carrier backfill wrote declared links"),
        Err(e) => tracing::warn!("carrier backfill failed: {e}"),
    }
}
