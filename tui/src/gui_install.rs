//! 本机装的 Me 图形版在哪、什么版本（Me 终端版对齐稿 §7.1 第 4、5 条）。
//!
//! 只有 Me 形态、只在 Windows 上查；团队版和别的平台一律当没装。注册表位置是 Me 会话照 Tauri NSIS
//! 模板和本机实装核对过的（12-16）：
//! - 首选 `<根>\Software\<厂商>\<产品名>` 的默认值：安装目录，不带引号；
//! - 兜底 `<根>\Software\Microsoft\Windows\CurrentVersion\Uninstall\<产品名>` 的 `InstallLocation`
//!   （带双引号，读出来去掉）；同一个键里的 `MainBinaryName` 用来核对主程序名，`DisplayVersion` 是版本。
//! - 根先 HKCU（现在按当前用户装），读不到再 HKLM（以后改成全机安装时同样的键）。
//!
//! 厂商取 [`APP_IDENTIFIER`] 的第二段（Tauri 就这么推出来的，Me 是 `stabledge`），产品名是
//! [`DATA_DIR_NAME`]（Me 的数据目录名和 productName 同为 `StablEdge Me`）。键名精确匹配，不按
//! DisplayName 模糊找：本机可能同时装着 StablEdge、StablEdge Internal 这些同前缀的产品。

use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};

use crate::flavor::{APP_IDENTIFIER, DATA_DIR_NAME, GUI_HOST_NAME};

/// 本进程不再拿装好的图形版当宿主（[`skip_installed`]）。
static SKIP_INSTALLED: AtomicBool = AtomicBool::new(false);

/// 本进程以后找宿主时不再用装好的图形版，照同目录找：它连上后证明不够当终端版的宿主
/// （[`crate::handshake::serves_me_terminal`]），或者自检要验的是包里自带的宿主。
pub(crate) fn skip_installed() {
    SKIP_INSTALLED.store(true, Ordering::Relaxed);
}

/// 是不是已经不用装好的图形版了。
pub(crate) fn installed_skipped() -> bool {
    SKIP_INSTALLED.load(Ordering::Relaxed)
}

const UNINSTALL_ROOT: &str = r"Software\Microsoft\Windows\CurrentVersion\Uninstall";

/// 装好的图形版。
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct GuiInstall {
    /// 主程序（`<安装目录>\stabledge-me.exe`）。
    pub exe: PathBuf,
    /// 卸载项里的版本；没写时为 `None`。
    pub version: Option<String>,
}

/// 一个根（HKCU 或 HKLM）下读到的原始值，读不到的是 `None`。
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub(crate) struct Values {
    pub app_dir: Option<String>,
    pub install_location: Option<String>,
    pub main_binary: Option<String>,
    pub version: Option<String>,
}

/// 厂商键名：标识符的第二段（`com.stabledge.me` → `stabledge`）。
pub(crate) fn vendor() -> &'static str {
    APP_IDENTIFIER.split('.').nth(1).unwrap_or(APP_IDENTIFIER)
}

/// `Software\<厂商>\<产品名>`。
#[cfg_attr(not(windows), allow(dead_code))] // 只有 Windows 的 registry 和单测用
pub(crate) fn app_key() -> String {
    format!(r"Software\{}\{DATA_DIR_NAME}", vendor())
}

/// 卸载项的键。
#[cfg_attr(not(windows), allow(dead_code))] // 同上
pub(crate) fn uninstall_key() -> String {
    format!(r"{UNINSTALL_ROOT}\{DATA_DIR_NAME}")
}

/// 去掉首尾空白和一对包住整串的双引号。
pub(crate) fn unquote(value: &str) -> &str {
    let value = value.trim();
    value
        .strip_prefix('"')
        .and_then(|rest| rest.strip_suffix('"'))
        .unwrap_or(value)
        .trim()
}

/// 由读到的值定位主程序（纯函数）：安装目录先取应用键、再取卸载项；`MainBinaryName` 写了却和
/// 本形态的主程序名不同时不认（Windows 不分大小写）；主程序文件要在。
pub(crate) fn pick(values: &Values, exists: impl Fn(&Path) -> bool) -> Option<GuiInstall> {
    if let Some(main) = values.main_binary.as_deref().map(unquote) {
        if !main.is_empty() && !main.eq_ignore_ascii_case(GUI_HOST_NAME) {
            return None;
        }
    }
    let exe = [&values.app_dir, &values.install_location]
        .into_iter()
        .filter_map(|dir| dir.as_deref().map(unquote))
        .filter(|dir| !dir.is_empty())
        .map(|dir| Path::new(dir).join(GUI_HOST_NAME))
        .find(|exe| exists(exe))?;
    let version = values
        .version
        .as_deref()
        .map(unquote)
        .filter(|version| !version.is_empty())
        .map(str::to_owned);
    Some(GuiInstall { exe, version })
}

/// 拉宿主时 `STABLEDGE_TUI_HOST` 的缺省值（对齐稿 §7.1 第 4 条）：没设或设成空时，本机装了 Me 图形版
/// 就用它的主程序，两个 `seme` 拉的是同一个宿主；`bridge::spawn` 按文件名认出是图形版、带 `--headless`。
/// 它不够当终端版的宿主时（连上后按能力判断，见 `bridge::me_host`）本进程不再用它（[`skip_installed`]）。
/// 团队版、Linux（只拉纯终端宿主）上 [`find`] 总是 `None`，照旧在同目录里找。
pub(crate) fn host_env(env: Option<PathBuf>) -> Option<PathBuf> {
    host_env_with(env, || {
        (!installed_skipped())
            .then(find)
            .flatten()
            .map(|install| install.exe)
    })
}

/// [`host_env`] 的本体（纯函数）。
pub(crate) fn host_env_with(
    env: Option<PathBuf>,
    installed: impl FnOnce() -> Option<PathBuf>,
) -> Option<PathBuf> {
    match env {
        Some(path) if !path.as_os_str().is_empty() => Some(path),
        _ => installed(),
    }
}

/// 本机装的 Me 图形版；没装、不是 Me、不是 Windows 时为 `None`。
pub fn find() -> Option<GuiInstall> {
    if !cfg!(feature = "me") {
        return None;
    }
    registry::roots()
        .into_iter()
        .find_map(|root| pick(&registry::values(root), Path::exists))
}

#[cfg(windows)]
mod registry {
    use std::ptr;

    use windows_sys::Win32::System::Registry::{
        RegGetValueW, HKEY, HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE, RRF_RT_REG_SZ,
    };

    use super::{app_key, uninstall_key, Values};

    const INSTALL_LOCATION_VALUE: &str = "InstallLocation";
    const MAIN_BINARY_VALUE: &str = "MainBinaryName";
    const DISPLAY_VERSION_VALUE: &str = "DisplayVersion";
    const SUCCESS: u32 = 0;
    /// 值最长读多少个 UTF-16 单元（路径、版本都远小于它）；超长当读不到。
    const MAX_UNITS: u32 = 32 * 1024;

    pub(super) fn roots() -> [HKEY; 2] {
        [HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE]
    }

    fn wide(text: &str) -> Vec<u16> {
        text.encode_utf16().chain([0]).collect()
    }

    /// 读一个 REG_SZ；`name` 为 `None` 读默认值。键或值不在、类型不对都返回 `None`。
    fn read(root: HKEY, key: &str, name: Option<&str>) -> Option<String> {
        let key = wide(key);
        let name = name.map(wide);
        let name_ptr = name.as_ref().map_or(ptr::null(), |name| name.as_ptr());
        let mut bytes = 0u32;
        // SAFETY: key、name 以 0 结尾（name 为空指针表示默认值）；先只问大小，数据指针为空。
        let status = unsafe {
            RegGetValueW(
                root,
                key.as_ptr(),
                name_ptr,
                RRF_RT_REG_SZ,
                ptr::null_mut(),
                ptr::null_mut(),
                &mut bytes,
            )
        };
        if status != SUCCESS || bytes == 0 || bytes > MAX_UNITS * 2 {
            return None;
        }
        let mut buf = vec![0u16; (bytes as usize).div_ceil(2)];
        // SAFETY: buf 至少 bytes 字节、可写；其余同上。
        let status = unsafe {
            RegGetValueW(
                root,
                key.as_ptr(),
                name_ptr,
                RRF_RT_REG_SZ,
                ptr::null_mut(),
                buf.as_mut_ptr().cast(),
                &mut bytes,
            )
        };
        if status != SUCCESS {
            return None;
        }
        let len = buf.iter().position(|unit| *unit == 0).unwrap_or(buf.len());
        Some(String::from_utf16_lossy(&buf[..len]))
    }

    pub(super) fn values(root: HKEY) -> Values {
        let uninstall = uninstall_key();
        Values {
            app_dir: read(root, &app_key(), None),
            install_location: read(root, &uninstall, Some(INSTALL_LOCATION_VALUE)),
            main_binary: read(root, &uninstall, Some(MAIN_BINARY_VALUE)),
            version: read(root, &uninstall, Some(DISPLAY_VERSION_VALUE)),
        }
    }
}

#[cfg(not(windows))]
mod registry {
    use std::convert::Infallible;

    use super::Values;

    /// 别的平台没有注册表：一个根也没有，[`super::find`] 总是 `None`。
    pub(super) fn roots() -> [Infallible; 0] {
        []
    }

    pub(super) fn values(root: Infallible) -> Values {
        match root {}
    }
}

#[cfg(test)]
#[path = "gui_install_tests.rs"]
mod tests;
