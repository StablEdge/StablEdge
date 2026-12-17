//! 用外部办公软件打开 Office 文件（图形版命令与终端桥共用，不门控）。
//!
//! 从 `commands/office.rs` 原样搬来：按常见安装位置找本机的办公套件，找到就用它打开，
//! 找不到交给系统默认程序。远程项目里的文件不能在本机打开（`SSH_LOCAL_ONLY_OPERATION`）。

use std::path::{Path, PathBuf};

use serde::Serialize;

use crate::commands::error::{CommandResult, SerializableError};
use crate::commands::file_manager::fs_dispatch::{local_only_error, remote_profile_for};
use crate::state::AppState;

const OFFICE_APP_WPS: &str = "wps";
const OFFICE_APP_MS_OFFICE: &str = "microsoft_office";
const OFFICE_APP_LIBRE_OFFICE: &str = "libreoffice";
const OFFICE_APP_SYSTEM: &str = "system";

#[derive(Clone, Debug, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct OfficeExternalApp {
    pub id: String,
    pub label: String,
}

/// 打开 `path`，回用的是哪个程序（找不到办公套件时是系统默认程序）。
pub(crate) async fn open_external(
    state: &AppState,
    path: &str,
    op: &'static str,
) -> CommandResult<OfficeExternalApp> {
    if remote_profile_for(state, path).await.is_some() {
        return Err(local_only_error(op));
    }
    let target = PathBuf::from(path);
    if !target.exists() {
        return Err(SerializableError::validation(format!(
            "{op}.path: 路径不存在: {path}"
        )));
    }
    crate::security::exec_guard::ensure_system_openable(op, &target)?;

    if let Some(app) = preferred_external_app_for_path(&target) {
        // 办公套件是图形程序，`CREATE_NO_WINDOW` 只免掉控制台，不影响它自己的窗口。
        crate::process::no_window::std_command(&app.exe_path)
            .arg(&target)
            .spawn()
            .map_err(|e| SerializableError::from(e.to_string()))?;
        return Ok(app_info(app));
    }
    crate::security::open_path(&target).map_err(|e| SerializableError::from(e.to_string()))?;
    Ok(system_app_info())
}

/// 编辑器按钮上显示的默认程序（按文字处理软件找）。
#[cfg(feature = "gui")]
pub(crate) fn preferred_external_app() -> OfficeExternalApp {
    detect_wps()
        .or_else(|| detect_microsoft_office("WINWORD.EXE"))
        .or_else(detect_libreoffice)
        .map(app_info)
        .unwrap_or_else(system_app_info)
}

fn preferred_external_app_for_path(path: &Path) -> Option<DetectedOfficeApp> {
    let office_exe = match path.extension().and_then(|ext| ext.to_str()) {
        Some(ext) if ext.eq_ignore_ascii_case("pptx") => "POWERPNT.EXE",
        Some(ext) if ext.eq_ignore_ascii_case("xlsx") => "EXCEL.EXE",
        _ => "WINWORD.EXE",
    };
    detect_wps()
        .or_else(|| detect_microsoft_office(office_exe))
        .or_else(detect_libreoffice)
}

struct DetectedOfficeApp {
    id: &'static str,
    label: &'static str,
    exe_path: PathBuf,
}

fn app_info(app: DetectedOfficeApp) -> OfficeExternalApp {
    OfficeExternalApp {
        id: app.id.to_string(),
        label: app.label.to_string(),
    }
}

fn system_app_info() -> OfficeExternalApp {
    OfficeExternalApp {
        id: OFFICE_APP_SYSTEM.to_string(),
        label: "系统默认应用".to_string(),
    }
}

fn detect_wps() -> Option<DetectedOfficeApp> {
    find_first_existing([
        "%LOCALAPPDATA%/Kingsoft/WPS Office/ksolaunch.exe",
        "%ProgramFiles%/Kingsoft/WPS Office/ksolaunch.exe",
        "%ProgramFiles(x86)%/Kingsoft/WPS Office/ksolaunch.exe",
        "%ProgramFiles%/WPS Office/ksolaunch.exe",
        "%ProgramFiles(x86)%/WPS Office/ksolaunch.exe",
    ])
    .map(|exe_path| DetectedOfficeApp {
        id: OFFICE_APP_WPS,
        label: "WPS Office",
        exe_path,
    })
}

fn detect_microsoft_office(exe_name: &str) -> Option<DetectedOfficeApp> {
    let candidates = [
        format!("%ProgramFiles%/Microsoft Office/root/Office16/{exe_name}"),
        format!("%ProgramFiles%/Microsoft Office/Office16/{exe_name}"),
        format!("%ProgramFiles(x86)%/Microsoft Office/root/Office16/{exe_name}"),
        format!("%ProgramFiles(x86)%/Microsoft Office/Office16/{exe_name}"),
        format!("%ProgramFiles%/Microsoft Office/Office15/{exe_name}"),
        format!("%ProgramFiles(x86)%/Microsoft Office/Office15/{exe_name}"),
        format!("%ProgramFiles%/Microsoft Office/Office14/{exe_name}"),
        format!("%ProgramFiles(x86)%/Microsoft Office/Office14/{exe_name}"),
        format!("%ProgramFiles%/Microsoft Office/Office12/{exe_name}"),
        format!("%ProgramFiles(x86)%/Microsoft Office/Office12/{exe_name}"),
    ];
    find_first_existing(candidates.iter().map(String::as_str)).map(|exe_path| DetectedOfficeApp {
        id: OFFICE_APP_MS_OFFICE,
        label: "Microsoft Office",
        exe_path,
    })
}

fn detect_libreoffice() -> Option<DetectedOfficeApp> {
    find_first_existing([
        "%ProgramFiles%/LibreOffice/program/soffice.exe",
        "%ProgramFiles(x86)%/LibreOffice/program/soffice.exe",
    ])
    .map(|exe_path| DetectedOfficeApp {
        id: OFFICE_APP_LIBRE_OFFICE,
        label: "LibreOffice",
        exe_path,
    })
}

fn find_first_existing<'a>(candidates: impl IntoIterator<Item = &'a str>) -> Option<PathBuf> {
    candidates
        .into_iter()
        .filter_map(expand_env_path)
        .find(|path| path.exists())
}

fn expand_env_path(template: &str) -> Option<PathBuf> {
    let mut expanded = template.to_string();
    for key in ["LOCALAPPDATA", "ProgramFiles", "ProgramFiles(x86)"] {
        let token = format!("%{key}%");
        if expanded.contains(&token) {
            expanded = expanded.replace(&token, &std::env::var(key).ok()?);
        }
    }
    let normalized = expanded.replace('/', std::path::MAIN_SEPARATOR_STR);
    Some(Path::new(&normalized).to_path_buf())
}
