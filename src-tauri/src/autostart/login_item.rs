//! macOS 13+：用 `SMAppService.mainAppService` 把 .app 本身登记为登录项（保护清单 §48）。
//!
//! 为什么从旧式 LaunchAgent（[`super::launch_agent`]）换过来：旧式 plist 在「系统设置 ›
//! 登录项与扩展 › 允许在后台」里显示成开发者名「Hangzhou Wainao Zhineng Technology Co., Ltd」，
//! 和合盖助手所在的「StablEdge」那一行分开，用户找允许开关时容易认错。新接口登记的
//! 登录项显示为 App 名和图标，在「登录时打开」里。
//!
//! - 新接口不能带参数，`--autostart` 语义改由启动时的 Apple 事件判断：系统按登录项拉起时，
//!   `oapp` 事件的 `keyAEPropData` 为 `keyAELaunchedAsLogInItem`（见 [`launched_as_login_item`]）。
//! - 迁移：旧 plist 还在且新接口登记成功后删掉旧 plist（[`migrate_legacy`]），用户无感。
//! - 注销 mainApp 不会结束正在运行的 App（它不是 launchd 任务），这点比 `SMAppService.agent` 安全。
//! - 开发态裸二进制没有 bundle，仍走旧式 LaunchAgent（由调用方判断）。

use objc2::msg_send;
use objc2::rc::Retained;
use objc2::runtime::{AnyClass, AnyObject};
use objc2_foundation::NSError;

#[link(name = "ServiceManagement", kind = "framework")]
extern "C" {}

/// `SMAppServiceStatus`。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum LoginItemStatus {
    NotRegistered,
    Enabled,
    /// 用户在系统设置里关掉了这个登录项。
    RequiresApproval,
    NotFound,
    /// 拿不到 SMAppService（macOS 12 及以下）。
    Unavailable,
}

impl LoginItemStatus {
    fn from_raw(raw: isize) -> Self {
        match raw {
            0 => Self::NotRegistered,
            1 => Self::Enabled,
            2 => Self::RequiresApproval,
            _ => Self::NotFound,
        }
    }
}

fn main_app() -> Option<Retained<AnyObject>> {
    let class = AnyClass::get(c"SMAppService")?;
    // SAFETY: `+[SMAppService mainAppService]` 无参、返回自动释放的实例。
    unsafe { msg_send![class, mainAppService] }
}

fn describe(error: &NSError) -> String {
    format!("{} (code {})", error.localizedDescription(), error.code())
}

pub fn status() -> LoginItemStatus {
    let Some(service) = main_app() else {
        return LoginItemStatus::Unavailable;
    };
    // SAFETY: `status` 返回 NSInteger 枚举 SMAppServiceStatus。
    let raw: isize = unsafe { msg_send![&*service, status] };
    LoginItemStatus::from_raw(raw)
}

pub fn available() -> bool {
    main_app().is_some()
}

/// 登记；以登记后的状态为准（用户在系统设置里关过时会是 `RequiresApproval`）。
pub fn register() -> Result<LoginItemStatus, String> {
    let service = main_app().ok_or("SMAppService unavailable")?;
    // SAFETY: `-registerAndReturnError:` 返回 BOOL 并通过 out 参数给出 NSError。
    let result: Result<(), Retained<NSError>> =
        unsafe { msg_send![&*service, registerAndReturnError: _] };
    let after = status();
    match result {
        Ok(()) => Ok(after),
        Err(_)
            if matches!(
                after,
                LoginItemStatus::Enabled | LoginItemStatus::RequiresApproval
            ) =>
        {
            Ok(after)
        }
        Err(error) => Err(describe(&error)),
    }
}

pub fn unregister() -> Result<(), String> {
    let service = main_app().ok_or("SMAppService unavailable")?;
    // SAFETY: `-unregisterAndReturnError:` 返回 BOOL 并通过 out 参数给出 NSError。
    let result: Result<(), Retained<NSError>> =
        unsafe { msg_send![&*service, unregisterAndReturnError: _] };
    match result {
        Ok(()) => Ok(()),
        Err(_) if status() == LoginItemStatus::NotRegistered => Ok(()),
        Err(error) => Err(describe(&error)),
    }
}

pub fn open_login_items() {
    if let Some(class) = AnyClass::get(c"SMAppService") {
        // SAFETY: `+[SMAppService openSystemSettingsLoginItems]` 无参无返回。
        let _: () = unsafe { msg_send![class, openSystemSettingsLoginItems] };
    }
}

/// 四字符码（`'oapp'` 这类）。
const fn four_cc(code: &[u8; 4]) -> u32 {
    u32::from_be_bytes(*code)
}
const K_AE_OPEN_APPLICATION: u32 = four_cc(b"oapp");
const KEY_AE_PROP_DATA: u32 = four_cc(b"prdt");
const KEY_AE_LAUNCHED_AS_LOGIN_ITEM: u32 = four_cc(b"lgit");

/// 本次启动是否由登录项拉起。只在 `applicationDidFinishLaunching` 期间有效（那时
/// `currentAppleEvent` 还是启动用的 `oapp` 事件）；Tauri 的 `setup` 钩子就在这里面跑。
/// 必须在主线程调用。
pub fn launched_as_login_item() -> bool {
    let Some(class) = AnyClass::get(c"NSAppleEventManager") else {
        return false;
    };
    // SAFETY: 以下均为 NSAppleEventManager / NSAppleEventDescriptor 的公开只读选择子；
    // 返回的对象可能为 nil，用 Option 接住。
    unsafe {
        let manager: Option<Retained<AnyObject>> = msg_send![class, sharedAppleEventManager];
        let Some(manager) = manager else { return false };
        let event: Option<Retained<AnyObject>> = msg_send![&*manager, currentAppleEvent];
        let Some(event) = event else { return false };
        let event_id: u32 = msg_send![&*event, eventID];
        if event_id != K_AE_OPEN_APPLICATION {
            return false;
        }
        let param: Option<Retained<AnyObject>> =
            msg_send![&*event, paramDescriptorForKeyword: KEY_AE_PROP_DATA];
        let Some(param) = param else { return false };
        let value: u32 = msg_send![&*param, enumCodeValue];
        value == KEY_AE_LAUNCHED_AS_LOGIN_ITEM
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn four_char_codes_match_carbon_constants() {
        assert_eq!(K_AE_OPEN_APPLICATION, 0x6f61_7070);
        assert_eq!(KEY_AE_PROP_DATA, 0x7072_6474);
        assert_eq!(KEY_AE_LAUNCHED_AS_LOGIN_ITEM, 0x6c67_6974);
    }

    #[test]
    fn raw_status_maps_like_sm_app_service() {
        assert_eq!(LoginItemStatus::from_raw(0), LoginItemStatus::NotRegistered);
        assert_eq!(LoginItemStatus::from_raw(1), LoginItemStatus::Enabled);
        assert_eq!(
            LoginItemStatus::from_raw(2),
            LoginItemStatus::RequiresApproval
        );
        assert_eq!(LoginItemStatus::from_raw(3), LoginItemStatus::NotFound);
    }
}
