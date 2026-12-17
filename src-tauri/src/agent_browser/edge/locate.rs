//! 定位系统自带的 Microsoft Edge 可执行文件并校验版本。
//!
//! 顺序：`HKLM/HKCU ...\App Paths\msedge.exe` 注册表 → 常见安装目录兜底。
//! 版本从 `Application/<major>.<minor>.<build>.<patch>/` 目录名解析（Edge 每个
//! 版本一个同名目录），低于 [`MIN_MAJOR_VERSION`] 视为不可用（`--headless=new`
//! 与 CDP `Target.attachToTarget(flatten)` 语义在旧版本上不稳定）。

use std::path::{Path, PathBuf};

/// 支持的最低 Edge 主版本。
pub const MIN_MAJOR_VERSION: u32 = 120;

/// 强制指定后端的环境变量（调试用）：`webview2` 回落内嵌后端，`edge` 强制 Edge。
pub const BACKEND_ENV: &str = "STABLEDGE_AGENT_BROWSER_BACKEND";

/// 定位结果。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct EdgeInstall {
    pub exe: PathBuf,
    /// 从安装目录解析出的主版本；解析失败为 `None`（放行但记 warn）。
    pub major_version: Option<u32>,
}

/// 在系统里寻找可用的 Edge；找不到或版本过低返回 `None`。
pub fn locate_edge() -> Option<EdgeInstall> {
    let candidates = registry_candidates()
        .into_iter()
        .chain(fixed_candidates())
        .filter(|p| p.is_file());
    for exe in candidates {
        let major = exe
            .parent()
            .and_then(|dir| std::fs::read_dir(dir).ok())
            .map(|entries| {
                parse_major_from_dir_names(
                    entries
                        .flatten()
                        .filter(|e| e.path().is_dir())
                        .map(|e| e.file_name().to_string_lossy().to_string()),
                )
            })
            .unwrap_or(None);
        if let Some(v) = major {
            if v < MIN_MAJOR_VERSION {
                tracing::warn!(
                    target: "stabledge::agent_browser",
                    exe = %exe.display(),
                    major = v,
                    "Edge too old for agent browser backend"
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

/// 常见固定安装位置（按优先级）。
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

    #[test]
    fn ignores_non_version_dirs() {
        let names = ["1.2", "abc", "12.x.1.1"].iter().map(|s| s.to_string());
        assert_eq!(parse_major_from_dir_names(names), None);
    }

    #[test]
    fn fixed_candidates_end_with_msedge() {
        // 候选是 Windows 写法的路径，按字符串取最后一段：在不把反斜杠当分隔符的系统上，
        // `file_name()` 会把整条路径当成一段。
        for p in fixed_candidates() {
            let text = p.to_string_lossy();
            assert_eq!(text.rsplit(['/', '\\']).next(), Some("msedge.exe"));
        }
    }
}
