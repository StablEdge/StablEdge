//! 系统默认应用的身份与图标。
//!
//! 右键「在哪里打开」要把真实应用图标摆出来（用户默认浏览器是 Edge 还是 Chrome、
//! 这个文件关联的默认程序是什么、VS Code / Cursor 长什么样），所以图标在宿主侧从
//! 可执行文件 / 文件路径提取：提取一次后进程内按路径缓存，前端另有一层缓存并先渲染
//! 旧值、再后台刷新，打开菜单不会等图标。
//!
//! 只有 Windows 从 shell 取图标；其它平台返回 `None`，前端回退到通用图标，行为与
//! 加这个能力之前一致。

#[cfg(feature = "gui")]
use crate::commands::error::CommandResult;
use serde::Serialize;
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};

/// 前端直接塞进 `<img src>` 的 PNG data URL 前缀。
const ICON_DATA_URL_PREFIX: &str = "data:image/png;base64,";

/// 可执行文件名（小写、不含扩展名）→ 展示名；表外程序直接用文件名。
const BROWSER_NAMES: &[(&str, &str)] = &[
    ("msedge", "Microsoft Edge"),
    ("chrome", "Google Chrome"),
    ("firefox", "Mozilla Firefox"),
    ("brave", "Brave"),
    ("opera", "Opera"),
    ("vivaldi", "Vivaldi"),
    ("safari", "Safari"),
    ("arc", "Arc"),
];

/// 系统应用图标的种类。前端 `SYSTEM_APP_ICON_KIND` 与这两个值保持一致。
const SYSTEM_APP_EXPLORER: &str = "explorer";
const SYSTEM_APP_TERMINAL: &str = "terminal";

/// 默认浏览器；`icon` 取不到时为 `None`。
#[derive(Clone, Debug, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct SystemBrowserInfo {
    /// 稳定标识（可执行文件名去掉 `.exe`），前端据此做品牌色 / 特判。
    pub id: String,
    /// 展示名，用于「在 Microsoft Edge 中打开」。
    pub name: String,
    /// 16~32px PNG data URL。
    pub icon: Option<String>,
}

/// 读系统默认浏览器（按 `https` 协议的处理程序），连同它的图标一起返回。
#[cfg(feature = "gui")]
#[tauri::command]
#[specta::specta]
pub async fn fs_default_browser() -> CommandResult<Option<SystemBrowserInfo>> {
    const OP: &str = "fs_default_browser";
    tokio::task::spawn_blocking(detect_default_browser)
        .await
        .map_err(|e| super::types::fs_err(OP, "join", e))
}

#[cfg(target_os = "windows")]
fn detect_default_browser() -> Option<SystemBrowserInfo> {
    let exe = super::fs_local_ops::default_browser_executable()?;
    let (id, name) = browser_identity(&exe);
    Some(SystemBrowserInfo {
        id,
        name,
        icon: icon_data_url(&exe),
    })
}

#[cfg(not(target_os = "windows"))]
fn detect_default_browser() -> Option<SystemBrowserInfo> {
    None
}

/// 读本地文件 / 文件夹在 shell 里的图标（PNG data URL），用于「用系统默认程序打开」
/// 这类菜单项显示真实关联程序图标。路径不存在或取不到图标都返回 `None`。
#[cfg(feature = "gui")]
#[tauri::command]
#[specta::specta]
pub async fn fs_path_icon(path: String) -> CommandResult<Option<String>> {
    const OP: &str = "fs_path_icon";
    tokio::task::spawn_blocking(move || {
        let path = PathBuf::from(path);
        path.exists().then(|| icon_data_url(&path)).flatten()
    })
    .await
    .map_err(|e| super::types::fs_err(OP, "join", e))
}

/// 系统自带程序的图标（资源管理器 / 终端），供文件树右键的「在文件管理器中打开」
/// 「在集成终端中打开」显示真实图标。未知种类或非 Windows 返回 `None`。
#[cfg(feature = "gui")]
#[tauri::command]
#[specta::specta]
pub async fn fs_system_app_icon(kind: String) -> CommandResult<Option<String>> {
    const OP: &str = "fs_system_app_icon";
    tokio::task::spawn_blocking(move || {
        system_app_executable(&kind).and_then(|path| icon_data_url(&path))
    })
    .await
    .map_err(|e| super::types::fs_err(OP, "join", e))
}

#[cfg(target_os = "windows")]
fn system_app_executable(kind: &str) -> Option<PathBuf> {
    match kind {
        SYSTEM_APP_EXPLORER => std::env::var_os("WINDIR")
            .map(|dir| PathBuf::from(dir).join("explorer.exe"))
            .filter(|path| path.is_file()),
        SYSTEM_APP_TERMINAL => {
            // Windows Terminal 装了就用它的图标；没装退回 cmd，和集成终端的行为一致。
            let wt_alias = std::env::var_os("LOCALAPPDATA")
                .map(|dir| PathBuf::from(dir).join("Microsoft/WindowsApps/wt.exe"))
                .filter(|path| path.is_file());
            wt_alias.or_else(|| {
                std::env::var_os("WINDIR")
                    .map(|dir| PathBuf::from(dir).join("System32/cmd.exe"))
                    .filter(|path| path.is_file())
            })
        }
        _ => None,
    }
}

#[cfg(not(target_os = "windows"))]
fn system_app_executable(_kind: &str) -> Option<PathBuf> {
    None
}

/// 可执行文件名 → (标识, 展示名)。`msedge.exe` → (`msedge`, `Microsoft Edge`)。
#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
fn browser_identity(exe: &Path) -> (String, String) {
    let file = exe
        .file_name()
        .map(|name| name.to_string_lossy().to_ascii_lowercase())
        .unwrap_or_default();
    let id = file.strip_suffix(".exe").unwrap_or(&file).to_string();
    let name = BROWSER_NAMES
        .iter()
        .find(|(known, _)| *known == id)
        .map(|(_, label)| (*label).to_string());
    (id.clone(), name.unwrap_or(id))
}

static ICON_CACHE: OnceLock<Mutex<HashMap<PathBuf, Option<String>>>> = OnceLock::new();

/// 可执行文件的图标（PNG data URL）。同一路径在进程内只提取一次，失败也缓存，
/// 避免每次打开菜单都去碰一遍 shell。
#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
pub(super) fn icon_data_url(exe: &Path) -> Option<String> {
    let cache = ICON_CACHE.get_or_init(|| Mutex::new(HashMap::new()));
    let mut guard = match cache.lock() {
        Ok(guard) => guard,
        Err(poisoned) => poisoned.into_inner(),
    };
    if let Some(hit) = guard.get(exe) {
        return hit.clone();
    }
    let icon = extract_icon_png(exe).map(png_data_url);
    guard.insert(exe.to_path_buf(), icon.clone());
    icon
}

/// PNG 字节 → 前端可直接塞进 `<img src>` 的 data URL。
#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
pub(super) fn png_data_url(png: Vec<u8>) -> String {
    use base64::Engine as _;
    format!(
        "{ICON_DATA_URL_PREFIX}{}",
        base64::engine::general_purpose::STANDARD.encode(png)
    )
}

#[cfg(not(target_os = "windows"))]
fn extract_icon_png(_exe: &Path) -> Option<Vec<u8>> {
    None
}

/// 提取跑在专用 STA 线程上且不碰具体文件的 shell 扩展，原因见 `shell_icon`。
#[cfg(target_os = "windows")]
fn extract_icon_png(path: &Path) -> Option<Vec<u8>> {
    super::shell_icon::extract_icon_png(path)
}

#[cfg(test)]
mod tests {
    use super::browser_identity;
    #[cfg(feature = "gui")]
    use super::{fs_path_icon, fs_system_app_icon};
    use std::path::Path;

    #[test]
    fn browser_identity_maps_known_products() {
        let (id, name) = browser_identity(Path::new(
            "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
        ));
        assert_eq!(id, "msedge");
        assert_eq!(name, "Microsoft Edge");
    }

    #[test]
    fn browser_identity_falls_back_to_file_stem() {
        let (id, name) = browser_identity(Path::new("D:/Apps/Thorium.exe"));
        assert_eq!(id, "thorium");
        assert_eq!(name, "thorium");
    }

    #[cfg(feature = "gui")]
    #[tokio::test]
    async fn path_icon_of_missing_path_is_none() {
        // 不存在的路径不该去问 shell，也不该报错——菜单只是回退到通用图标。
        assert!(matches!(
            fs_path_icon("D:/stabl-edge-does-not-exist/x.png".into()).await,
            Ok(None)
        ));
    }

    #[cfg(feature = "gui")]
    #[tokio::test]
    async fn system_app_icon_unknown_kind_is_none() {
        assert!(matches!(fs_system_app_icon("bogus".into()).await, Ok(None)));
    }
}
