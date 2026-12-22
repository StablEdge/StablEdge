//! 定位可用于 CDP 的 Chromium 系浏览器并校验版本。
//!
//! Windows：`HKLM/HKCU ...\App Paths\msedge.exe` 注册表 → 常见安装目录兜底；版本从
//! `Application/<major>.<minor>.<build>.<patch>/` 目录名解析（Edge 每个版本一个同名目录）。
//!
//! macOS：系统不自带任何支持 CDP 的浏览器（Safari 只有 WebKit Inspector），所以这里找的
//! 是**用户自己装的** Edge / Chrome / Brave 等；找不到属于常态，由
//! [`super::fallback_backend`] 用隐藏 WKWebView 承载。版本从
//! `Contents/Frameworks/<X> Framework.framework/Versions/<ver>/` 解析——app bundle 里
//! 没有 Windows 那种版本化的可执行目录，但 framework 的 Versions 用的是同一套四段版本号。
//!
//! 两个平台都以低于 [`MIN_MAJOR_VERSION`] 为不可用（`--headless=new` 与 CDP
//! `Target.attachToTarget(flatten)` 语义在旧版本上不稳定）。

use std::path::{Path, PathBuf};

/// 支持的最低 Edge 主版本。
pub const MIN_MAJOR_VERSION: u32 = 120;

/// 强制指定后端的环境变量（调试用）：`webview2` 回落内嵌后端，`edge` 强制 Edge。
pub const BACKEND_ENV: &str = "STABLEDGE_AGENT_BROWSER_BACKEND";

/// macOS 专用：[`BACKEND_ENV`] 取该值时跳过 Chromium 探测，直接用隐藏 WKWebView。
#[cfg(target_os = "macos")]
pub const FORCE_WEBKIT: &str = "webkit";

/// 定位结果。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct EdgeInstall {
    pub exe: PathBuf,
    /// 从安装目录解析出的主版本；解析失败为 `None`（放行但记 warn）。
    pub major_version: Option<u32>,
}

/// 在系统里寻找可用的 Chromium 系浏览器；找不到或版本过低返回 `None`。
pub fn locate_edge() -> Option<EdgeInstall> {
    let candidates = registry_candidates()
        .into_iter()
        .chain(fixed_candidates())
        .filter(|p| p.is_file());
    for exe in candidates {
        let major = detect_major_version(&exe);
        if let Some(v) = major {
            if v < MIN_MAJOR_VERSION {
                tracing::warn!(
                    target: "stabledge::agent_browser",
                    exe = %exe.display(),
                    major = v,
                    "Chromium browser too old for agent browser backend"
                );
                continue;
            }
        }
        return Some(EdgeInstall {
            exe,
            major_version: major,
        });
    }
    None
}

/// 从版本目录名里挑最大的主版本；`dir` 不存在或没有版本目录返回 `None`。
fn max_major_in_dir(dir: &Path) -> Option<u32> {
    let entries = std::fs::read_dir(dir).ok()?;
    parse_major_from_dir_names(
        entries
            .flatten()
            .filter(|e| e.path().is_dir())
            .map(|e| e.file_name().to_string_lossy().to_string()),
    )
}

/// 探测浏览器主版本。解析失败返回 `None`（调用方放行并记 warn）。
#[cfg(not(target_os = "macos"))]
fn detect_major_version(exe: &Path) -> Option<u32> {
    // Windows：`...\Application\msedge.exe` 旁边就是各版本目录。
    max_major_in_dir(exe.parent()?)
}

/// 探测浏览器主版本。
///
/// macOS 的 app bundle 里可执行文件不带版本，改看
/// `Contents/Frameworks/<X> Framework.framework/Versions/`——Chromium 系一律把版本化的
/// 内部实现放在这里（Chrome 是 `Google Chrome Framework`，Edge 是
/// `Microsoft Edge Framework`），目录名同样是四段版本号，因此能复用
/// [`parse_major_from_dir_names`]。framework 名随产品变，所以扫一遍 `Frameworks/` 而不是
/// 硬编码名字。
#[cfg(target_os = "macos")]
fn detect_major_version(exe: &Path) -> Option<u32> {
    // .../Contents/MacOS/<bin> → .../Contents/Frameworks
    let frameworks = exe.parent()?.parent()?.join("Frameworks");
    std::fs::read_dir(&frameworks)
        .ok()?
        .flatten()
        .filter(|entry| {
            entry
                .path()
                .extension()
                .is_some_and(|ext| ext == "framework")
        })
        .filter_map(|entry| max_major_in_dir(&entry.path().join("Versions")))
        .max()
}

/// 可执行文件路径 → 产品名，供设置页显示「实际是哪款浏览器」。
///
/// macOS 上候选可能是 Edge / Chrome / Brave / Vivaldi / Chromium 中任意一款，后端类型
/// 却统一记作 `EdgeCdp`，设置页若照写「系统 Edge」就会误导（M3）。Windows 只找
/// `msedge.exe`，结果恒为 Microsoft Edge。认不出时回落通用名 `Chromium`。
pub fn product_name_for_exe(exe: &Path) -> &'static str {
    const PRODUCTS: &[(&str, &str)] = &[
        ("Microsoft Edge", "Microsoft Edge"),
        ("msedge", "Microsoft Edge"),
        ("Google Chrome", "Google Chrome"),
        ("Brave Browser", "Brave"),
        ("Vivaldi", "Vivaldi"),
    ];
    let path = exe.to_string_lossy();
    PRODUCTS
        .iter()
        .find(|(marker, _)| path.contains(marker))
        .map(|(_, name)| *name)
        .unwrap_or("Chromium")
}

/// Edge 版本号的段数：`major.minor.build.patch`。
const VERSION_PARTS: usize = 4;

/// 是否形如 `152.0.3485.54`：恰好四段且全是数字（`157.0.4341.60.deleting` 之类不算）。
pub fn is_version_dir_name(name: &str) -> bool {
    let parts: Vec<&str> = name.split('.').collect();
    parts.len() == VERSION_PARTS && parts.iter().all(|p| p.parse::<u32>().is_ok())
}

/// 从版本目录名（如 `152.0.3485.54`）里取最大的主版本。
pub fn parse_major_from_dir_names<I: IntoIterator<Item = String>>(names: I) -> Option<u32> {
    names
        .into_iter()
        .filter(|name| is_version_dir_name(name))
        .filter_map(|name| name.split('.').next()?.parse::<u32>().ok())
        .max()
}

/// macOS 上已知的 Chromium 系 app bundle：(bundle 名, `Contents/MacOS` 里的可执行名)。
///
/// 顺序即优先级：先 Edge（与 Windows 保持同一款浏览器，行为差异最小），再 Chrome，
/// 之后是其它 Chromium 分支。Safari 与 Firefox 不在此列——都不支持 CDP。
#[cfg(target_os = "macos")]
pub const MACOS_CHROMIUM_APPS: &[(&str, &str)] = &[
    ("Microsoft Edge.app", "Microsoft Edge"),
    ("Google Chrome.app", "Google Chrome"),
    ("Brave Browser.app", "Brave Browser"),
    ("Vivaldi.app", "Vivaldi"),
    ("Chromium.app", "Chromium"),
];

/// macOS 上的候选可执行文件。
///
/// 每款浏览器查两处：系统级 `/Applications` 与用户级 `~/Applications`（不需要管理员
/// 权限的安装会落在后者）。同款浏览器系统级优先。
#[cfg(target_os = "macos")]
fn fixed_candidates() -> Vec<PathBuf> {
    let home = std::env::var("HOME").ok().map(PathBuf::from);
    let mut out = Vec::new();
    for (app, bin) in MACOS_CHROMIUM_APPS {
        let mut roots = vec![PathBuf::from("/Applications")];
        if let Some(home) = &home {
            roots.push(home.join("Applications"));
        }
        for root in roots {
            out.push(root.join(app).join("Contents").join("MacOS").join(bin));
        }
    }
    out
}

/// 常见固定安装位置（按优先级）。
#[cfg(not(target_os = "macos"))]
fn fixed_candidates() -> Vec<PathBuf> {
    let mut out = Vec::new();
    for var in ["ProgramFiles(x86)", "ProgramFiles", "LOCALAPPDATA"] {
        if let Ok(base) = std::env::var(var) {
            out.push(
                Path::new(&base)
                    .join("Microsoft")
                    .join("Edge")
                    .join("Application")
                    .join("msedge.exe"),
            );
        }
    }
    out.push(PathBuf::from(
        r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe",
    ));
    out.push(PathBuf::from(
        r"C:\Program Files\Microsoft\Edge\Application\msedge.exe",
    ));
    out
}

#[cfg(windows)]
fn registry_candidates() -> Vec<PathBuf> {
    use windows_sys::Win32::System::Registry::{
        RegGetValueW, HKEY, HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE, RRF_RT_REG_SZ,
    };

    fn read(root: HKEY, subkey: &str) -> Option<PathBuf> {
        let subkey_w: Vec<u16> = subkey.encode_utf16().chain(std::iter::once(0)).collect();
        let mut buf = vec![0u16; 1024];
        let mut size = (buf.len() * 2) as u32;
        let status = unsafe {
            RegGetValueW(
                root,
                subkey_w.as_ptr(),
                std::ptr::null(),
                RRF_RT_REG_SZ,
                std::ptr::null_mut(),
                buf.as_mut_ptr() as *mut _,
                &mut size,
            )
        };
        if status != 0 {
            return None;
        }
        let len = (size as usize / 2).saturating_sub(1);
        let value = String::from_utf16_lossy(&buf[..len.min(buf.len())]);
        let trimmed = value.trim().trim_matches('"');
        if trimmed.is_empty() {
            None
        } else {
            Some(PathBuf::from(trimmed))
        }
    }

    const SUBKEY: &str = r"SOFTWARE\Microsoft\Windows\CurrentVersion\App Paths\msedge.exe";
    [HKEY_LOCAL_MACHINE, HKEY_CURRENT_USER]
        .into_iter()
        .filter_map(|root| read(root, SUBKEY))
        .collect()
}

#[cfg(not(windows))]
fn registry_candidates() -> Vec<PathBuf> {
    Vec::new()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_max_major_from_version_dirs() {
        let names = ["Locales", "152.0.3485.54", "151.0.3400.12", "SetupMetrics"]
            .iter()
            .map(|s| s.to_string());
        assert_eq!(parse_major_from_dir_names(names), Some(152));
    }

    /// 设置页靠它显示真实浏览器名：本机没装 Edge 时选中的是 Chrome，不能写成「系统 Edge」。
    #[test]
    fn product_name_follows_the_located_bundle() {
        let cases = [
            (
                "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
                "Google Chrome",
            ),
            (
                "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
                "Microsoft Edge",
            ),
            (
                "/Users/u/Applications/Brave Browser.app/Contents/MacOS/Brave Browser",
                "Brave",
            ),
            (
                "/Applications/Vivaldi.app/Contents/MacOS/Vivaldi",
                "Vivaldi",
            ),
            (
                "/Applications/Chromium.app/Contents/MacOS/Chromium",
                "Chromium",
            ),
            (
                r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe",
                "Microsoft Edge",
            ),
        ];
        for (exe, expected) in cases {
            assert_eq!(product_name_for_exe(Path::new(exe)), expected, "{exe}");
        }
    }

    #[test]
    fn ignores_non_version_dirs() {
        let names = ["1.2", "abc", "12.x.1.1"].iter().map(|s| s.to_string());
        assert_eq!(parse_major_from_dir_names(names), None);
    }

    // `fixed_candidates` 返回硬编码的 Windows 安装路径（Edge 后端只在 Windows
    // 启用）。非 Windows 的 `Path` 不把 `\` 当分隔符，`file_name()` 会把整条
    // 路径当文件名，断言在语义上不成立——按平台门收敛，而非放宽断言。
    #[cfg(windows)]
    #[test]
    fn fixed_candidates_end_with_msedge() {
        // 候选是 Windows 写法的路径，按字符串取最后一段：在不把反斜杠当分隔符的系统上，
        // `file_name()` 会把整条路径当成一段。
        for p in fixed_candidates() {
            let text = p.to_string_lossy();
            assert_eq!(text.rsplit(['/', '\\']).next(), Some("msedge.exe"));
        }
    }

    /// macOS 的候选必须指到 bundle 内的可执行文件，指到 `.app` 目录本身是起不来的。
    #[cfg(target_os = "macos")]
    #[test]
    fn macos_candidates_point_inside_app_bundles() {
        let candidates = fixed_candidates();
        assert!(!candidates.is_empty());
        for p in &candidates {
            let s = p.to_string_lossy();
            assert!(s.contains(".app/Contents/MacOS/"), "unexpected path: {s}");
            assert!(p.extension().is_none(), "可执行文件不该有扩展名: {s}");
        }
        // Edge 优先于 Chrome：与 Windows 用同一款浏览器，行为差异最小。
        let edge = candidates
            .iter()
            .position(|p| p.to_string_lossy().contains("Microsoft Edge.app"));
        let chrome = candidates
            .iter()
            .position(|p| p.to_string_lossy().contains("Google Chrome.app"));
        assert!(edge < chrome);
    }

    /// 同款浏览器系统级 `/Applications` 优先于用户级 `~/Applications`。
    #[cfg(target_os = "macos")]
    #[test]
    fn macos_prefers_system_applications_dir() {
        let candidates = fixed_candidates();
        let system = candidates
            .iter()
            .position(|p| p.starts_with("/Applications/Microsoft Edge.app"));
        let user = candidates.iter().position(|p| {
            let s = p.to_string_lossy();
            !s.starts_with("/Applications/") && s.contains("Microsoft Edge.app")
        });
        assert!(system.is_some());
        assert!(user.is_none() || system < user);
    }

    /// macOS 的版本号藏在 framework 的 `Versions/` 下，走的是与 Windows 不同的一条路径。
    #[cfg(target_os = "macos")]
    #[test]
    fn macos_reads_major_version_from_framework() {
        let tmp = tempfile::tempdir().unwrap();
        let contents = tmp.path().join("Google Chrome.app/Contents");
        let exe = contents.join("MacOS/Google Chrome");
        std::fs::create_dir_all(exe.parent().unwrap()).unwrap();
        std::fs::write(&exe, b"").unwrap();
        let versions = contents.join("Frameworks/Google Chrome Framework.framework/Versions");
        std::fs::create_dir_all(versions.join("152.0.3485.54")).unwrap();
        std::fs::create_dir_all(versions.join("151.0.3400.12")).unwrap();
        std::fs::create_dir_all(versions.join("Current")).unwrap();

        assert_eq!(detect_major_version(&exe), Some(152));

        // 没有 Frameworks 目录时返回 None（调用方会放行并记 warn，而不是误判过旧）。
        let bare = tmp.path().join("Bare.app/Contents/MacOS/Bare");
        std::fs::create_dir_all(bare.parent().unwrap()).unwrap();
        std::fs::write(&bare, b"").unwrap();
        assert_eq!(detect_major_version(&bare), None);
    }
}
