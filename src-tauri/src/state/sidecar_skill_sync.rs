//! sidecar 就绪后的技能注册表同步：延后到后台执行，不与启动期的对话恢复、
//! 首批 `thread_*` 读写抢 `user.db` 写锁。
//!
//! 同步本身是降级项（失败只 warn），所以延后不改变 `Ready` 契约；前端的技能列表
//! 在 SkillStore 挂载、`#` 菜单打开时都会重读注册表，拿到的是同步后的结果。

use super::sidecar_scope_cache::pushed_user_root;
use std::path::PathBuf;
use std::time::Duration;

/// sidecar 就绪到启动期技能同步之间的等待。
pub(crate) const STARTUP_SKILL_SYNC_DELAY: Duration = Duration::from_secs(3);

/// 后台延迟拉取一次 sidecar 技能清单写入注册表。
pub(crate) fn schedule_startup_skill_sync(generation: u64, user_root: PathBuf) {
    crate::runtime::spawn_background(async move {
        tokio::time::sleep(STARTUP_SKILL_SYNC_DELAY).await;
        if !still_current(generation, &user_root) {
            tracing::info!("startup skill sync skipped: sidecar scope moved on");
            return;
        }
        let pull = crate::commands::skills::sidecar_pull::pull_sidecar_skills_to_db;
        match pull(generation, &user_root).await {
            Ok(synced) => {
                tracing::info!("Skills synced to DB: {} skills", synced);
                // 升级前已装的 Skill 在这里补标 carrier（契约 #17），幂等、不覆盖 manual。
                crate::security::skill_install::carrier::backfill_after_sync(&user_root).await;
            }
            Err(e) => tracing::warn!("Failed to sync skills to DB: {}", e),
        }
    });
}

/// 延迟期间账号切换换了 scope（该端口最近一次成功推送的用户目录已不是它）时，这次同步
/// 属于旧作用域，放弃。没有记录（期间某次推送失败）时照常同步：失败不代表换了账号。
fn still_current(generation: u64, user_root: &std::path::Path) -> bool {
    !matches!(pushed_user_root(generation), Some(pushed) if pushed != user_root)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn startup_delay_lock_value() {
        assert_eq!(STARTUP_SKILL_SYNC_DELAY, Duration::from_secs(3));
    }

    #[test]
    fn sync_runs_when_the_port_has_no_push_record() {
        // 端口 0 永远不会有成功推送记录。
        assert!(still_current(0, std::path::Path::new("users/a")));
    }
}
