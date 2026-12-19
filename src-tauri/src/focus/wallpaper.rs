//! 专注期间把桌面壁纸临时换成纯色，停了再换回来。
//!
//! 锁定整块显示器时，壁纸是画面的一部分：动态壁纸、幻灯片轮换、桌面图标的选中高亮都会被
//! [`super::change`] 当成变化报出去。会议软件共享桌面时隐藏壁纸也是同一个道理。
//!
//! # 换回来这件事必须可靠
//!
//! - Windows 只改本次登录会话：`SystemParametersInfo` 不带 `SPIF_UPDATEINIFILE`、`SetSysColors` 本身
//!   不落注册表，所以哪怕进程被强杀，注销或重启后壁纸也会回来；macOS 的修改会落盘，全靠下一条；
//! - 换之前把原壁纸路径与背景色写进 [`BACKUP_FILE`]，换回后删掉。启动时发现它还在，说明上次
//!   没来得及换回（崩溃、断电），立即按它恢复；
//! - 多个盯梢共用一份：第一个开的负责换，最后一个停的负责换回。

use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use std::sync::Mutex;

/// 备份文件名，放在宿主配置目录（与崩溃日志同根）。
pub const BACKUP_FILE: &str = "focus-wallpaper.json";

/// 纯色背景（RGB）。深灰而不是纯黑：纯黑下窗口阴影与边框几乎看不见，用户以为窗口丢了。
pub const SOLID_RGB: [u8; 3] = [0x20, 0x20, 0x20];

/// 换之前的桌面。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Backup {
    /// 壁纸文件路径；空串表示原本就是纯色。
    pub wallpaper: String,
    /// 原背景色，`COLORREF`（0x00BBGGRR）。
    pub background: u32,
}

/// 读写桌面的那一层；单测用假实现替掉。
pub trait Desktop {
    fn current(&self) -> Result<Backup, String>;
    fn apply_solid(&self, rgb: [u8; 3]) -> Result<(), String>;
    fn restore(&self, backup: &Backup) -> Result<(), String>;
}

/// 正在要求纯色壁纸的盯梢数。
static HOLDERS: Mutex<usize> = Mutex::new(0);

fn holders() -> std::sync::MutexGuard<'static, usize> {
    HOLDERS
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

fn backup_path() -> PathBuf {
    crate::crash::config_dir().join(BACKUP_FILE)
}

/// 一个盯梢开始要求纯色壁纸。
pub fn acquire() -> Result<(), String> {
    let mut count = holders();
    if *count == 0 {
        solidify(&SystemDesktop, &backup_path())?;
    }
    *count += 1;
    Ok(())
}

/// 一个盯梢不再要求纯色壁纸；最后一个放手时换回。
pub fn release() {
    let mut count = holders();
    if *count == 0 {
        return;
    }
    *count -= 1;
    if *count == 0 {
        restore(&SystemDesktop, &backup_path());
    }
}

/// 不管还有几个盯梢，立刻换回：应用退出时、以及启动时收拾上次没换回的残局。
pub fn restore_now() {
    let mut count = holders();
    *count = 0;
    restore(&SystemDesktop, &backup_path());
}

fn solidify(desktop: &impl Desktop, path: &Path) -> Result<(), String> {
    // 备份已经在说明上次没换回：眼下的桌面就是纯色，拿它覆盖备份就再也回不去了。
    if !path.exists() {
        let backup = desktop.current()?;
        let json = serde_json::to_vec(&backup).map_err(|e| format!("备份壁纸失败：{e}"))?;
        if let Some(parent) = path.parent() {
            std::fs::create_dir_all(parent).map_err(|e| format!("备份壁纸失败：{e}"))?;
        }
        std::fs::write(path, json).map_err(|e| format!("备份壁纸失败：{e}"))?;
    }
    desktop.apply_solid(SOLID_RGB)
}

fn restore(desktop: &impl Desktop, path: &Path) {
    let Ok(bytes) = std::fs::read(path) else {
        return;
    };
    let backup: Backup = match serde_json::from_slice(&bytes) {
        Ok(backup) => backup,
        Err(error) => {
            // 坏掉的备份留着也恢复不了，删掉免得每次启动都报一遍。
            tracing::warn!(%error, "focus wallpaper backup is unreadable, dropping it");
            let _ = std::fs::remove_file(path);
            return;
        }
    };
    match desktop.restore(&backup) {
        Ok(()) => {
            let _ = std::fs::remove_file(path);
            tracing::info!("focus wallpaper restored");
        }
        // 备份留着，下次启动再试；注销后系统也会自己恢复。
        Err(error) => tracing::warn!(%error, "focus wallpaper restore failed"),
    }
}

/// 真实桌面。
struct SystemDesktop;

#[cfg(target_os = "windows")]
impl Desktop for SystemDesktop {
    fn current(&self) -> Result<Backup, String> {
        use windows::Win32::Graphics::Gdi::{GetSysColor, COLOR_BACKGROUND};
        use windows::Win32::UI::WindowsAndMessaging::{
            SystemParametersInfoW, SPI_GETDESKWALLPAPER, SYSTEM_PARAMETERS_INFO_UPDATE_FLAGS,
        };
        let mut buf = [0u16; 1024];
        // SAFETY: 缓冲区有效，长度按元素数传入。
        unsafe {
            SystemParametersInfoW(
                SPI_GETDESKWALLPAPER,
                buf.len() as u32,
                Some(buf.as_mut_ptr().cast()),
                SYSTEM_PARAMETERS_INFO_UPDATE_FLAGS(0),
            )
        }
        .map_err(|e| format!("读取当前壁纸失败：{e}"))?;
        let end = buf.iter().position(|&c| c == 0).unwrap_or(buf.len());
        Ok(Backup {
            wallpaper: String::from_utf16_lossy(&buf[..end]),
            // SAFETY: 只读查询。
            background: unsafe { GetSysColor(COLOR_BACKGROUND) },
        })
    }

    fn apply_solid(&self, rgb: [u8; 3]) -> Result<(), String> {
        let [r, g, b] = rgb;
        set_background(u32::from(r) | (u32::from(g) << 8) | (u32::from(b) << 16))?;
        set_wallpaper("")
    }

    fn restore(&self, backup: &Backup) -> Result<(), String> {
        set_background(backup.background)?;
        set_wallpaper(&backup.wallpaper)
    }
}

#[cfg(target_os = "windows")]
fn set_background(colorref: u32) -> Result<(), String> {
    use windows::Win32::Foundation::COLORREF;
    use windows::Win32::Graphics::Gdi::{SetSysColors, COLOR_BACKGROUND};
    let elements = [COLOR_BACKGROUND.0];
    let colors = [COLORREF(colorref)];
    // SAFETY: 两个数组等长、在调用期间有效。
    unsafe { SetSysColors(1, elements.as_ptr(), colors.as_ptr()) }
        .map_err(|e| format!("设置桌面背景色失败：{e}"))
}

/// 空串 = 不要壁纸（露出背景色）。
#[cfg(target_os = "windows")]
fn set_wallpaper(path: &str) -> Result<(), String> {
    use windows::Win32::UI::WindowsAndMessaging::{
        SystemParametersInfoW, SPIF_SENDCHANGE, SPI_SETDESKWALLPAPER,
    };
    let mut wide: Vec<u16> = path.encode_utf16().chain(std::iter::once(0)).collect();
    // SAFETY: 以 0 结尾的 UTF-16 缓冲在调用期间有效。
    unsafe {
        SystemParametersInfoW(
            SPI_SETDESKWALLPAPER,
            0,
            Some(wide.as_mut_ptr().cast()),
            SPIF_SENDCHANGE,
        )
    }
    .map_err(|e| format!("设置壁纸失败：{e}"))
}

#[cfg(target_os = "macos")]
mod macos;

#[cfg(target_os = "macos")]
impl Desktop for SystemDesktop {
    fn current(&self) -> Result<Backup, String> {
        macos::current()
    }

    fn apply_solid(&self, rgb: [u8; 3]) -> Result<(), String> {
        macos::apply_solid(rgb)
    }

    fn restore(&self, backup: &Backup) -> Result<(), String> {
        macos::restore(backup)
    }
}

#[cfg(not(any(target_os = "windows", target_os = "macos")))]
impl Desktop for SystemDesktop {
    fn current(&self) -> Result<Backup, String> {
        Err("纯色壁纸目前只支持 Windows 和 macOS".to_owned())
    }

    fn apply_solid(&self, _rgb: [u8; 3]) -> Result<(), String> {
        Err("纯色壁纸目前只支持 Windows 和 macOS".to_owned())
    }

    fn restore(&self, _backup: &Backup) -> Result<(), String> {
        Ok(())
    }
}

#[cfg(test)]
#[path = "wallpaper/tests.rs"]
mod tests;
