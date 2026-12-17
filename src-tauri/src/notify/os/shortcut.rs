//! AUMID 注册表写不进去时的退路：当前用户开始菜单里建 `<产品名> Terminal.lnk`，指向本程序，
//! 带 `System.AppUserModel.ID = <终端版 AUMID>`（系统按快捷方式认出 AUMID 的名字和图标）。
//!
//! 只在注册表失败时建；卸载与 `stabledge-host --unregister` 删掉它（不存在算成功）。

use std::mem::ManuallyDrop;
use std::path::{Path, PathBuf};

use windows::core::{Interface, GUID, PCWSTR, PWSTR};
use windows::Win32::Foundation::PROPERTYKEY;
use windows::Win32::System::Com::StructuredStorage::{
    PROPVARIANT, PROPVARIANT_0, PROPVARIANT_0_0, PROPVARIANT_0_0_0,
};
use windows::Win32::System::Com::{
    CoCreateInstance, CoInitializeEx, CoUninitialize, IPersistFile, CLSCTX_INPROC_SERVER,
    COINIT_MULTITHREADED,
};
use windows::Win32::System::Variant::VT_LPWSTR;
use windows::Win32::UI::Shell::PropertiesSystem::IPropertyStore;
use windows::Win32::UI::Shell::{IShellLinkW, ShellLink};

/// 当前用户「开始」菜单程序目录（相对 `%APPDATA%`）。
const APPDATA_ENV: &str = "APPDATA";
const START_MENU_PROGRAMS: &str = r"Microsoft\Windows\Start Menu\Programs";
/// 文件名 = 数据目录名（产品名）+ 这个后缀；NSIS 卸载按 `${PRODUCTNAME} Terminal.lnk` 删同一个文件。
const SHORTCUT_SUFFIX: &str = " Terminal.lnk";
/// 快捷方式图标取本程序的第一个图标。
const ICON_INDEX: i32 = 0;
/// `PKEY_AppUserModel_ID`（propkey.h）。
const PKEY_APP_USER_MODEL_ID: PROPERTYKEY = PROPERTYKEY {
    fmtid: GUID::from_u128(0x9f4c2855_9f79_4b39_a8d0_e1d42de1d5f3),
    pid: 5,
};

fn shortcut_path() -> Option<PathBuf> {
    let appdata = std::env::var_os(APPDATA_ENV).filter(|value| !value.is_empty())?;
    let name = format!(
        "{}{SHORTCUT_SUFFIX}",
        stabledge_storage_locator::DATA_DIR_NAME
    );
    Some(PathBuf::from(appdata).join(START_MENU_PROGRAMS).join(name))
}

fn wide(value: &str) -> Vec<u16> {
    value.encode_utf16().chain(std::iter::once(0)).collect()
}

fn wide_path(path: &Path) -> Vec<u16> {
    wide(&path.to_string_lossy())
}

/// COM 套间守卫：成功初始化才配对 `CoUninitialize`（同 `agent_browser::system_browser`）。
struct ComGuard(bool);

impl ComGuard {
    fn init() -> Self {
        // SAFETY: 标准 COM 初始化；返回 S_FALSE / RPC_E_CHANGED_MODE 都表示线程已可用。
        let hr = unsafe { CoInitializeEx(None, COINIT_MULTITHREADED) };
        ComGuard(hr.is_ok())
    }
}

impl Drop for ComGuard {
    fn drop(&mut self) {
        if self.0 {
            // SAFETY: 与成功的 CoInitializeEx 配对。
            unsafe { CoUninitialize() };
        }
    }
}

/// 建（或覆盖）快捷方式。
pub(super) fn ensure(app_id: &str, display_name: &str) -> Result<(), String> {
    let path = shortcut_path().ok_or_else(|| format!("{APPDATA_ENV} is not set"))?;
    let exe = std::env::current_exe().map_err(|error| format!("current exe: {error}"))?;
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).map_err(|error| format!("start menu dir: {error}"))?;
    }
    let _com = ComGuard::init();
    write_link(&path, &exe, app_id, display_name).map_err(|error| error.to_string())
}

fn write_link(
    path: &Path,
    exe: &Path,
    app_id: &str,
    display_name: &str,
) -> windows::core::Result<()> {
    let exe_w = wide_path(exe);
    let description_w = wide(display_name);
    let path_w = wide_path(path);
    let mut app_id_w = wide(app_id);
    // VT_LPWSTR 指向本函数持有的缓冲区：不交给 PropVariantClear，缓冲区活到 SetValue 返回之后。
    let value = PROPVARIANT {
        Anonymous: PROPVARIANT_0 {
            Anonymous: ManuallyDrop::new(PROPVARIANT_0_0 {
                vt: VT_LPWSTR,
                wReserved1: 0,
                wReserved2: 0,
                wReserved3: 0,
                Anonymous: PROPVARIANT_0_0_0 {
                    pwszVal: PWSTR(app_id_w.as_mut_ptr()),
                },
            }),
        },
    };
    // SAFETY: 在已初始化 COM 的线程上调用；所有宽字符串以 NUL 结尾且活到调用返回。
    unsafe {
        let link: IShellLinkW = CoCreateInstance(&ShellLink, None, CLSCTX_INPROC_SERVER)?;
        link.SetPath(PCWSTR(exe_w.as_ptr()))?;
        link.SetDescription(PCWSTR(description_w.as_ptr()))?;
        link.SetIconLocation(PCWSTR(exe_w.as_ptr()), ICON_INDEX)?;
        let store: IPropertyStore = link.cast()?;
        store.SetValue(&PKEY_APP_USER_MODEL_ID, &value)?;
        store.Commit()?;
        let file: IPersistFile = link.cast()?;
        file.Save(PCWSTR(path_w.as_ptr()), true)
    }
}

/// 删快捷方式；不存在算成功。
pub(super) fn remove() -> std::io::Result<()> {
    let Some(path) = shortcut_path() else {
        return Ok(());
    };
    match std::fs::remove_file(path) {
        Err(error) if error.kind() != std::io::ErrorKind::NotFound => Err(error),
        _ => Ok(()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn shortcut_lives_in_the_user_start_menu() {
        let Some(path) = shortcut_path() else {
            return;
        };
        let text = path.to_string_lossy();
        #[cfg(not(feature = "me"))]
        assert!(text.ends_with(r"Start Menu\Programs\StablEdge Terminal.lnk"));
        #[cfg(feature = "me")]
        assert!(text.ends_with(r"Start Menu\Programs\StablEdge Me Terminal.lnk"));
    }
}
