//! 「可用 CLI」的唯一筛选：已启用，且检测为已安装或按需下载（npx）。
//!
//! `/secure/cli/index`（给 `<cli_index>`）和 Tauri 命令 `cli_list_available`（给 F17「已装载 › 全部」）
//! 都只经 [`available`] 取名单，各自再投影成自己的 DTO；不在别处另写筛选条件。
//! 调用写法 [`invocation`] 也只在这里算，两条路径拿到的是同一个值。

use super::npx;
use super::types::{CliAvailableTool, CliToolEntry, CliToolStatus};
use std::path::Path;

/// 一条登记是否算「可用」：`enabled && (installed || on_demand)`。
pub fn is_available(entry: &CliToolEntry) -> bool {
    entry.enabled
        && matches!(
            entry.status,
            CliToolStatus::Installed | CliToolStatus::OnDemand
        )
}

/// 模型在 terminal 里调用它的写法：npx 条目是 `npx --yes [--ignore-scripts] <spec>`；
/// 有 shim 的条目是条目名（`runtime/cli-bin/<name>.cmd`，见 [`super::shim`]）；
/// 其余是登记路径的文件名，没有路径时用条目名。
pub fn invocation(entry: &CliToolEntry) -> String {
    if let Some(spec) = entry.npx_spec.as_deref() {
        return npx::invocation(spec, entry.npx_ignore_scripts);
    }
    if super::shim::eligible(entry) {
        return entry.name.clone();
    }
    // macOS（mac 分支）：登记路径所在目录不在 Agent PATH 上，只写文件名找不到，改给绝对路径。
    #[cfg(target_os = "macos")]
    if let Some(path) = super::shim_macos::path_invocation(entry) {
        return path;
    }
    entry
        .path
        .as_deref()
        .and_then(|path| Path::new(path).file_name())
        .map(|file| file.to_string_lossy().into_owned())
        .unwrap_or_else(|| entry.name.clone())
}

/// 可用条目（保持登记表的名称顺序）。
pub fn available(entries: &[CliToolEntry]) -> Vec<CliAvailableTool> {
    entries
        .iter()
        .filter(|entry| is_available(entry))
        .map(|entry| CliAvailableTool {
            name: entry.name.clone(),
            summary: entry.summary.clone(),
            version: entry.version.clone(),
            path: entry.path.clone(),
            secret_env_names: entry.secret_env_names.clone(),
            invocation: invocation(entry),
        })
        .collect()
}
