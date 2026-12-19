//! SMAppService（ServiceManagement.framework，macOS 13+）：登记 / 注销后台助手、查状态、打开登录项。
//! 仓库没有 objc2-service-management，直接按选择子发消息（类在运行期按名字取）。

use objc2::msg_send;
use objc2::rc::Retained;
use objc2::runtime::{AnyClass, AnyObject};
use objc2_foundation::{NSError, NSString};
use std::os::unix::fs::MetadataExt;
use std::sync::OnceLock;

use crate::lid_awake::LidHelperStatus;

#[link(name = "ServiceManagement", kind = "framework")]
extern "C" {}

fn class() -> Option<&'static AnyClass> {
    AnyClass::get(c"SMAppService")
}

/// 本进程启动时主程序文件的 (dev, ino)。第一次用到 SMAppService 时记下（启动后后台线程第一轮就会查状态）。
static LAUNCHED_EXE: OnceLock<Option<(u64, u64)>> = OnceLock::new();

fn exe_identity() -> Option<(u64, u64)> {
    let meta = std::fs::metadata(std::env::current_exe().ok()?).ok()?;
    Some((meta.dev(), meta.ino()))
}

/// 正在运行的 .app 是否还是启动时那一份、且助手 plist 还在。
///
/// 装包覆盖升级时旧进程还没退：安装器替换 bundle 的间隙里助手状态变成未登记，后台线程接着
/// `registerAndReturnError:`，ServiceManagement 的 `_load_plist_from_bundle` 读到空路径 `strlen(NULL)`，整个 App
/// SIGSEGV（11-17 23:32、11-18 08:23 两次，均在装包完成后约 2 秒）。bundle 换过就不再碰 SMAppService，等新进程接手。
fn bundle_intact(plist_name: &str) -> bool {
    let launched = *LAUNCHED_EXE.get_or_init(exe_identity);
    let Ok(exe) = std::env::current_exe() else {
        return false;
    };
    let plist = exe
        .parent()
        .and_then(|macos_dir| macos_dir.parent())
        .map(|contents| contents.join("Library/LaunchDaemons").join(plist_name));
    launched.is_some() && launched == exe_identity() && plist.is_some_and(|path| path.is_file())
}

fn daemon(plist_name: &str) -> Option<Retained<AnyObject>> {
    // 首次调用（启动时）记下主程序身份，供之后的 `bundle_intact` 比对。
    LAUNCHED_EXE.get_or_init(exe_identity);
    let class = class()?;
    let name = NSString::from_str(plist_name);
    // SAFETY: `+[SMAppService daemonServiceWithPlistName:]` 收一个 NSString、返回自动释放的实例。
    unsafe { msg_send![class, daemonServiceWithPlistName: &*name] }
}

fn describe(error: &NSError) -> String {
    format!("{} (code {})", error.localizedDescription(), error.code())
}

pub fn status(plist_name: &str) -> LidHelperStatus {
    let Some(service) = daemon(plist_name) else {
        return LidHelperStatus::Unavailable;
    };
    // SAFETY: `status` 返回 NSInteger 枚举 SMAppServiceStatus。
    let raw: isize = unsafe { msg_send![&*service, status] };
    match raw {
        0 => LidHelperStatus::NotRegistered,
        1 => LidHelperStatus::Enabled,
        2 => LidHelperStatus::RequiresApproval,
        _ => LidHelperStatus::NotFound,
    }
}

/// 登记。还没被允许时系统会返回「Operation not permitted」并把状态置为 requiresApproval，
/// 这不算失败：以登记后的状态为准。
pub fn register(plist_name: &str) -> Result<LidHelperStatus, String> {
    let service = daemon(plist_name).ok_or("SMAppService unavailable")?;
    if !bundle_intact(plist_name) {
        return Err("app bundle replaced since launch (upgrade in progress), skip register".into());
    }
    // SAFETY: `-registerAndReturnError:` 返回 BOOL 并通过 out 参数给出 NSError。
    let result: Result<(), Retained<NSError>> =
        unsafe { msg_send![&*service, registerAndReturnError: _] };
    let after = status(plist_name);
    match result {
        Ok(()) => Ok(after),
        Err(_)
            if after == LidHelperStatus::RequiresApproval || after == LidHelperStatus::Enabled =>
        {
            Ok(after)
        }
        Err(error) => Err(describe(&error)),
    }
}

pub fn unregister(plist_name: &str) -> Result<(), String> {
    let service = daemon(plist_name).ok_or("SMAppService unavailable")?;
    if !bundle_intact(plist_name) {
        return Err(
            "app bundle replaced since launch (upgrade in progress), skip unregister".into(),
        );
    }
    // SAFETY: `-unregisterAndReturnError:` 返回 BOOL 并通过 out 参数给出 NSError。
    let result: Result<(), Retained<NSError>> =
        unsafe { msg_send![&*service, unregisterAndReturnError: _] };
    match result {
        Ok(()) => Ok(()),
        Err(_) if status(plist_name) == LidHelperStatus::NotRegistered => Ok(()),
        Err(error) => Err(describe(&error)),
    }
}

pub fn open_login_items() -> Result<(), String> {
    let class = class().ok_or("SMAppService unavailable")?;
    // SAFETY: `+[SMAppService openSystemSettingsLoginItems]` 无参无返回。
    let _: () = unsafe { msg_send![class, openSystemSettingsLoginItems] };
    Ok(())
}
