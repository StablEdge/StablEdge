//! 系统文件选择框（Linux）：在 GTK 主线程上建，父窗口是调用它的窗口（补录 #14）。
//!
//! Linux 上不走对话框插件的原因见 `native_file_dialog_linux.rs` 文件头。Windows / macOS 前端
//! 照旧走插件（`platform/dialog.ts` 按平台分支），这条命令在那里只报「不支持」。
//! 宿主自己弹的文件框（日志打包存到哪、远程下载存到哪）统一经 [`pick_folder_for_app`] /
//! [`save_file_for_app`]：Linux 走本模块，其它平台照旧调对话框插件，调法与原来一样。
//! 只在 Linux 上用到的纯函数按 `any(target_os = "linux", test)` 编译，其它平台不留死代码。

#[cfg(any(target_os = "linux", test))]
use std::path::Path;
use std::path::PathBuf;

use serde::Deserialize;
use tauri::{AppHandle, Window};
#[cfg(target_os = "linux")]
use tauri::{Manager, Runtime};
#[cfg(not(target_os = "linux"))]
use tauri_plugin_dialog::DialogExt;

use crate::commands::error::{CommandResult, SerializableError};

/// 选择框出错（建框失败、主线程排不上、框没回应就没了）；message 是原因。
pub(crate) const NATIVE_FILE_DIALOG_FAILED: &str = "NATIVE_FILE_DIALOG_FAILED";
/// 「所有文件」：扩展名写成 `*` 时不按扩展名过滤。
#[cfg(any(target_os = "linux", test))]
const ANY_EXTENSION: &str = "*";
/// 这些字符在 GTK 的文件名通配里有特殊含义，扩展名里带了就整条不用（正常扩展名不会有）。
#[cfg(any(target_os = "linux", test))]
const GLOB_SPECIAL: &[char] = &['*', '?', '[', ']'];

/// 选什么。`save` 是另存为：选一个（可能还不存在的）文件，已存在时框里先确认覆盖。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub enum NativeFileDialogKind {
    OpenFile,
    OpenFiles,
    OpenDirectory,
    OpenDirectories,
    Save,
}

#[cfg(any(target_os = "linux", test))]
impl NativeFileDialogKind {
    pub(crate) fn multiple(self) -> bool {
        matches!(self, Self::OpenFiles | Self::OpenDirectories)
    }

    pub(crate) fn directory(self) -> bool {
        matches!(self, Self::OpenDirectory | Self::OpenDirectories)
    }

    pub(crate) fn save(self) -> bool {
        self == Self::Save
    }
}

/// 扩展名过滤器，与对话框插件的 `DialogFilter` 同形（`extensions` 不带点）。
#[derive(Debug, Clone, Deserialize, specta::Type)]
pub struct NativeFileDialogFilter {
    pub name: String,
    pub extensions: Vec<String>,
}

/// 打开选择框的参数，字段与 `platform/dialog.ts` 的选项一一对应。
#[cfg_attr(not(target_os = "linux"), allow(dead_code))] // 只有 Linux 实现读这些字段
#[derive(Debug, Clone, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct NativeFileDialogRequest {
    pub kind: NativeFileDialogKind,
    pub title: Option<String>,
    /// 初始位置：目录就打开这个目录；文件就打开所在目录，另存为时再预填文件名。
    pub default_path: Option<String>,
    pub filters: Vec<NativeFileDialogFilter>,
}

/// 打开系统文件选择框（只有 Linux 实现，父窗口是调用方窗口）。用户取消返回 `null`，
/// 选中返回绝对路径列表（单选也是一项的列表）。其它平台报 `NATIVE_FILE_DIALOG_FAILED`。
#[tauri::command]
#[specta::specta]
pub async fn native_file_dialog_pick(
    window: Window,
    request: NativeFileDialogRequest,
) -> CommandResult<Option<Vec<String>>> {
    const OP: &str = "native_file_dialog_pick";
    #[cfg(target_os = "linux")]
    {
        let app = window.app_handle().clone();
        let picked = linux::pick(&app, Some(window), request)
            .await
            .map_err(|error| failed(OP, &error))?;
        Ok(picked.map(|paths| {
            paths
                .into_iter()
                .map(|path| path.to_string_lossy().into_owned())
                .collect()
        }))
    }
    #[cfg(not(target_os = "linux"))]
    {
        let _ = (window, request);
        Err(failed(OP, "only implemented on Linux"))
    }
}

/// 宿主自己弹框：父窗口取最近聚焦的工作区窗口（没有就不设父窗口），只要第一项。
#[cfg(target_os = "linux")]
async fn pick_one_for_app<R: Runtime>(
    app: &AppHandle<R>,
    request: NativeFileDialogRequest,
) -> Result<Option<PathBuf>, String> {
    let parent = super::window_workspace::last_focused_workspace_window(app);
    let picked = linux::pick(app, parent, request).await?;
    Ok(picked.and_then(|paths| paths.into_iter().next()))
}

/// 宿主自己弹「选一个目录」。取消为 `None`。
pub(crate) async fn pick_folder_for_app(app: &AppHandle) -> Result<Option<PathBuf>, String> {
    #[cfg(target_os = "linux")]
    {
        let request = NativeFileDialogRequest {
            kind: NativeFileDialogKind::OpenDirectory,
            title: None,
            default_path: None,
            filters: Vec::new(),
        };
        pick_one_for_app(app, request).await
    }
    #[cfg(not(target_os = "linux"))]
    {
        let app = app.clone();
        let picked =
            crate::runtime::spawn_blocking(move || app.dialog().file().blocking_pick_folder())
                .await
                .map_err(|error| error.to_string())?;
        picked
            .map(|path| path.into_path().map_err(|error| error.to_string()))
            .transpose()
    }
}

/// 宿主自己弹「另存为」：预填文件名，按一组扩展名过滤。取消为 `None`。
pub(crate) async fn save_file_for_app(
    app: &AppHandle,
    file_name: String,
    filter: NativeFileDialogFilter,
) -> Result<Option<PathBuf>, String> {
    #[cfg(target_os = "linux")]
    {
        let request = NativeFileDialogRequest {
            kind: NativeFileDialogKind::Save,
            title: None,
            default_path: Some(file_name),
            filters: vec![filter],
        };
        pick_one_for_app(app, request).await
    }
    #[cfg(not(target_os = "linux"))]
    {
        let app = app.clone();
        let picked = crate::runtime::spawn_blocking(move || {
            let extensions: Vec<&str> = filter.extensions.iter().map(String::as_str).collect();
            app.dialog()
                .file()
                .set_file_name(file_name)
                .add_filter(filter.name.as_str(), &extensions)
                .blocking_save_file()
        })
        .await
        .map_err(|error| error.to_string())?;
        picked
            .map(|path| path.into_path().map_err(|error| error.to_string()))
            .transpose()
    }
}

fn failed(op: &str, error: &str) -> SerializableError {
    SerializableError::new(NATIVE_FILE_DIALOG_FAILED, format!("{op}: {error}"))
}

#[cfg(any(target_os = "linux", test))]
/// 一组扩展名对应的 GTK 通配：每个字母写成 `[xX]` 不分大小写；`*` 表示不过滤；
/// 带通配特殊字符的扩展名丢掉；去重保序。
pub(crate) fn extension_patterns(extensions: &[String]) -> Vec<String> {
    let mut patterns: Vec<String> = Vec::new();
    for extension in extensions {
        let extension = extension.trim().trim_start_matches('.');
        let pattern = if extension.is_empty() || extension == ANY_EXTENSION {
            ANY_EXTENSION.to_owned()
        } else if extension.contains(GLOB_SPECIAL) {
            continue;
        } else {
            format!("*.{}", case_insensitive(extension))
        };
        if !patterns.contains(&pattern) {
            patterns.push(pattern);
        }
    }
    patterns
}

#[cfg(any(target_os = "linux", test))]
fn case_insensitive(text: &str) -> String {
    text.chars()
        .map(|ch| {
            let lower = ch.to_lowercase().collect::<String>();
            let upper = ch.to_uppercase().collect::<String>();
            if lower == upper || lower.chars().count() != 1 || upper.chars().count() != 1 {
                ch.to_string()
            } else {
                format!("[{lower}{upper}]")
            }
        })
        .collect()
}

/// 选择框打开时的位置。
#[cfg(any(target_os = "linux", test))]
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct InitialLocation {
    pub folder: Option<PathBuf>,
    /// 只有另存为才预填文件名。
    pub name: Option<String>,
}

#[cfg(any(target_os = "linux", test))]
/// 按初始路径定打开位置：是目录就进这个目录；否则进它的上级目录，另存为时预填文件名。
pub(crate) fn initial_location(
    default_path: Option<&str>,
    save: bool,
    is_dir: impl Fn(&Path) -> bool,
) -> Option<InitialLocation> {
    let raw = default_path.map(str::trim).filter(|raw| !raw.is_empty())?;
    let path = Path::new(raw);
    if is_dir(path) {
        return Some(InitialLocation {
            folder: Some(path.to_path_buf()),
            name: None,
        });
    }
    let folder = path
        .parent()
        .filter(|parent| !parent.as_os_str().is_empty())
        .map(Path::to_path_buf);
    let name = save
        .then(|| path.file_name())
        .flatten()
        .map(|name| name.to_string_lossy().into_owned());
    (folder.is_some() || name.is_some()).then_some(InitialLocation { folder, name })
}

#[cfg(target_os = "linux")]
#[path = "native_file_dialog_linux.rs"]
mod linux;

#[cfg(test)]
#[path = "native_file_dialog_tests.rs"]
mod tests;
