//! Skill 安装相关的宿主事件，从 `constants.rs` 拆出；由 `events` 模块重导出，
//! 引用路径仍是 `crate::ipc::constants::events::*`。

/// Host 完成 Skill reload → SQLite 同步后的注册表变更事件。
///
/// payload: `{ reason: String, synced_count: u32 }`。与前端内部
/// `skills_changed` 明确分离，页面只在此事件后重读 `skill_db_list`。
pub const SKILLS_REGISTRY_CHANGED: &str = "skills_registry_changed";

/// Skill 安装预览 / 提交的进度（Q-75）。详见 `docs/events.md` §2.0.1。
///
/// payload: `SkillInstallProgressPayload { phase, processed, total }`（`security::skill_install::progress`）；
/// `phase` 为 `downloading`（字节）/ `extracting`（zip 条目）/ `verifying`（文件），全窗口广播，
/// 每 200 个文件或 250ms 至多一次。
pub const SKILL_INSTALL_PROGRESS: &str = "skill_install_progress";
