use std::collections::{BTreeMap, HashSet};
use std::path::Path;

use super::{
    layout, ManifestError, PluginWorkspaceCaptureProvider, PluginWorkspaceDrops,
    PluginWorkspaceManifest,
};

pub(super) fn safe_payload_path(value: &str) -> bool {
    safe_relative(Path::new(value))
        && value
            .replace('\\', "/")
            .starts_with(&format!("{}/", layout::PAYLOAD_DIR))
}

pub(super) fn safe_workspace_entrypoint(value: &str) -> bool {
    safe_payload_path(value)
        && value.replace('\\', "/").starts_with("payload/ui/")
        && value.to_ascii_lowercase().ends_with(".html")
}

pub(super) fn safe_worker_entrypoint(value: &str) -> bool {
    safe_payload_path(value) && value.replace('\\', "/").starts_with("payload/worker/")
}

pub(super) fn safe_skill_entrypoint(value: &str) -> bool {
    safe_payload_path(value)
        && value.replace('\\', "/").starts_with("payload/agent/")
        && value.to_ascii_lowercase().ends_with(".md")
}

pub(super) fn safe_resource_path(value: &str) -> bool {
    safe_payload_path(value) && value.replace('\\', "/").starts_with("payload/resources/")
}

pub(super) fn valid_workspace_id(value: &str) -> bool {
    (2..=48).contains(&value.len())
        && value.bytes().enumerate().all(|(index, byte)| {
            if index == 0 {
                byte.is_ascii_lowercase()
            } else {
                byte.is_ascii_lowercase() || byte.is_ascii_digit() || matches!(byte, b'_' | b'-')
            }
        })
}

pub(super) fn valid_local_id(value: &str) -> bool {
    valid_workspace_id(value)
}

pub(super) fn valid_topbar_method(value: &str) -> bool {
    value.starts_with("topbar.")
        && value.len() <= 80
        && value
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'.' | b'_' | b'-'))
}

pub(super) fn valid_service_id(value: &str) -> bool {
    (3..=128).contains(&value.len())
        && value.bytes().enumerate().all(|(index, byte)| {
            if index == 0 {
                byte.is_ascii_lowercase()
            } else {
                byte.is_ascii_lowercase() || byte.is_ascii_digit() || matches!(byte, b'.' | b'-')
            }
        })
}

pub(super) fn valid_publisher_key_id(value: &str) -> bool {
    (3..=128).contains(&value.len())
        && value
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'.' | b'-' | b'_'))
}

pub(super) fn validate_workspaces(
    workspaces: &[PluginWorkspaceManifest],
    files: &BTreeMap<String, String>,
    worker_ids: &HashSet<&str>,
) -> Result<(), ManifestError> {
    let mut ids = HashSet::new();
    for workspace in workspaces {
        if !valid_workspace_id(&workspace.id)
            || workspace.title.trim().is_empty()
            || workspace.title.len() > 80
            || workspace.bridge_version
                != super::super::generated_workspace_protocol::PROTOCOL_VERSION
            || !safe_workspace_entrypoint(&workspace.entrypoint)
            || !files.contains_key(&workspace.entrypoint.replace('\\', "/"))
            || workspace.allowed_placements.is_empty()
            || !workspace
                .allowed_placements
                .contains(&workspace.default_placement)
            || workspace
                .worker
                .as_deref()
                .is_some_and(|worker| !worker_ids.contains(worker))
            || workspace.drops.as_ref().is_some_and(invalid_drops)
            || invalid_capture_providers(workspace.capture_providers.as_deref().unwrap_or_default())
            || !ids.insert(workspace.id.as_str())
        {
            return Err(ManifestError::InvalidField("contributions"));
        }
    }
    Ok(())
}

fn invalid_capture_providers(providers: &[PluginWorkspaceCaptureProvider]) -> bool {
    let mut ids = HashSet::new();
    providers.len() > 8
        || providers.iter().any(|provider| {
            !valid_local_id(&provider.id)
                || !ids.insert(provider.id.as_str())
                || provider.description.trim().is_empty()
                || provider.description.len() > 160
                || !(256..=4096).contains(&provider.max_long_edge)
        })
}

/// `drops` 取值收紧：扩展名小写字母数字（不含点）、数量与单文件体积有硬顶。
/// 1 GiB 上限对齐 blob 存储的单对象量级——更大的输入不该走拖放摆渡。
fn invalid_drops(drops: &PluginWorkspaceDrops) -> bool {
    let mut seen = HashSet::new();
    drops.extensions.is_empty()
        || drops.extensions.len() > 16
        || drops.extensions.iter().any(|ext| {
            !(1..=16).contains(&ext.len())
                || !ext
                    .bytes()
                    .all(|byte| byte.is_ascii_lowercase() || byte.is_ascii_digit())
                || !seen.insert(ext.as_str())
        })
        || !(1..=16).contains(&drops.max_files)
        || !(1..=1 << 30).contains(&drops.max_bytes)
}

pub(super) fn invalid_ui_asset_location(value: &str) -> bool {
    let path = Path::new(value);
    let is_ui_asset = matches!(
        path.extension()
            .and_then(|part| part.to_str())
            .unwrap_or_default()
            .to_ascii_lowercase()
            .as_str(),
        "html" | "css" | "js" | "mjs"
    );
    is_ui_asset && !value.replace('\\', "/").starts_with("payload/ui/")
}

pub(super) fn invalid_v3_asset_location(value: &str) -> bool {
    let normalized = value.replace('\\', "/");
    match Path::new(value)
        .extension()
        .and_then(|part| part.to_str())
        .unwrap_or_default()
        .to_ascii_lowercase()
        .as_str()
    {
        "html" | "css" => !normalized.starts_with("payload/ui/"),
        "js" | "mjs" => {
            !normalized.starts_with("payload/ui/") && !normalized.starts_with("payload/worker/")
        }
        _ => false,
    }
}

/// 清单内相对路径。非 UTF-8 一律拒绝，其余见 [`safe_relative_str`]。
pub(super) fn safe_relative(path: &Path) -> bool {
    path.to_str().is_some_and(safe_relative_str)
}

/// 先把 `\` 换成 `/` 再按 `/` 逐段校验，不用本机 `Path::components()`，各平台判定一致
/// （否则类 Unix 上 `payload\..\a` 会被当成普通文件名放行，而下游又按 `/` 使用）。
/// 拒绝：空串、含 NUL、空段（开头 `/`、`//`、结尾 `/`）、`.` / `..` 段、
/// 任一段含 `:`（盘符 `C:`、ADS 流 `a:b`、`\\?\` 前缀等）。
pub(crate) fn safe_relative_str(value: &str) -> bool {
    !value.is_empty()
        && !value.contains('\0')
        && value.replace('\\', "/").split('/').all(|segment| {
            !segment.is_empty() && segment != "." && segment != ".." && !segment.contains(':')
        })
}

pub(super) fn valid_sha256(value: &str) -> bool {
    value.len() == 64 && value.bytes().all(|byte| byte.is_ascii_hexdigit())
}
