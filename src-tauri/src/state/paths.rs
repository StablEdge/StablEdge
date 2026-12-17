//! 用户数据目录段名与租户路径形状的**唯一定义点**。
//!
//! 详细背景见模块顶部 doc：与 P1-1b Step 11 评审 + P4-1 多租户路径形状
//! 一致；段名由本模块登记，业务路径只通过 [`crate::state::AppState`]
//! getter 或 [`tenant_user_root`] 拼接，禁止在外部再写字面量。
//!
//! **对外暴露**：
//!
//! - 一级段名常量（`CONVERSATIONS` / `CACHE` / `SKILLS` /
//!   `MEMORY` / `TENANTS` / `USERS` / `MIGRATED_FROM_V0`）作为 `state::paths::*`
//!   公共常量；
//! - [`DEFAULT_TENANT_ID`] 与 [`tenant_user_root`] 在 `state` 顶层 re-export，
//!   便于业务调用方（例如 [`crate::state::ScopeIdentity::from_state`]）继续走
//!   原有路径；
//! - [`migrate_v0_flat_user_root`] 与 [`v0_flat_user_root`] 仅供
//!   `state::initialize` 调用，crate 外不可见（`pub(super)`）。
//!
//! 一级段名（`CONVERSATIONS` / `CACHE` / `SKILLS` / `MEMORY`）：
//! 宿主端不允许在业务代码里直接写一级目录段名——
//! 所有跨模块共享的一级目录段必须在这里登记；对应的**业务侧**调用点走
//! [`crate::state::AppState`] getter（例：[`crate::state::AppState::skills_dir`]；
//! `conversations_dir` 本身是 `AppState`
//! 字段，getter 即该字段）。**框架内部**场景（仅 `state::initialize` 与
//! `push_scope_to_sidecar` 这种此时 `AppState` 尚未构造或拿不到的位置）允
//! 许直接 `user_root.join(paths::CACHE)`，但**必须**引用本模块常量，不得
//! 再写字面量。`CACHE` 目前无 business 消费者，所以刻意不起 getter 以避
//! 免 `dead_code`——未来第一个 business 调用点出现时，连同 getter 一起补。
//! 违反这条约束会让段名重命名 / scope 推送需要全仓替换，直接踩 §2.5 的
//! 魔法值红线。
//!
//! **演进**：
//!
//! - **轮 6**：把 `conversations` / `cache` / `skills` 等一级段集中登记，
//!   对应业务调用点全部改走常量 / getter。
//! - **P4-1**：在 `<config_dir>` 与 `<user_root>` 之间插入两层多租户占位
//!   段 `tenants/<tenant_id>/users/<user_hash>/`，把"路径形状"抬到这里登
//!   记。生产 `tenant_id` 当前硬编码为 [`DEFAULT_TENANT_ID`]，P11 启动后
//!   替换为 JWT claim 真值时只需改一处常量来源；旧扁平
//!   `<config_dir>/<user_hash>/` 走 [`migrate_v0_flat_user_root`] 一次性
//!   `rename` 平移，sentinel 文件 `.migrated_from_v0` 防止重复迁移。
//!
//! **后续**：二级段名属于各域私有持久化协议，继续由对应域的 `fs_layout`
//! 子模块登记，不塞进本模块以免段名语义层级被打平。

use crate::security::redaction::redact_display;
use std::path::{Path, PathBuf};

pub(crate) use super::account_claim::claim_device_root_for_account;

/// 用户容器内会话 / thread 存储根目录段（`{user_root}/conversations`）。
pub const CONVERSATIONS: &str = "conversations";
/// 用户容器内 sidecar 可写缓存根目录段（`{user_root}/cache`）。
pub const CACHE: &str = "cache";
/// 用户容器内 skills 物料根目录段（`{user_root}/skills`）。
pub const SKILLS: &str = "skills";
/// 用户容器内自动化任务域根目录段（`{user_root}/tasks`）。
///
/// 任务定义 / 运行记录 / 脚本源码的 JSON 文件容器（内部布局由
/// `commands::task_storage::layout` 登记）；设计真源
/// `docs/task/自动化任务中心设计.md` §5.1。业务侧统一走
/// [`crate::state::AppState::tasks_dir`] getter。
pub const TASKS: &str = "tasks";
/// 用户容器内长期记忆根目录段（`{user_root}/memory`）。由
/// [`crate::security::memory`] 独占消费，经 `/secure/memory/*` 专用路由读写
/// （绕过通用 `file_write` 的 product_blocked 限制）。`user.md` /
/// `<workspace_uuid>.md` 等子文件名与截断阈值属于 memory 域私有协议，留在
/// `security::memory`，不在本模块登记。
pub const MEMORY: &str = "memory";
/// 用户容器内 app 运行时根段（`{user_root}/runtime`）。
///
/// 保留既有命令运行目录（`runtime/npm-global` + `runtime/cli-bin`，二级段名由
/// [`crate::runtime_bin`] 登记），供 shell 与终端 PATH 使用，并随"重置应用数据"
/// 一并清理。
pub const RUNTIME: &str = "runtime";
/// Host 托管的 AI 模型、独立 Python 环境与下载暂存目录段
///（`{user_root}/runtime/ai`）。
pub const AI_RUNTIMES: &str = "ai";
/// 可操作子代理的隔离 git 工作树根段（`{user_root}/worktrees`）。
///
/// 每个 `<id>/` 是一份 `git worktree`，同级 `<id>.json` 记录它属于哪个仓库与分支；
/// 子代理结束即提交并移除，异常退出的遗留由启动时回收（[`crate::git_worktree`]）。
pub const WORKTREES: &str = "worktrees";
/// CI/CD 项目绑定与跟踪中的运行（`{user_root}/cicd`），只存非敏感元数据，丢失可重建
///（[`crate::cicd::store`]）。
pub const CICD: &str = "cicd";
/// 用户容器内第三方插件包根目录（`{user_root}/plugin`），由 Host 独占管理。
pub const PLUGIN: &str = "plugin";
/// 用户容器内第三方插件运行数据根目录（`{user_root}/plugindata`），由 Host 独占管理。
pub const PLUGINDATA: &str = "plugindata";
/// 用户容器内多身份内嵌浏览器数据目录根段（`{user_root}/browser_identities`）。
///
/// 每个身份（包括 `default`）对应
/// `{user_root}/browser_identities/<identity_id>/` 子目录，作为该身份 WebView2
/// `data_directory`（独立 Cookie/localStorage/登录态）。旧共享 Profile 由用户
/// 通过冷迁移流程显式决定保留、复制或清空。由
/// [`crate::state::AppState::browser_identities_dir`] 独占消费。
pub const BROWSER_IDENTITIES: &str = "browser_identities";
/// 多租户段名、默认 tenant 与 `user_root` 拼接定义在 `stabledge-storage-locator`，
/// 安装器外壳靠它算出与宿主完全相同的账号目录；这里只转出，调用方路径不变。
pub use stabledge_storage_locator::{tenant_user_root, DEFAULT_TENANT_ID, TENANTS, USERS};
/// 一次性 v0 扁平 `<config_dir>/<user_hash>/` → 新形状迁移 sentinel 文件名
/// （落在新 user_root 下，内容含版本、阶段、作用域与原/目标路径，便于恢复校验）。
pub const MIGRATED_FROM_V0: &str = ".migrated_from_v0";
/// 设备级旧目录被首个后端账号认领后的归属标记。
pub const CLAIMED_BY_ACCOUNT: &str = ".claimed_by_account";

/// v0 扁平 `<config_dir>/<user_hash>/` 路径计算点。
///
/// 仅供一次性迁移脚本使用——任何业务路径都不允许再消费这个布局，
/// 否则 P4-1 的"路径单一来源"等于没建立。
pub(super) fn v0_flat_user_root(config_dir: &Path, user_hash: &str) -> PathBuf {
    config_dir.join(user_hash)
}

trait MigrationIo {
    fn exists(&self, path: &Path) -> std::io::Result<bool>;
    fn dir_is_empty(&self, path: &Path) -> std::io::Result<bool>;
    fn create_dir_all(&self, path: &Path) -> std::io::Result<()>;
    fn rename(&self, from: &Path, to: &Path) -> std::io::Result<()>;
    fn write_atomic(&self, path: &Path, body: &[u8]) -> std::io::Result<()>;
    fn read_to_string(&self, path: &Path) -> std::io::Result<String>;
    fn remove_file(&self, path: &Path) -> std::io::Result<()>;
    fn remove_dir(&self, path: &Path) -> std::io::Result<()>;
}

struct StdMigrationIo;

impl MigrationIo for StdMigrationIo {
    fn exists(&self, path: &Path) -> std::io::Result<bool> {
        match std::fs::symlink_metadata(path) {
            Ok(_) => Ok(true),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(false),
            Err(error) => Err(error),
        }
    }

    fn dir_is_empty(&self, path: &Path) -> std::io::Result<bool> {
        let mut entries = std::fs::read_dir(path)?;
        match entries.next() {
            None => Ok(true),
            Some(Ok(_)) => Ok(false),
            Some(Err(error)) => Err(error),
        }
    }

    fn create_dir_all(&self, path: &Path) -> std::io::Result<()> {
        std::fs::create_dir_all(path)
    }

    fn rename(&self, from: &Path, to: &Path) -> std::io::Result<()> {
        std::fs::rename(from, to)
    }

    fn write_atomic(&self, path: &Path, body: &[u8]) -> std::io::Result<()> {
        let file_name = path
            .file_name()
            .and_then(|name| name.to_str())
            .unwrap_or("marker");
        let nonce = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map_or(0, |duration| duration.as_nanos());
        let temp = path.with_file_name(format!(".{file_name}.tmp-{}-{nonce}", std::process::id()));
        let result = (|| {
            let mut file = std::fs::OpenOptions::new()
                .write(true)
                .create_new(true)
                .open(&temp)?;
            std::io::Write::write_all(&mut file, body)?;
            file.sync_all()?;
            drop(file);
            std::fs::rename(&temp, path)
        })();
        if result.is_err() {
            let _ = std::fs::remove_file(&temp);
        }
        result
    }

    fn read_to_string(&self, path: &Path) -> std::io::Result<String> {
        std::fs::read_to_string(path)
    }

    fn remove_file(&self, path: &Path) -> std::io::Result<()> {
        std::fs::remove_file(path)
    }

    fn remove_dir(&self, path: &Path) -> std::io::Result<()> {
        std::fs::remove_dir(path)
    }
}

#[derive(serde::Serialize, serde::Deserialize)]
struct MigrationMarker {
    version: u8,
    kind: String,
    user_hash: String,
    source: String,
    target: String,
}

/// 一次性把 v0 扁平 `<config_dir>/<user_hash>/` 平移到 P4-1 形状。
///
/// 决策（按优先级排序）：
///
/// 1. 旧路径不存在：纯首次安装，no-op。
/// 2. 新路径已存在 sentinel `.migrated_from_v0`：之前已迁过，直接跳过。
/// 3. 新路径已存在但无 sentinel：从 P4-1 之后新装的工作树首启，视为
///    "已是 P4-1 形状"，不再触碰。
/// 4. 旧、新路径同时存在 + 旧路径非空：拒绝合并，返回错误
///    `SCOPE_PATH_MIGRATION_FAILED`，避免把两个用户态合成一锅。
/// 5. 其它：先在目标父目录写 pending marker，再用 `std::fs::rename` 原子平移，
///    成功后写 sentinel 并删除 pending marker。
///
/// 任一步失败都返回 `SCOPE_PATH_MIGRATION_FAILED`，调用方必须中止启动。pending
/// marker 使进程在 rename 成功、sentinel 写入前崩溃后仍能在下一次启动完成迁移，
/// 而不是把无 sentinel 的新目录误判成一次普通新装。
pub(super) fn migrate_v0_flat_user_root(
    config_dir: &Path,
    user_hash: &str,
    new_user_root: &Path,
) -> Result<(), String> {
    migrate_v0_flat_user_root_with(&StdMigrationIo, config_dir, user_hash, new_user_root)
}

fn migrate_v0_flat_user_root_with(
    io: &impl MigrationIo,
    config_dir: &Path,
    user_hash: &str,
    new_user_root: &Path,
) -> Result<(), String> {
    let old = v0_flat_user_root(config_dir, user_hash);
    let sentinel = new_user_root.join(MIGRATED_FROM_V0);
    let target_parent = new_user_root.parent().ok_or_else(|| {
        format!(
            "SCOPE_PATH_MIGRATION_FAILED: target user_root has no parent: {}",
            new_user_root.display()
        )
    })?;
    let pending = target_parent.join(format!(".migrating_from_v0-{user_hash}.pending"));

    let old_exists = path_exists(io, &old, "source")?;
    let new_exists = path_exists(io, new_user_root, "target")?;
    let pending_exists = path_exists(io, &pending, "pending marker")?;
    let sentinel_exists = path_exists(io, &sentinel, "sentinel")?;

    if pending_exists {
        validate_marker(io, &pending, "pending", user_hash, &old, new_user_root)?;
    }
    if sentinel_exists {
        validate_marker(io, &sentinel, "completed", user_hash, &old, new_user_root)?;
    }
    if pending_exists && sentinel_exists {
        io.remove_file(&pending).map_err(|e| {
            format!(
                "SCOPE_PATH_MIGRATION_FAILED: completed migration pending marker {} could not be removed: {}",
                pending.display(),
                e
            )
        })?;
    }
    if pending_exists && !old_exists && new_exists && !sentinel_exists {
        write_migration_marker(io, &sentinel, "completed", user_hash, &old, new_user_root)?;
        io.remove_file(&pending).map_err(|e| {
            format!(
                "SCOPE_PATH_MIGRATION_FAILED: migration completed but pending marker {} could not be removed: {}",
                pending.display(),
                e
            )
        })?;
        return Ok(());
    }
    if pending_exists && !old_exists && !new_exists {
        return Err(format!(
            "SCOPE_PATH_MIGRATION_FAILED: pending marker {} exists but both source {} and target {} are missing",
            pending.display(),
            old.display(),
            new_user_root.display()
        ));
    }

    if !old_exists {
        return Ok(());
    }

    if new_exists && sentinel_exists {
        if !dir_is_empty(io, &old, "source")? {
            return Err(format!(
                "SCOPE_PATH_MIGRATION_FAILED: v0 user_root ({}) reappeared with content after migration (sentinel {} exists); \
                 refusing to silently ignore — manual intervention required",
                old.display(),
                sentinel.display()
            ));
        }
        io.remove_dir(&old).map_err(|e| {
            format!(
                "SCOPE_PATH_MIGRATION_FAILED: empty reappeared source {} could not be removed: {}",
                old.display(),
                e
            )
        })?;
        return Ok(());
    }

    if new_exists {
        let old_is_empty = dir_is_empty(io, &old, "source")?;
        let new_is_empty = dir_is_empty(io, new_user_root, "target")?;
        if old_is_empty {
            io.remove_dir(&old).map_err(|e| {
                format!(
                    "SCOPE_PATH_MIGRATION_FAILED: empty v0 user_root {} could not be removed: {}",
                    old.display(),
                    e
                )
            })?;
            return Ok(());
        }
        if !new_is_empty {
            return Err(format!(
                "SCOPE_PATH_MIGRATION_FAILED: both v0 ({}) and v1 ({}) user roots exist with content; refusing automatic merge",
                old.display(),
                new_user_root.display()
            ));
        }
        io.remove_dir(new_user_root).map_err(|e| {
            format!(
                "SCOPE_PATH_MIGRATION_FAILED: cannot remove empty v1 user_root {} before rename: {}",
                new_user_root.display(),
                e
            )
        })?;
    }

    io.create_dir_all(target_parent).map_err(|e| {
        format!(
            "SCOPE_PATH_MIGRATION_FAILED: create parent {} failed: {}",
            target_parent.display(),
            e
        )
    })?;
    if !pending_exists {
        write_migration_marker(io, &pending, "pending", user_hash, &old, new_user_root)?;
    }

    io.rename(&old, new_user_root).map_err(|e| {
        format!(
            "SCOPE_PATH_MIGRATION_FAILED: rename {} -> {} failed: {}",
            old.display(),
            new_user_root.display(),
            e
        )
    })?;
    write_migration_marker(io, &sentinel, "completed", user_hash, &old, new_user_root)?;
    io.remove_file(&pending).map_err(|e| {
        format!(
            "SCOPE_PATH_MIGRATION_FAILED: migration completed but pending marker {} could not be removed: {}",
            pending.display(),
            e
        )
    })?;

    tracing::info!(
        "user_root migration: v0_flat -> v1_tenant_user (sentinel={})",
        redact_display(sentinel.display())
    );

    Ok(())
}

fn path_exists(io: &impl MigrationIo, path: &Path, label: &str) -> Result<bool, String> {
    io.exists(path).map_err(|error| {
        format!(
            "SCOPE_PATH_MIGRATION_FAILED: inspect {label} {} failed: {error}",
            path.display()
        )
    })
}

fn dir_is_empty(io: &impl MigrationIo, path: &Path, label: &str) -> Result<bool, String> {
    io.dir_is_empty(path).map_err(|error| {
        format!(
            "SCOPE_PATH_MIGRATION_FAILED: read {label} directory {} failed: {error}",
            path.display()
        )
    })
}

fn marker(kind: &str, user_hash: &str, source: &Path, target: &Path) -> MigrationMarker {
    MigrationMarker {
        version: 1,
        kind: kind.to_owned(),
        user_hash: user_hash.to_owned(),
        source: source.to_string_lossy().into_owned(),
        target: target.to_string_lossy().into_owned(),
    }
}

fn write_migration_marker(
    io: &impl MigrationIo,
    path: &Path,
    kind: &str,
    user_hash: &str,
    source: &Path,
    target: &Path,
) -> Result<(), String> {
    let body = serde_json::to_vec(&marker(kind, user_hash, source, target)).map_err(|error| {
        format!("SCOPE_PATH_MIGRATION_FAILED: encode {kind} marker failed: {error}")
    })?;
    io.write_atomic(path, &body).map_err(|error| {
        format!(
            "SCOPE_PATH_MIGRATION_FAILED: atomically writing {kind} marker {} failed: {}",
            path.display(),
            error
        )
    })
}

fn validate_marker(
    io: &impl MigrationIo,
    path: &Path,
    expected_kind: &str,
    user_hash: &str,
    source: &Path,
    target: &Path,
) -> Result<(), String> {
    let body = io.read_to_string(path).map_err(|error| {
        format!(
            "SCOPE_PATH_MIGRATION_FAILED: read {expected_kind} marker {} failed: {error}",
            path.display()
        )
    })?;
    let expected = marker(expected_kind, user_hash, source, target);
    let valid_json = serde_json::from_str::<MigrationMarker>(&body).is_ok_and(|actual| {
        actual.version == expected.version
            && actual.kind == expected.kind
            && actual.user_hash == expected.user_hash
            && actual.source == expected.source
            && actual.target == expected.target
    });
    let valid_legacy = if expected_kind == "pending" {
        body.lines()
            .any(|line| line == format!("source: {}", source.display()))
            && body
                .lines()
                .any(|line| line == format!("target: {}", target.display()))
    } else {
        body.lines()
            .any(|line| line.starts_with("migrated_at: ") && line.len() > "migrated_at: ".len())
            && body
                .lines()
                .any(|line| line == format!("migrated_from: {}", source.display()))
    };
    if valid_json || valid_legacy {
        Ok(())
    } else {
        Err(format!(
            "SCOPE_PATH_MIGRATION_FAILED: {expected_kind} marker {} is malformed or belongs to another scope",
            path.display()
        ))
    }
}

#[cfg(test)]
#[path = "paths_tests.rs"]
mod tests;
