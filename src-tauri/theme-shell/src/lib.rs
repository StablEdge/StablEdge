//! `stabledge_theme_shell.dll`：资源管理器里 `.sdt` 主题包的缩略图和悬停提示。
//!
//! 注册不在这里做（没有 DllRegisterServer）：安装包 `hooks.nsi` 按用户写 HKCU，卸载时删除；
//! 内部版不注册。崩溃隔离规则见 `.scratch-review/theme-custom/第三批-崩溃隔离设计.md`：
//! 所有入口套 `guard`、读取限量、悬停限时、注册表开关止血，不写盘、不联网、不起子进程。

#![cfg(windows)]
#![deny(
    clippy::unwrap_used,
    clippy::expect_used,
    clippy::indexing_slicing,
    clippy::panic,
    clippy::todo,
    clippy::unimplemented
)]
#![deny(unsafe_op_in_unsafe_fn)]

mod bitmap;
mod budget;
mod constants;
mod factory;
mod guard;
mod image;
mod infotip;
mod locale;
mod module;
mod path_filter;
mod settings;
mod stream;
mod thumbnail;
mod tip_text;
mod wide;
mod worker;

#[cfg(test)]
#[allow(
    clippy::unwrap_used,
    clippy::expect_used,
    clippy::indexing_slicing,
    clippy::panic
)]
mod tests;

use factory::{ClassFactory, ClassKind};
use guard::guard_hresult;
use std::ffi::c_void;
use windows::Win32::Foundation::{CLASS_E_CLASSNOTAVAILABLE, E_POINTER, S_FALSE, S_OK};
use windows::Win32::System::Com::IClassFactory;
use windows_core::{Interface, GUID, HRESULT};

/// COM 取类厂。
///
/// # Safety
///
/// 由 COM 运行时调用：`rclsid` / `riid` 指向有效 GUID，`ppv` 指向可写的输出位置（任一为空返回 `E_POINTER`）。
#[no_mangle]
pub unsafe extern "system" fn DllGetClassObject(
    rclsid: *const GUID,
    riid: *const GUID,
    ppv: *mut *mut c_void,
) -> HRESULT {
    guard_hresult(|| {
        if rclsid.is_null() || riid.is_null() || ppv.is_null() {
            return E_POINTER;
        }
        // SAFETY: `ppv` 已判非空；COM 约定失败时输出为空，所以先清零。
        unsafe { ppv.write(std::ptr::null_mut()) };
        // SAFETY: `rclsid` 已判非空，调用方保证指向有效 GUID；GUID 是 Copy 的普通数据。
        let clsid = unsafe { rclsid.read() };
        let Some(kind) = ClassKind::from_clsid(&clsid) else {
            return CLASS_E_CLASSNOTAVAILABLE;
        };
        let factory: IClassFactory = ClassFactory::new(kind).into();
        // SAFETY: `riid` / `ppv` 已判非空；query 只在成功时写入并 AddRef。
        unsafe { factory.query(riid, ppv) }
    })
}

/// 还有对象、类厂、LockServer 锁或悬停工作线程活着时不许卸载。
#[no_mangle]
pub extern "system" fn DllCanUnloadNow() -> HRESULT {
    guard_hresult(|| if module::can_unload() { S_OK } else { S_FALSE })
}
