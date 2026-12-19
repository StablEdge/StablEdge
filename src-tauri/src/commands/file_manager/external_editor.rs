//! `fs_*` 域：在外部程序中打开文件——代码编辑器（VS Code / Cursor / JetBrains 系 /
//! Zed 等，可定位到行）、按扩展名适用的专用程序（Arduino IDE、WPS / Microsoft Office）。
//! 内置清单见 `external_editor_specs.rs`。
//!
//! - [`fs_list_external_editors`]：探测本机已安装的外部程序。
//! - [`fs_open_in_external_editor`]：用指定程序打开文件，可选行号（办公软件忽略）。
//!
//! 前端只传编辑器 `id`，可执行文件由宿主按内置清单自行探测——不接受前端传入的
//! 程序路径，否则这条命令就成了"启动任意程序"的通道。

use crate::commands::error::{CommandResult, SerializableError};
use crate::state::AppState;
use serde::Serialize;
use std::path::{Path, PathBuf};
#[cfg(feature = "gui")]
use tauri::State;

use super::fs_dispatch::{local_only_error, remote_profile_for};
use super::types::fs_err;

#[path = "external_editor_specs.rs"]
mod specs;
use specs::*;

fn wps_component(path: &Path) -> &'static str {
    let ext = path
        .extension()
        .map(|ext| ext.to_string_lossy().to_ascii_lowercase())
        .unwrap_or_default();
    if EXCEL_EXTS.contains(&ext.as_str()) || ext == "et" {
        "/et"
    } else if POWERPOINT_EXTS.contains(&ext.as_str()) || ext == "dps" {
        "/wpp"
    } else {
        "/wps"
    }
}

/// `fs_list_external_editors` 返回的单个外部程序。
#[derive(Serialize, specta::Type, Debug, Clone, PartialEq, Eq)]
pub struct ExternalEditor {
    pub id: String,
    pub name: String,
    /// 适用扩展名（小写、不带点）；空表示代码编辑器，前端对办公文档不展示它。
    pub extensions: Vec<String>,
    /// 程序图标（PNG data URL），取不到为 `None`；前端回退到通用图标。
    pub icon: Option<String>,
}

fn find_on_path(command: &str) -> Option<PathBuf> {
    let path = std::env::var_os("PATH")?;
    #[cfg(target_os = "windows")]
    let exts: Vec<String> = std::env::var("PATHEXT")
        .unwrap_or_else(|_| ".COM;.EXE;.BAT;.CMD".into())
        .split(';')
        .filter(|e| !e.is_empty())
        .map(|e| e.to_ascii_lowercase())
        .collect();
    for dir in std::env::split_paths(&path) {
        #[cfg(target_os = "windows")]
        for ext in &exts {
            let candidate = dir.join(format!("{command}{ext}"));
            if candidate.is_file() {
                return Some(candidate);
            }
        }
        #[cfg(not(target_os = "windows"))]
        {
            let candidate = dir.join(command);
            if candidate.is_file() {
                return Some(candidate);
            }
        }
    }
    None
}

#[cfg(target_os = "windows")]
fn find_installed(spec: &EditorSpec) -> Option<PathBuf> {
    let under = |base: Option<std::ffi::OsString>, rels: &[&str]| -> Option<PathBuf> {
        let base = PathBuf::from(base?);
        rels.iter().map(|rel| base.join(rel)).find(|p| p.is_file())
    };
    if let Some(p) = under(std::env::var_os("LOCALAPPDATA"), spec.local_app_data) {
        return Some(p);
    }
    for var in ["ProgramFiles", "ProgramFiles(x86)"] {
        if let Some(p) = under(std::env::var_os(var), spec.program_files) {
            return Some(p);
        }
    }
    let versioned = spec.versioned_dir?;
    ["LOCALAPPDATA", "ProgramFiles", "ProgramFiles(x86)"]
        .into_iter()
        .filter_map(std::env::var_os)
        .find_map(|base| newest_versioned(&PathBuf::from(base).join(versioned.root), versioned))
}

/// 多个版本并存时按目录名中的数字段比较取最新（`12.1.0` 大于 `9.9.0`）。
#[cfg(target_os = "windows")]
fn newest_versioned(root: &Path, versioned: VersionedDir) -> Option<PathBuf> {
    let version_key = |name: &str| -> Vec<u64> {
        name.split(|c: char| !c.is_ascii_digit())
            .filter_map(|part| part.parse().ok())
            .collect()
    };
    std::fs::read_dir(root)
        .ok()?
        .flatten()
        .filter_map(|e| {
            let name = e.file_name().to_string_lossy().into_owned();
            let exe = e.path().join(versioned.exe);
            (name.starts_with(versioned.prefix) && exe.is_file()).then(|| (version_key(&name), exe))
        })
        .max_by(|a, b| a.0.cmp(&b.0))
        .map(|(_, exe)| exe)
}

#[cfg(target_os = "macos")]
fn find_installed(spec: &EditorSpec) -> Option<PathBuf> {
    let mut roots = vec![PathBuf::from("/Applications")];
    if let Some(home) = dirs::home_dir() {
        roots.push(home.join("Applications"));
    }
    roots
        .iter()
        .flat_map(|root| spec.mac_bundle.iter().map(move |rel| root.join(rel)))
        .find(|p| p.is_file())
}

#[cfg(not(any(target_os = "windows", target_os = "macos")))]
fn find_installed(_spec: &EditorSpec) -> Option<PathBuf> {
    None
}

fn resolve_executable(spec: &EditorSpec) -> Option<PathBuf> {
    find_installed(spec).or_else(|| spec.path_commands.iter().find_map(|c| find_on_path(c)))
}

fn goto_args(style: GotoStyle, path: &Path, line: Option<u32>) -> Vec<String> {
    let file = crate::security::path_norm::external_string(path);
    match (style, line) {
        (GotoStyle::VsCode, Some(n)) => vec!["--goto".into(), format!("{file}:{n}")],
        (GotoStyle::JetBrains, Some(n)) => vec!["--line".into(), n.to_string(), file],
        (GotoStyle::Sublime, Some(n)) => vec![format!("{file}:{n}")],
        (GotoStyle::NotepadPlusPlus, Some(n)) => vec![format!("-n{n}"), file],
        (GotoStyle::Wps, _) => vec!["/prometheus".into(), wps_component(path).into(), file],
        (GotoStyle::Plain, _) | (_, None) => vec![file],
    }
}

fn applies_to(spec: &EditorSpec, path: &Path) -> bool {
    if spec.extensions.is_empty() {
        return true;
    }
    let ext = path
        .extension()
        .map(|ext| ext.to_string_lossy().to_ascii_lowercase())
        .unwrap_or_default();
    path.is_file() && spec.extensions.contains(&ext.as_str())
}

fn detect_editors() -> Vec<ExternalEditor> {
    EDITORS
        .iter()
        .filter_map(|spec| resolve_executable(spec).map(|exe| (spec, exe)))
        .map(|(spec, exe)| ExternalEditor {
            id: spec.id.into(),
            name: spec.name.into(),
            extensions: spec
                .extensions
                .iter()
                .map(|ext| (*ext).to_string())
                .collect(),
            icon: super::system_app::icon_data_url(&exe),
        })
        .collect()
}

/// 探测本机已安装的外部编辑器（按内置清单顺序返回，未安装的不出现）。
#[cfg(feature = "gui")]
#[tauri::command]
#[specta::specta]
pub async fn fs_list_external_editors() -> CommandResult<Vec<ExternalEditor>> {
    const OP: &str = "fs_list_external_editors";
    tokio::task::spawn_blocking(detect_editors)
        .await
        .map_err(|e| fs_err(OP, "join", e))
}

/// 用指定外部编辑器打开本地文件，`line` 为 1 起算的行号（缺省只打开文件）。
///
/// 未知 `editor_id` / 路径不存在 → `VALIDATION_FAILED`；远程文件 → 本地专属错误；
/// 编辑器未安装或启动失败 → `FS_OP_FAILED`。
#[cfg(feature = "gui")]
#[tauri::command]
#[specta::specta]
pub async fn fs_open_in_external_editor(
    state: State<'_, AppState>,
    editor_id: String,
    path: String,
    line: Option<u32>,
) -> CommandResult<()> {
    const OP: &str = "fs_open_in_external_editor";

    if remote_profile_for(&state, &path).await.is_some() {
        return Err(local_only_error(OP));
    }
    let Some(spec) = EDITORS.iter().find(|e| e.id == editor_id) else {
        return Err(SerializableError::validation(format!(
            "{OP}.editor_id: 未知编辑器: {editor_id}"
        )));
    };
    let target = PathBuf::from(&path);
    if !target.exists() {
        return Err(SerializableError::validation(format!(
            "{OP}.path: 路径不存在: {path}"
        )));
    }
    if !applies_to(spec, &target) {
        return Err(SerializableError::validation(format!(
            "{OP}.path: {} 不支持打开该文件: {path}",
            spec.name
        )));
    }
    let line = line.filter(|n| *n > 0);
    tokio::task::spawn_blocking(move || -> std::io::Result<()> {
        let exe = resolve_executable(spec).ok_or_else(|| {
            std::io::Error::new(
                std::io::ErrorKind::NotFound,
                format!("{} 未安装或不在 PATH 中", spec.name),
            )
        })?;
        let mut cmd = launch_command(spec.style, &exe, &target, line);
        crate::process::no_window::apply_std(&mut cmd);
        cmd.spawn()?;
        Ok(())
    })
    .await
    .map_err(|e| fs_err(OP, "join", e))?
    .map_err(|e| fs_err(OP, "spawn", e))
}

#[path = "external_editor_launch.rs"]
mod launch;
use launch::launch_command;

#[cfg(test)]
#[path = "external_editor_tests.rs"]
mod tests;
