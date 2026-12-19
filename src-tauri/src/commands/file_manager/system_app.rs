//! 系统默认应用的身份与图标。
//!
//! 右键「在哪里打开」要把真实应用图标摆出来（用户默认浏览器是 Edge 还是 Chrome、
//! 这个文件关联的默认程序是什么、VS Code / Cursor 长什么样），所以图标在宿主侧从
//! 可执行文件 / 文件路径提取：提取一次后进程内按路径缓存，前端另有一层缓存并先渲染
//! 旧值、再后台刷新，打开菜单不会等图标。
//!
//! Windows 从 shell 取图标；macOS 用 `NSWorkspace`（`URLForApplicationToOpenURL:` 找默认
//! 浏览器、`iconForFile:` 取图标，都不需要权限）；其它平台返回 `None`，前端回退到
//! 通用图标，行为与加这个能力之前一致。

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
#[cfg(any(target_os = "windows", target_os = "macos"))]
const SYSTEM_APP_EXPLORER: &str = "explorer";
#[cfg(any(target_os = "windows", target_os = "macos"))]
const SYSTEM_APP_TERMINAL: &str = "terminal";

/// macOS：默认浏览器 bundle identifier → 稳定标识（与 Windows 的可执行文件名一致，
/// 前端 `BROWSER_BRAND_SLUG` 按它取品牌图标）。表外的用 `.app` 文件名小写。
#[cfg(any(target_os = "macos", test))]
const MAC_BROWSER_BUNDLES: &[(&str, &str)] = &[
    ("com.microsoft.edgemac", "msedge"),
    ("com.google.chrome", "chrome"),
    ("org.mozilla.firefox", "firefox"),
    ("com.brave.browser", "brave"),
    ("com.operasoftware.opera", "opera"),
    ("com.vivaldi.vivaldi", "vivaldi"),
    ("com.apple.safari", "safari"),
    ("company.thebrowser.browser", "arc"),
];

/// macOS 系统应用的 `.app` 位置（按顺序取第一个存在的）。Catalina 起系统应用在
/// `/System/Applications`，更早版本在 `/Applications`。
#[cfg(target_os = "macos")]
const MAC_FINDER_APP: &[&str] = &["/System/Library/CoreServices/Finder.app"];
#[cfg(target_os = "macos")]
const MAC_TERMINAL_APP: &[&str] = &[
    "/System/Applications/Utilities/Terminal.app",
    "/Applications/Utilities/Terminal.app",
];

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

/// macOS：`https` 的处理程序（与 Windows 按 `https` 协议查一致），图标取自 `.app`。
#[cfg(target_os = "macos")]
fn detect_default_browser() -> Option<SystemBrowserInfo> {
    let app = default_browser_app()?;
    let bundle_id = super::system_app_macos::bundle_identifier(&app);
    let (id, name) = mac_browser_identity(bundle_id.as_deref(), &app);
    Some(SystemBrowserInfo {
        id,
        name,
        icon: icon_data_url(&app),
    })
}

/// macOS：默认浏览器的 `.app` 路径；也供「用默认浏览器打开」做 `open -a`。
#[cfg(target_os = "macos")]
pub(super) fn default_browser_app() -> Option<PathBuf> {
    super::system_app_macos::default_browser_app()
}

/// macOS `open` 的参数：有默认浏览器时 `-a <App> <path>`，否则只有 `<path>`（交给文件关联）。
#[cfg(any(target_os = "macos", test))]
pub(super) fn open_in_browser_args(
    browser_app: Option<&Path>,
    path: &Path,
) -> Vec<std::ffi::OsString> {
    let mut args = Vec::with_capacity(3);
    if let Some(app) = browser_app {
        args.push("-a".into());
        args.push(app.as_os_str().to_owned());
    }
    args.push(path.as_os_str().to_owned());
    args
}

#[cfg(not(any(target_os = "windows", target_os = "macos")))]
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

/// macOS：「文件管理器」对应访达，「终端」对应系统终端；图标取自 `.app` 包。
#[cfg(target_os = "macos")]
fn system_app_executable(kind: &str) -> Option<PathBuf> {
    let candidates = match kind {
        SYSTEM_APP_EXPLORER => MAC_FINDER_APP,
        SYSTEM_APP_TERMINAL => MAC_TERMINAL_APP,
        _ => return None,
    };
    candidates
        .iter()
        .map(PathBuf::from)
        .find(|path| path.is_dir())
}

#[cfg(not(any(target_os = "windows", target_os = "macos")))]
fn system_app_executable(_kind: &str) -> Option<PathBuf> {
    None
}

/// macOS 默认浏览器 → (标识, 展示名)。已知 bundle id 映射到与 Windows 相同的标识
/// （`com.google.Chrome` → `chrome`），展示名优先取 [`BROWSER_NAMES`]；表外的用 `.app` 名。
#[cfg(any(target_os = "macos", test))]
fn mac_browser_identity(bundle_id: Option<&str>, app: &Path) -> (String, String) {
    let stem = app
        .file_stem()
        .map(|name| name.to_string_lossy().into_owned())
        .unwrap_or_default();
    let known = bundle_id.map(str::to_ascii_lowercase).and_then(|bundle| {
        MAC_BROWSER_BUNDLES
            .iter()
            .find(|(known, _)| *known == bundle)
            .map(|(_, id)| (*id).to_string())
    });
    let id = known.unwrap_or_else(|| stem.to_ascii_lowercase());
    let name = BROWSER_NAMES
        .iter()
        .find(|(known, _)| *known == id)
        .map(|(_, label)| (*label).to_string())
        .unwrap_or(stem);
    (id, name)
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

#[cfg(not(any(target_os = "windows", target_os = "macos")))]
fn extract_icon_png(_exe: &Path) -> Option<Vec<u8>> {
    None
}

/// macOS：`NSWorkspace iconForFile:`（可执行文件、`.app` 包、普通文件都行）→ PNG。
#[cfg(target_os = "macos")]
fn extract_icon_png(path: &Path) -> Option<Vec<u8>> {
    super::system_app_macos::icon_png(path)
}

/// 提取跑在专用 STA 线程上且不碰具体文件的 shell 扩展，原因见 `shell_icon`。
#[cfg(target_os = "windows")]
fn extract_icon_png(path: &Path) -> Option<Vec<u8>> {
    super::shell_icon::extract_icon_png(path)
}

#[cfg(test)]
mod tests {
    use super::{browser_identity, mac_browser_identity, open_in_browser_args};
    #[cfg(feature = "gui")]
    use super::{fs_path_icon, fs_system_app_icon};
    use std::path::Path;

    #[test]
    fn open_in_browser_args_target_browser_app_when_known() {
        let page = Path::new("/tmp/out dir/index.html");
        let strings = |app: Option<&Path>| -> Vec<String> {
            open_in_browser_args(app, page)
                .iter()
                .map(|arg| arg.to_string_lossy().into_owned())
                .collect()
        };
        assert_eq!(
            strings(Some(Path::new("/Applications/Safari.app"))),
            ["-a", "/Applications/Safari.app", "/tmp/out dir/index.html"]
        );
        assert_eq!(strings(None), ["/tmp/out dir/index.html"]);
    }

    #[test]
    fn mac_browser_identity_maps_bundle_ids_case_insensitively() {
        let app = Path::new("/Applications/Google Chrome.app");
        assert_eq!(
            mac_browser_identity(Some("com.google.Chrome"), app),
            ("chrome".to_string(), "Google Chrome".to_string())
        );
        let edge = Path::new("/Applications/Microsoft Edge.app");
        assert_eq!(
            mac_browser_identity(Some("com.microsoft.edgemac"), edge).0,
            "msedge"
        );
        let safari = Path::new("/Applications/Safari.app");
        assert_eq!(
            mac_browser_identity(Some("com.apple.Safari"), safari),
            ("safari".to_string(), "Safari".to_string())
        );
    }

    #[test]
    fn mac_browser_identity_falls_back_to_app_name() {
        let app = Path::new("/Applications/Orion.app");
        assert_eq!(
            mac_browser_identity(Some("com.kagi.kagimacOS"), app),
            ("orion".to_string(), "Orion".to_string())
        );
        assert_eq!(mac_browser_identity(None, app).0, "orion");
    }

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
