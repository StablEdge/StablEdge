//! 启动脚本前核验遮挡（仅 Windows），不通过就 fail closed（`SandboxError::MaskIncomplete`）。
//!
//! 快路径只改 P 这一层：P 的子项上物理存着的继承 ACE 不动。正常情况下它们不含本工作区的 SID
//! （铺持久授权时 P 已断开、遍历不进 P），但整树恢复、用户手工改权限、旧版本留下的 ACE 都可能让
//! P 的子项带着越权的允许。所以每次启动前查应用数据类 P 本身和它的直接子项（运行根除外）：
//!
//! - 禁止的 SID：本次运行的 SID、ALL APPLICATION PACKAGES、ALL RESTRICTED APPLICATION PACKAGES、
//!   占位能力 SID，联网时再加 internetClient——进程令牌里有的都算；掩码超出通道权限即越权。
//! - 显式越权（例如有人给 config.json 显式授了本 SID）：直接拒绝，不替用户改显式 ACE。
//! - 继承越权：在 P 的子树里清掉这些 SID 的继承允许（运行根子树除外），清完复查；清不掉也拒绝。
//!   清只会让 P 子树的权限更严（只删 AppContainer / 能力 SID 的允许），用户进程不受影响。
//! - 读不到 DACL 的一律当越权；已经不存在的子项跳过。
//!
//! 只查直接子项是成本上的取舍：更深的越权继承 ACE 只可能来自整树恢复，而整树恢复会把 P 的子树
//! 整体重算，越权会在 P 自己或直接子项上先露出来。

use super::windows_acl::lock_key;
use super::windows_acl_deny::PASSAGE;
use super::windows_acl_edit::sid_bytes;
use super::windows_acl_image::{is_inherited, read_image};
use super::windows_grant_ace::exceeds;
use super::windows_grant_walk::{run as walk, Walk, WalkMode};
use super::windows_identity::comparable;
use super::SandboxError;
use std::path::{Path, PathBuf};
use std::sync::atomic::AtomicU64;

/// ALL APPLICATION PACKAGES / ALL RESTRICTED APPLICATION PACKAGES。
const ALL_APP_PACKAGES: &str = "S-1-15-2-1";
const ALL_RESTRICTED_APP_PACKAGES: &str = "S-1-15-2-2";
/// internetClient 能力。
const INTERNET_CLIENT_CAPABILITY: &str = "S-1-15-3-1";

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Finding {
    Clean,
    Inherited,
    Blocking,
}

/// 本次运行的进程令牌里会出现的、P 上不许越权的 SID（二进制形式）。
pub(super) fn forbidden_sids(
    run_sid: &str,
    capability_sids: &[String],
    online: bool,
) -> Result<Vec<Vec<u8>>, SandboxError> {
    let mut texts: Vec<&str> = vec![run_sid, ALL_APP_PACKAGES, ALL_RESTRICTED_APP_PACKAGES];
    texts.extend(capability_sids.iter().map(String::as_str));
    if online {
        texts.push(INTERNET_CLIENT_CAPABILITY);
    }
    texts
        .into_iter()
        .map(|text| sid_bytes(text).map_err(|_| SandboxError::Setup))
        .collect()
}

/// 核验应用数据类 P（`protected`）；`run_roots` 的子树不查也不清。
pub(super) fn verify(
    protected: &[PathBuf],
    run_roots: &[PathBuf],
    forbidden: &[Vec<u8>],
) -> Result<(), SandboxError> {
    let exclude: Vec<String> = run_roots
        .iter()
        .map(|root| comparable(&lock_key(root)))
        .collect();
    for path in protected {
        match inspect(path, &exclude, forbidden) {
            Finding::Clean => {}
            Finding::Blocking => return Err(SandboxError::MaskIncomplete),
            Finding::Inherited => strip(path, &exclude, forbidden)?,
        }
    }
    Ok(())
}

fn strip(path: &Path, exclude: &[String], forbidden: &[Vec<u8>]) -> Result<(), SandboxError> {
    let processed = AtomicU64::new(0);
    let report = walk(&Walk {
        root: path,
        mode: WalkMode::Strip,
        sids: forbidden,
        exclude,
        locked: &[],
        processed: &processed,
        should_stop: &|| false,
    });
    tracing::info!(
        changed = report.changed,
        failures = report.failure_count,
        "sandbox mask verify stripped inherited allows"
    );
    if report.failure_count > 0 || inspect(path, exclude, forbidden) != Finding::Clean {
        return Err(SandboxError::MaskIncomplete);
    }
    Ok(())
}

fn inspect(protected: &Path, exclude: &[String], forbidden: &[Vec<u8>]) -> Finding {
    let mut targets = vec![protected.to_path_buf()];
    match std::fs::read_dir(protected) {
        Ok(entries) => {
            for entry in entries {
                let Ok(entry) = entry else {
                    return Finding::Blocking;
                };
                let path = entry.path();
                let is_link = entry
                    .file_type()
                    .map(|kind| kind.is_symlink())
                    .unwrap_or(false);
                if !exclude.contains(&comparable(&path)) && !is_link {
                    targets.push(path);
                }
            }
        }
        Err(_) => return Finding::Blocking,
    }
    let mut finding = Finding::Clean;
    for path in &targets {
        let image = match read_image(path) {
            Ok(image) => image,
            Err(_) if !path.exists() => continue,
            Err(_) => return Finding::Blocking,
        };
        for ace in image
            .aces
            .iter()
            .filter(|ace| exceeds(ace, forbidden, PASSAGE))
        {
            if !is_inherited(ace) {
                return Finding::Blocking;
            }
            finding = Finding::Inherited;
        }
    }
    finding
}

#[cfg(test)]
#[path = "windows_mask_verify_tests.rs"]
mod tests;
