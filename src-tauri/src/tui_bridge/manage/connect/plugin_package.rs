//! `plugin.install.preview` / `plugin.install`：本机 `.seplugin` 包的预览与安装（K4 照图形版）。
//!
//! 装包本身调 `commands::plugins::install_core`（图形版命令壳调的同一份），这里只多做终端独有的：
//!
//! - **路径校验**（图形版的路径来自文件对话框，这里来自用户手打）：本机绝对路径、扩展名
//!   `.seplugin`、最后一段不是符号链接（不跟随）、是普通文件、不超过图形版同一个大小上限，之后一律用
//!   解析后的真实路径；包只读一次，校验、预览、安装都用这一份字节；
//! - **预览绑定**：预览时记下路径和包的 SHA-256，回一个 `preview_id`；安装时重读重算，对不上
//!   （包被换了、路径变了、预览过期）回 `TUI_BRIDGE_MANAGE_STALE`，免得用户确认的是一个包、装的是另一个；
//! - **宿主侧确认**：安装必须带 `confirm: true`；未签名包还必须带 `developer_mode: true`，否则回
//!   `TUI_BRIDGE_MANAGE_CONFIRM_REQUIRED`（`field` 指明缺哪一项）。宿主设置不允许未签名插件时
//!   由服务层回原码 `PLUGIN_UNSIGNED_INSTALL_DISABLED`，两项都满足才装。

use std::collections::HashMap;
use std::fs::File;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::sync::{LazyLock, Mutex};
use std::time::{Duration, Instant};

use serde_json::{json, Value};
use sha2::{Digest, Sha256};

use super::views::{self, fields, keys, params};
use crate::commands::file_open::PLUGIN_PACKAGE_EXTENSION;
use crate::commands::plugins::install_core::{self, InstallChoice};
use crate::plugin::constants::MAX_PACKAGE_BYTES;
use crate::plugin::host_permissions::HOST_WORKER_ID;
use crate::plugin::installer::PluginInstallGrantSelection;
use crate::plugin::manifest::PluginManifest;
use crate::plugin::worker_policy_grants::manifest_requests_trusted;
use crate::tui_bridge::protocol::connect::codes;
use crate::tui_bridge::protocol::{required_str, BridgeError, BridgeResult};
use crate::tui_bridge::text::localized;

/// 预览多久内可以拿来装（够用户读完权限再确认）。
const PREVIEW_TTL: Duration = Duration::from_secs(10 * 60);
/// 同时记着的预览上限；超了先丢最早的（防客户端狂发预览把内存撑大）。
const MAX_PREVIEWS: usize = 16;
const OP_INSTALL: &str = "tui_plugin_install";
/// 安装前的预览里包签名的三种情况。
const SIGNATURE_OFFICIAL: &str = "official";
const SIGNATURE_UNSIGNED: &str = "unsigned";
/// 带签名但不是内置官方公钥签的（照图形版按开发者来源装，不另要求开发者模式）。
const SIGNATURE_INVALID: &str = "invalid";
const STATUS_UNINSTALLED: &str = "uninstalled";

type PackageDigest = [u8; 32];

/// 一次预览记下的东西：装的时候按它核对。
struct Preview {
    path: PathBuf,
    digest: PackageDigest,
    at: Instant,
}

static PREVIEWS: LazyLock<Mutex<HashMap<String, Preview>>> =
    LazyLock::new(|| Mutex::new(HashMap::new()));

fn package_invalid(path: &str) -> BridgeError {
    localized(
        codes::PLUGIN_PACKAGE_INVALID,
        keys::PACKAGE_INVALID,
        &[("path", path)],
    )
    .with_field(fields::PATH, path)
}

fn stale() -> BridgeError {
    localized(codes::MANAGE_STALE, keys::STALE, &[])
}

/// 校验用户给的包路径（不读内容）：绝对路径、扩展名、不是符号链接、是普通文件、大小在上限内。
pub(super) fn checked_path(raw: &str) -> Result<PathBuf, BridgeError> {
    let path = PathBuf::from(raw);
    let extension_ok = path
        .extension()
        .and_then(|ext| ext.to_str())
        .is_some_and(|ext| ext.eq_ignore_ascii_case(PLUGIN_PACKAGE_EXTENSION));
    if !path.is_absolute() || !extension_ok {
        return Err(package_invalid(raw));
    }
    let metadata = std::fs::symlink_metadata(&path).map_err(|_| package_invalid(raw))?;
    if metadata.file_type().is_symlink() || !metadata.is_file() {
        return Err(package_invalid(raw));
    }
    if metadata.len() > MAX_PACKAGE_BYTES {
        return Err(views::host_error(install_core::package_too_large()));
    }
    // 中间段的链接（含系统自带的目录链接）照常解析，但预览和安装都绑在解析后的真实路径上：
    // 两次之间有人改了中间段指向，真实路径就变了，安装回 STALE。
    std::fs::canonicalize(&path).map_err(|_| package_invalid(raw))
}

/// 读包：最多读到上限多一个字节（读的过程中文件被换大了也拦得住），读完再确认路径仍不是符号链接。
pub(super) fn read_checked(path: &Path, raw: &str) -> Result<Vec<u8>, BridgeError> {
    let file = File::open(path).map_err(|_| package_invalid(raw))?;
    if !file.metadata().is_ok_and(|metadata| metadata.is_file()) {
        return Err(package_invalid(raw));
    }
    let mut bytes = Vec::new();
    file.take(MAX_PACKAGE_BYTES + 1)
        .read_to_end(&mut bytes)
        .map_err(|_| package_invalid(raw))?;
    if bytes.len() as u64 > MAX_PACKAGE_BYTES {
        return Err(views::host_error(install_core::package_too_large()));
    }
    let still_plain =
        std::fs::symlink_metadata(path).is_ok_and(|metadata| !metadata.file_type().is_symlink());
    if !still_plain {
        return Err(package_invalid(raw));
    }
    Ok(bytes)
}

fn digest_of(bytes: &[u8]) -> PackageDigest {
    Sha256::digest(bytes).into()
}

fn previews() -> std::sync::MutexGuard<'static, HashMap<String, Preview>> {
    PREVIEWS
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

/// 记一次预览，回 `preview_id`。顺手清掉过期的，超上限丢最早的。
pub(super) fn remember(path: PathBuf, bytes: &[u8]) -> String {
    let mut table = previews();
    table.retain(|_, preview| preview.at.elapsed() < PREVIEW_TTL);
    while table.len() >= MAX_PREVIEWS {
        let Some(oldest) = table
            .iter()
            .min_by_key(|(_, preview)| preview.at)
            .map(|(id, _)| id.clone())
        else {
            break;
        };
        table.remove(&oldest);
    }
    let id = uuid::Uuid::new_v4().to_string();
    let preview = Preview {
        path,
        digest: digest_of(bytes),
        at: Instant::now(),
    };
    table.insert(id.clone(), preview);
    id
}

/// 安装前核对：预览还在、没过期、路径一样、包内容一样。
pub(super) fn verify(preview_id: &str, path: &Path, bytes: &[u8]) -> Result<(), BridgeError> {
    let table = previews();
    let preview = table
        .get(preview_id)
        .filter(|preview| preview.at.elapsed() < PREVIEW_TTL)
        .ok_or_else(stale)?;
    if preview.path != path || preview.digest != digest_of(bytes) {
        return Err(stale());
    }
    Ok(())
}

fn forget(preview_id: &str) {
    previews().remove(preview_id);
}

pub(super) fn signature_kind(manifest: &PluginManifest) -> &'static str {
    if manifest.signature.is_none() {
        SIGNATURE_UNSIGNED
    } else if install_core::is_official(manifest) {
        SIGNATURE_OFFICIAL
    } else {
        SIGNATURE_INVALID
    }
}

/// 权限分必需 / 可选；可选项带上安装时回传要用的 `worker`（只有宿主级权限带，其余为 `null`）。
pub(super) fn permissions_view(manifest: &PluginManifest) -> Value {
    let entry = |request: &crate::plugin::manifest::PluginRequestedPermission| {
        let worker = (request.worker == HOST_WORKER_ID).then_some(request.worker.as_str());
        json!({ "permission": request.permission, "worker": worker })
    };
    let requests = &manifest.requested_permissions;
    let required: Vec<Value> = requests.iter().filter(|r| !r.optional).map(entry).collect();
    let optional: Vec<Value> = requests.iter().filter(|r| r.optional).map(entry).collect();
    json!({ "required": required, "optional": optional })
}

/// 申请了 trusted 执行策略的 Worker id（安装时要 `approve_trusted_workers: true`）。
fn trusted_workers(manifest: &PluginManifest) -> Vec<String> {
    if !manifest_requests_trusted(manifest) {
        return Vec::new();
    }
    let trusted = crate::plugin::manifest::PluginWorkerExecutionPolicy::Trusted;
    manifest
        .workers
        .iter()
        .filter(|worker| worker.execution_policy == trusted)
        .map(|worker| worker.id.clone())
        .collect()
}

/// 升级时会被删掉的旧凭据（绑定变了或声明没了）：`[{credential_id, label}]`。
fn credential_changes(
    previous: &[crate::plugin::manifest::PluginCredentialManifest],
    next: &PluginManifest,
) -> Vec<Value> {
    previous
        .iter()
        .filter(|old| {
            let current = next.credentials.iter().find(|item| item.id == old.id);
            install_core::credential_binding_changed(old, current)
        })
        .map(|old| json!({ "credential_id": old.id, "label": old.label }))
        .collect()
}

pub(super) async fn preview(params: &Value) -> BridgeResult {
    let raw = required_str(params, params::PACKAGE_PATH)?;
    let path = checked_path(raw)?;
    let bytes = read_checked(&path, raw)?;
    let manifest = install_core::preview(&bytes).map_err(views::host_error)?;
    let state = crate::host::app_state();
    let installed = state
        .plugin_manager
        .registry()
        .get(&manifest.plugin_id)
        .ok()
        .flatten()
        .filter(|record| record.status != STATUS_UNINSTALLED);
    let previous = install_core::installed_credentials(state, &manifest.plugin_id)
        .map_err(views::host_error)?;
    let preview_id = remember(path, &bytes);
    Ok(json!({
        "preview_id": preview_id,
        "plugin_id": manifest.plugin_id,
        "name": manifest.display_name.as_deref().unwrap_or(&manifest.name),
        "version": manifest.version,
        "publisher": manifest.publisher,
        "signature": signature_kind(&manifest),
        "upgrade_from": installed.map(|record| record.version),
        "permissions": permissions_view(&manifest),
        "trusted_workers": trusted_workers(&manifest),
        "credential_changes": credential_changes(&previous, &manifest),
    }))
}

/// 可选权限的勾选：没给按一项都不授予（不沿用服务层「没给这一项」的缺省）。
fn grant_selection(params: &Value) -> Result<Vec<PluginInstallGrantSelection>, BridgeError> {
    match params.get(params::GRANTED_OPTIONAL_PERMISSIONS) {
        None | Some(Value::Null) => Ok(Vec::new()),
        Some(value) => serde_json::from_value(value.clone())
            .map_err(|_| views::bad_param(params::GRANTED_OPTIONAL_PERMISSIONS)),
    }
}

pub(super) async fn install(params: &Value) -> BridgeResult {
    let preview_id = required_str(params, params::PREVIEW_ID)?;
    let raw = required_str(params, params::PACKAGE_PATH)?;
    views::require_confirm(params)?;
    let developer_mode = views::flag(params, params::DEVELOPER_MODE)?;
    let approve_trusted_workers = views::flag(params, params::APPROVE_TRUSTED_WORKERS)?;
    let granted = grant_selection(params)?;
    let path = checked_path(raw)?;
    let bytes = read_checked(&path, raw)?;
    verify(preview_id, &path, &bytes)?;
    let manifest = install_core::preview(&bytes).map_err(views::host_error)?;
    if manifest.signature.is_none() && !developer_mode {
        return Err(views::confirm_required(params::DEVELOPER_MODE));
    }
    let state = crate::host::app_state();
    let _scope = views::write_guard(state, OP_INSTALL).await?;
    let choice = InstallChoice {
        developer_mode,
        granted_optional_permissions: Some(granted),
        approve_trusted_workers,
    };
    let record = install_core::install(state, bytes, choice)
        .await
        .map_err(views::host_error)?;
    forget(preview_id);
    Ok(super::plugins::item_view(&record))
}

#[cfg(test)]
#[path = "plugin_package_tests.rs"]
mod tests;
