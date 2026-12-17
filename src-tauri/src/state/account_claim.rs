//! 设备级旧用户目录到后端账号目录的一次性认领。

use std::path::{Path, PathBuf};

use super::paths::{tenant_user_root, CLAIMED_BY_ACCOUNT, DEFAULT_TENANT_ID, TENANTS, USERS};
use crate::security::skill_script::snapshot_cache::{SnapshotAccount, SnapshotCache, SnapshotHome};

const CLAIM_COPY_IN_PROGRESS: &str = ".claim_copy_in_progress";
const CLAIM_MARKER_TEMP: &str = ".claimed_by_account.tmp";
const CLAIM_RENAME_MAX_ATTEMPTS: usize = 16;
const CLAIM_RENAME_RETRY_MS: u64 = 125;

pub(crate) fn claim_device_root_for_account(
    config_dir: &Path,
    tenant_id: &str,
    device_user_hash: &str,
    account_user_hash: &str,
    backend_user_id: &str,
) -> Result<(), String> {
    if device_user_hash == account_user_hash {
        return Ok(());
    }
    let source = tenant_user_root(config_dir, DEFAULT_TENANT_ID, device_user_hash);
    let target = tenant_user_root(config_dir, tenant_id, account_user_hash);
    if !source.exists() || target.join(CLAIMED_BY_ACCOUNT).is_file() {
        return Ok(());
    }

    // 热切换登出后，设备作用域会重新创建自己的 user.db；再次登录时两个根都
    // 合法存在。账号根已有正式数据库说明它不是待认领的空目录，以账号根为准
    // 并补发一次性 marker，禁止把登出后的设备数据合并进该账号。
    if target.join(crate::storage::db::USER_DB_FILE).is_file() {
        write_claim_marker(&target, backend_user_id, device_user_hash)?;
        tracing::info!(
            code = "SCOPE_PATH_EXISTING_ACCOUNT_ADOPTED",
            "Existing account root adopted without merging device-scope data"
        );
        return Ok(());
    }

    // 一旦任一账号完成认领，设备目录残留（例如复制认领后被句柄锁定、删除
    // 被推迟的旧目录）不再视为冲突：认领是一次性的，后续账号一律从空目录
    // 开始。残留目录不自动删除——旧版本可能在认领后又写入未被认领的新数据。
    if let Some(claimed_source_hash) = existing_claim_source_hash(config_dir, tenant_id)? {
        if claimed_source_hash == device_user_hash {
            tracing::warn!(
                code = "SCOPE_PATH_LEGACY_ROOT_CLEANUP_DEFERRED",
                "Already-claimed legacy device root is still present; leaving it untouched"
            );
        }
        return Ok(());
    }

    let copy_in_progress = target.join(CLAIM_COPY_IN_PROGRESS).is_file();
    if target.exists() && !copy_in_progress {
        reconcile_existing_roots(&source, &target)?;
        if target.exists() {
            return Ok(());
        }
    }
    // 换账号时认领在作用域发布前执行，设备根的池化连接还开着；不先关掉，改名必被占用挡下而退成复制。
    crate::storage::db::user_db_pool::evict(&source);
    crate::storage::db::user_db_pool::evict(&target);
    if let Some(parent) = target.parent() {
        std::fs::create_dir_all(parent)
            .map_err(|e| migration_error(format!("create account parent: {e}")))?;
    }

    if copy_in_progress {
        copy_claim(&source, &target)?;
    } else {
        match rename_account_root_with_retry(&source, &target) {
            Ok(()) => {}
            Err(error) if error.kind() == std::io::ErrorKind::PermissionDenied => {
                tracing::warn!(
                    code = "SCOPE_PATH_CLAIM_COPY_FALLBACK",
                    "Account root rename remained locked; falling back to resumable copy"
                );
                copy_claim(&source, &target)?;
            }
            Err(error) => {
                return Err(migration_error(format!(
                    "claim {} -> {}: {error}",
                    source.display(),
                    target.display()
                )));
            }
        }
    }

    write_claim_marker(&target, backend_user_id, device_user_hash)?;
    let _ = std::fs::remove_file(target.join(CLAIM_COPY_IN_PROGRESS));
    if source.exists() {
        if let Err(error) = std::fs::remove_dir_all(&source) {
            tracing::warn!(
                code = "SCOPE_PATH_LEGACY_ROOT_CLEANUP_DEFERRED",
                %error,
                "Claim completed but locked legacy root could not be removed"
            );
        }
    }
    Ok(())
}

/// 认领之后删掉设备账号那份 Skill 快照缓存 `ss\<u8>`（Q-94）。缓存不在 user_root 里，认领搬不走
/// 它；设备 user_root 已并入账号（不在了）时它不会再被用到，走按账号清理
/// （[`SnapshotCache::purge_account`]）删掉。设备目录还在（未认领、旧目录删除被推迟、登出后重建）就
/// 不动。删不掉只记日志、不影响认领：每次已登录启动都在认领之后再试一次。
/// 启动期本进程还没跑过脚本，不持有任何快照锁，用一个临时的 [`SnapshotCache`] 即可。
pub(crate) fn purge_claimed_device_snapshots(
    config_dir: &Path,
    device_user_hash: &str,
    snapshot_base: Option<PathBuf>,
) {
    if tenant_user_root(config_dir, DEFAULT_TENANT_ID, device_user_hash).exists() {
        return;
    }
    let home = SnapshotHome {
        base: snapshot_base,
        account: SnapshotAccount {
            tenant: DEFAULT_TENANT_ID.to_owned(),
            user: device_user_hash.to_owned(),
        },
    };
    match SnapshotCache::new().purge_account(&home) {
        Ok(0) => {}
        Ok(removed) => tracing::info!(removed, "purged claimed device skill snapshot cache"),
        Err(error) => tracing::warn!(
            code = "SCOPE_PATH_DEVICE_SNAPSHOT_CLEANUP_DEFERRED",
            %error,
            "Claim completed but the device skill snapshot cache could not be removed"
        ),
    }
}

fn reconcile_existing_roots(source: &Path, target: &Path) -> Result<(), String> {
    let source_has_content = directory_has_content(source);
    let target_has_content = directory_has_content(target);
    if source_has_content && target_has_content {
        return Err(migration_error(format!(
            "device root ({}) and account root ({}) both contain data",
            source.display(),
            target.display()
        )));
    }
    if target_has_content || !source_has_content {
        return Ok(());
    }
    std::fs::remove_dir(target).map_err(|e| {
        migration_error(format!(
            "remove empty account root {}: {e}",
            target.display()
        ))
    })
}

fn directory_has_content(path: &Path) -> bool {
    std::fs::read_dir(path)
        .map(|mut entries| entries.next().is_some())
        .unwrap_or(false)
}

/// 返回本安装下已存在认领时记录的 `source_hash`（无认领时为 `None`）。
fn existing_claim_source_hash(
    config_dir: &Path,
    tenant_id: &str,
) -> Result<Option<String>, String> {
    let users_root = config_dir.join(TENANTS).join(tenant_id).join(USERS);
    if !users_root.is_dir() {
        return Ok(None);
    }
    for entry in std::fs::read_dir(users_root)
        .map_err(|e| migration_error(format!("scan claims: {e}")))?
        .filter_map(Result::ok)
    {
        let marker = entry.path().join(CLAIMED_BY_ACCOUNT);
        if !marker.is_file() {
            continue;
        }
        let source_hash = std::fs::read_to_string(&marker)
            .ok()
            .and_then(|content| {
                content.lines().find_map(|line| {
                    line.strip_prefix("source_hash:")
                        .map(|value| value.trim().to_owned())
                })
            })
            .unwrap_or_default();
        return Ok(Some(source_hash));
    }
    Ok(None)
}

fn rename_account_root_with_retry(source: &Path, target: &Path) -> std::io::Result<()> {
    for attempt in 1..=CLAIM_RENAME_MAX_ATTEMPTS {
        match std::fs::rename(source, target) {
            Ok(()) => return Ok(()),
            Err(_) if !source.exists() && target.exists() => return Ok(()),
            Err(error)
                if error.kind() == std::io::ErrorKind::PermissionDenied
                    && attempt < CLAIM_RENAME_MAX_ATTEMPTS =>
            {
                std::thread::sleep(std::time::Duration::from_millis(CLAIM_RENAME_RETRY_MS));
            }
            Err(error) => return Err(error),
        }
    }
    unreachable!("bounded rename loop always returns")
}

fn copy_claim(source: &Path, target: &Path) -> Result<(), String> {
    std::fs::create_dir_all(target)
        .map_err(|e| migration_error(format!("create copy target: {e}")))?;
    std::fs::write(target.join(CLAIM_COPY_IN_PROGRESS), b"resumable\n")
        .map_err(|e| migration_error(format!("write copy recovery marker: {e}")))?;
    copy_directory(source, target)
        .map_err(|e| migration_error(format!("copy locked account root: {e}")))
}

fn copy_directory(source: &Path, target: &Path) -> std::io::Result<()> {
    std::fs::create_dir_all(target)?;
    for entry in std::fs::read_dir(source)? {
        let entry = entry?;
        let source_path = entry.path();
        let target_path = target.join(entry.file_name());
        if entry.file_type()?.is_dir() {
            copy_directory(&source_path, &target_path)?;
        } else {
            std::fs::copy(source_path, target_path)?;
        }
    }
    Ok(())
}

fn write_claim_marker(
    target: &Path,
    backend_user_id: &str,
    device_user_hash: &str,
) -> Result<(), String> {
    let marker = format!(
        "claimed_at: {}\nbackend_user_id: {}\nsource_hash: {}\n",
        chrono::Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Millis, true),
        backend_user_id,
        device_user_hash
    );
    let temporary = target.join(CLAIM_MARKER_TEMP);
    std::fs::write(&temporary, marker)
        .map_err(|e| migration_error(format!("write claim marker: {e}")))?;
    std::fs::rename(&temporary, target.join(CLAIMED_BY_ACCOUNT))
        .map_err(|e| migration_error(format!("publish claim marker: {e}")))
}

fn migration_error(message: String) -> String {
    format!("SCOPE_PATH_MIGRATION_FAILED: {message}")
}

#[cfg(test)]
#[path = "account_claim_tests.rs"]
mod tests;
