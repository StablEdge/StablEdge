//! Skill 域命令聚合（P1-1b 第 8/9 步 → P7-5 物理拆分到 `commands/skills/`）。
//!
//! 历史 `commands/skills_sync.rs`（1200+ 行）+ `commands/skills_db.rs`
//! （441 行）合并迁移到本目录；P1-1b 起就划清的两个 IPC 域照旧分文件
//! 承载、拆分前的对外路径不被破坏：
//!
//! - `skill_db_*`（本地 `skill_registry` 表 CRUD，`user.db`）→ [`db`]。
//! - `skill_sync_*`（远端 manifest / sidecar 状态同步）→ [`sync`]。
//! - `skill_marketplace_*`（远端市场浏览 / 安装 / 卸载）→ [`marketplace`]。
//!
//! 拆分子模块：
//!
//! - [`types`]：错误码常量（`SKILL_DB_OP_FAILED` / `SKILL_SYNC_OP_FAILED` /
//!   `SKILL_MARKETPLACE_OP_FAILED`）+ 错误构造器 + 共享 wire shape
//!   (`SyncResult` / `MarketplaceItem` / `MarketplaceResult` / `BrowseParams`).
//! - [`db`]：`skill_db_*` 命令 + `SkillRow` +
//!   SQLite `skill_registry` 读写 helper（`upsert_skill` / `list_skills` /
//!   `delete_skill_by_uid` / `remove_marketplace_orphans` /
//!   `remove_stale_sidecar_rows`，供 sync / marketplace / sidecar_pull
//!   跨模块使用；wire shape 与 JSON 时代一致）。v10 起真源为
//!   `user.db`，遗留 `skills.json` 首次打开时一次性导入并归档。
//! - [`zip_atomic`]：`extract_zip_file` 与"原子替换"语义 `extract_zip_file_atomic_with_limits`，
//!   从磁盘临时归档解包，下载更新 / 首次安装两条链路统一调用。
//! - [`remote_archive`]：市场 / 第三方安装的流式下载到临时文件 + `spawn_blocking` 解包（Q-81）。
//! - [`sidecar_pull`]：`notify_sidecar_reload` + `pull_sidecar_skills_to_db`，
//!   `state::sidecar_runtime` 启动时也经由这里访问。
//! - [`enabled_state`]：把 `skill_registry` 停用名单整批推给 sidecar
//!   （`PUT /api/v1/skills/enabled-state`），就绪与宿主触发 reload 时调用。
//! - [`sync`]：`skill_sync_now` / `skill_sync_from_sidecar` 命令实现。
//! - [`marketplace`]：`skill_marketplace_browse` / `skill_marketplace_install` /
//!   `skill_marketplace_uninstall` 命令实现；非 2xx 响应归类（含 Q-91 改密门禁）在 [`marketplace_status`]。
//! - [`thirdparty`]：`skill_thirdparty_install` / `skill_thirdparty_uninstall`
//!   命令实现（第三方开源仓库 zipball 拉取 → `skills/user/<name>/`，
//!   `source = "thirdparty"`）。
//! - [`thirdparty_github`]：第三方 Skill 的 GitHub zipball 下载，凭据只用代码托管账号（Q334）。
//! - [`thirdparty_extract`]：从仓库 zipball 临时文件里找出并解出选中的 Skill 目录、原子换入（Q-81 拆出）。
//!
//! wire shape（`SkillRow` 字段顺序与 `#[serde(default)]` 默认值规则）与
//! P7-5 之前完全一致，前端契约消费点保持稳定；解压 staging/backup 目录
//! 命名 `.<name>.staging` / `.<name>.backup` 不变。持久化介质自 v10 起为
//! SQLite（`skills.json` / `skills.json.lock` 退役，见 [`db`] 模块顶部）。

#[cfg(feature = "gui")]
pub(crate) mod bundle;
pub(crate) mod db;
pub(crate) mod enabled_state;
// 企业 Skill 与 Skill 市场都在 UB 上，StablEdge Me 不编（3.12）；helpers / marketplace_status 只给市场用。
#[cfg(all(feature = "gui", not(feature = "me")))]
pub(crate) mod enterprise;
#[cfg(not(feature = "me"))]
mod helpers;
pub(crate) mod install;
#[cfg(all(feature = "gui", not(feature = "me")))]
pub(crate) mod marketplace;
#[cfg(not(feature = "me"))]
mod marketplace_status;
mod remote_archive;
pub(crate) mod sidecar_pull;
#[cfg(feature = "gui")]
pub(crate) mod sync;
#[cfg(feature = "gui")]
mod team_inventory;
#[cfg(feature = "gui")]
pub(crate) mod thirdparty;
mod thirdparty_extract;
mod thirdparty_github;
pub(crate) mod toggle_core;
pub(crate) mod types;
mod zip_atomic;

#[allow(unused_imports)]
pub use db::SkillRow;

#[allow(unused_imports)]
pub use types::{codes, BrowseParams, MarketplaceItem, MarketplaceResult, SyncResult};
