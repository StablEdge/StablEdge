//! 全局快捷键的系统一侧（macOS）：Carbon `RegisterEventHotKey`（系统 C 接口，不需要辅助功能授权；
//! tauri 的 global-shortcut 插件在 mac 上也是这套）。注册、注销与按键回调都在主线程，
//! 状态机 [`Manager`] 放在主线程的 thread-local 里，别的线程经 [`run`] 排到主线程上用。

use std::cell::RefCell;
use std::collections::HashMap;
use std::ffi::c_void;
use std::ptr::null_mut;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::OnceLock;

use tauri::AppHandle;

use super::accelerator::{Accelerator, MOD_ALT, MOD_CONTROL, MOD_SHIFT, MOD_WIN};
use super::manager::{HotkeyBackend, HotkeyManager, RegisterError};

type OsStatus = i32;
type EventHandler = extern "C" fn(*mut c_void, *mut c_void, *mut c_void) -> OsStatus;

#[repr(C)]
#[derive(Debug, Clone, Copy, Default)]
struct EventHotKeyId {
    signature: u32,
    id: u32,
}

#[repr(C)]
struct EventTypeSpec {
    event_class: u32,
    event_kind: u32,
}

#[link(name = "Carbon", kind = "framework")]
extern "C" {
    fn GetApplicationEventTarget() -> *mut c_void;
    fn InstallEventHandler(
        target: *mut c_void,
        handler: EventHandler,
        num_types: usize,
        list: *const EventTypeSpec,
        user_data: *mut c_void,
        out_ref: *mut *mut c_void,
    ) -> OsStatus;
    fn RegisterEventHotKey(
        key_code: u32,
        modifiers: u32,
        id: EventHotKeyId,
        target: *mut c_void,
        options: u32,
        out_ref: *mut *mut c_void,
    ) -> OsStatus;
    fn UnregisterEventHotKey(hot_key: *mut c_void) -> OsStatus;
    fn GetEventParameter(
        event: *mut c_void,
        name: u32,
        desired_type: u32,
        actual_type: *mut u32,
        buffer_size: usize,
        actual_size: *mut usize,
        data: *mut c_void,
    ) -> OsStatus;
}

const fn four_cc(code: &[u8; 4]) -> u32 {
    u32::from_be_bytes(*code)
}

/// 本应用快捷键的签名，回调里据此认出自己的键。
const SIGNATURE: u32 = four_cc(b"SEsh");
const EVENT_CLASS_KEYBOARD: u32 = four_cc(b"keyb");
const EVENT_HOT_KEY_PRESSED: u32 = 5;
const EVENT_PARAM_DIRECT_OBJECT: u32 = four_cc(b"----");
const TYPE_EVENT_HOT_KEY_ID: u32 = four_cc(b"hkid");
const NO_ERR: OsStatus = 0;
const EVENT_NOT_HANDLED_ERR: OsStatus = -9874;
const EVENT_HOT_KEY_EXISTS_ERR: OsStatus = -9878;

/// Carbon 修饰键位（`Events.h`）。规范写法里的 `Win` 在 mac 上是 ⌘，`Alt` 是 ⌥。
const CMD_KEY: u32 = 0x0100;
const SHIFT_KEY: u32 = 0x0200;
const OPTION_KEY: u32 = 0x0800;
const CONTROL_KEY: u32 = 0x1000;

/// 规范写法的虚拟键码（字母、数字同 ASCII，F1 起 0x70）。
const VK_F1: u32 = 0x70;

pub(super) fn carbon_modifiers(modifiers: u32) -> u32 {
    [
        (MOD_WIN, CMD_KEY),
        (MOD_SHIFT, SHIFT_KEY),
        (MOD_ALT, OPTION_KEY),
        (MOD_CONTROL, CONTROL_KEY),
    ]
    .into_iter()
    .filter(|(bit, _)| modifiers & bit != 0)
    .fold(0, |acc, (_, carbon)| acc | carbon)
}

/// 规范写法的键 → mac 物理键码（`kVK_ANSI_*` / `kVK_F*`，按美式布局位置）。F21–F24 mac 上没有。
pub(super) fn key_code(vk: u32) -> Option<u32> {
    const LETTERS: [u32; 26] = [
        0x00, 0x0B, 0x08, 0x02, 0x0E, 0x03, 0x05, 0x04, 0x22, 0x26, 0x28, 0x25, 0x2E, 0x2D, 0x1F,
        0x23, 0x0C, 0x0F, 0x01, 0x11, 0x20, 0x09, 0x0D, 0x07, 0x10, 0x06,
    ];
    const DIGITS: [u32; 10] = [0x1D, 0x12, 0x13, 0x14, 0x15, 0x17, 0x16, 0x1A, 0x1C, 0x19];
    const FUNCTIONS: [u32; 20] = [
        0x7A, 0x78, 0x63, 0x76, 0x60, 0x61, 0x62, 0x64, 0x65, 0x6D, 0x67, 0x6F, 0x69, 0x6B, 0x71,
        0x6A, 0x40, 0x4F, 0x50, 0x5A,
    ];
    let index = |base: u32| usize::try_from(vk - base).ok();
    match vk {
        0x41..=0x5A => index(0x41).map(|i| LETTERS[i]),
        0x30..=0x39 => index(0x30).map(|i| DIGITS[i]),
        _ if (VK_F1..VK_F1 + 20).contains(&vk) => index(VK_F1).map(|i| FUNCTIONS[i]),
        _ => None,
    }
}

/// 已注册的系统快捷键（id → `EventHotKeyRef`）。只在主线程上存取。
#[derive(Default)]
pub(crate) struct CarbonBackend {
    refs: HashMap<i32, *mut c_void>,
}

impl HotkeyBackend for CarbonBackend {
    fn register(&mut self, id: i32, chord: Accelerator) -> Result<(), RegisterError> {
        let key = key_code(chord.vk).ok_or(RegisterError::Invalid)?;
        let hot_key_id = EventHotKeyId {
            signature: SIGNATURE,
            id: u32::try_from(id).map_err(|_| RegisterError::Failed("bad hotkey id".into()))?,
        };
        let mut out = null_mut();
        // SAFETY: 主线程调用；out 指向本地变量。
        let status = unsafe {
            RegisterEventHotKey(
                key,
                carbon_modifiers(chord.modifiers),
                hot_key_id,
                GetApplicationEventTarget(),
                0,
                &mut out,
            )
        };
        match status {
            NO_ERR => {
                self.refs.insert(id, out);
                Ok(())
            }
            EVENT_HOT_KEY_EXISTS_ERR => Err(RegisterError::Conflict),
            other => Err(RegisterError::Failed(format!(
                "RegisterEventHotKey returned {other}"
            ))),
        }
    }

    fn unregister(&mut self, id: i32) {
        if let Some(hot_key) = self.refs.remove(&id) {
            // SAFETY: hot_key 是本后端注册时拿到、还没注销过的引用；主线程调用。
            let status = unsafe { UnregisterEventHotKey(hot_key) };
            if status != NO_ERR {
                tracing::debug!(status, "screenshot hotkey not unregistered");
            }
        }
    }
}

pub(crate) type Manager = HotkeyManager<CarbonBackend>;

thread_local! {
    /// 只在主线程上存在。
    static MANAGER: RefCell<Option<Manager>> = const { RefCell::new(None) };
}

/// 按键回调要用的应用句柄；装好事件处理器时一并记下，之后不再变。
static APP: OnceLock<AppHandle> = OnceLock::new();
static RUNNING: AtomicBool = AtomicBool::new(false);

/// 状态机建过没有（没建过就没有键可注销）。
pub(super) fn is_running() -> bool {
    RUNNING.load(Ordering::Acquire)
}

/// 把一件事排到主线程上对状态机做，等它做完。
pub(super) async fn run<T, F>(app: &AppHandle, job: F) -> Result<T, String>
where
    T: Send + 'static,
    F: FnOnce(&mut Manager) -> T + Send + 'static,
{
    let (sender, receiver) = tokio::sync::oneshot::channel();
    let handle = app.clone();
    app.run_on_main_thread(move || {
        let _ = sender.send(with_manager(&handle, job));
    })
    .map_err(|error| format!("main thread unavailable: {error}"))?;
    receiver
        .await
        .map_err(|_| "hotkey job dropped by the main thread".to_owned())?
}

fn with_manager<T>(app: &AppHandle, job: impl FnOnce(&mut Manager) -> T) -> Result<T, String> {
    install_handler(app)?;
    MANAGER.with(|cell| {
        let mut slot = cell
            .try_borrow_mut()
            .map_err(|_| "hotkey manager busy".to_owned())?;
        let manager = slot.get_or_insert_with(|| HotkeyManager::new(CarbonBackend::default()));
        RUNNING.store(true, Ordering::Release);
        Ok(job(manager))
    })
}

/// 在应用事件目标上装一次按键回调。
fn install_handler(app: &AppHandle) -> Result<(), String> {
    if APP.get().is_some() {
        return Ok(());
    }
    let spec = EventTypeSpec {
        event_class: EVENT_CLASS_KEYBOARD,
        event_kind: EVENT_HOT_KEY_PRESSED,
    };
    let mut handler_ref = null_mut();
    // SAFETY: 主线程调用；spec 在调用期间有效，处理器是 'static 函数，永不卸载。
    let status = unsafe {
        InstallEventHandler(
            GetApplicationEventTarget(),
            on_hot_key,
            1,
            &spec,
            null_mut(),
            &mut handler_ref,
        )
    };
    if status != NO_ERR {
        return Err(format!("InstallEventHandler returned {status}"));
    }
    let _ = APP.set(app.clone());
    Ok(())
}

/// 系统按键回调（主线程）：是本应用当前在用的键才开截图。
extern "C" fn on_hot_key(_call: *mut c_void, event: *mut c_void, _data: *mut c_void) -> OsStatus {
    let mut hot_key_id = EventHotKeyId::default();
    // SAFETY: event 是系统交来的有效事件；输出缓冲是本地变量，大小如实给出。
    let status = unsafe {
        GetEventParameter(
            event,
            EVENT_PARAM_DIRECT_OBJECT,
            TYPE_EVENT_HOT_KEY_ID,
            null_mut(),
            std::mem::size_of::<EventHotKeyId>(),
            null_mut(),
            (&mut hot_key_id as *mut EventHotKeyId).cast(),
        )
    };
    if status != NO_ERR || hot_key_id.signature != SIGNATURE {
        return EVENT_NOT_HANDLED_ERR;
    }
    let Ok(id) = i32::try_from(hot_key_id.id) else {
        return EVENT_NOT_HANDLED_ERR;
    };
    let live = MANAGER.with(|cell| {
        cell.try_borrow()
            .ok()
            .and_then(|slot| slot.as_ref().map(|manager| manager.is_live(id)))
            .unwrap_or(false)
    });
    if live {
        if let Some(app) = APP.get() {
            super::super::on_hotkey(app);
        }
    }
    NO_ERR
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::screenshot::mac::hotkey::accelerator::parse;

    fn chord(text: &str) -> Accelerator {
        parse(text).unwrap().unwrap()
    }

    #[test]
    fn letters_digits_and_function_keys_map_to_mac_key_codes() {
        assert_eq!(key_code(chord("Alt+A").vk), Some(0x00));
        assert_eq!(key_code(chord("Alt+S").vk), Some(0x01));
        assert_eq!(key_code(chord("Alt+Z").vk), Some(0x06));
        assert_eq!(key_code(chord("Alt+M").vk), Some(0x2E));
        assert_eq!(key_code(chord("Alt+0").vk), Some(0x1D));
        assert_eq!(key_code(chord("Alt+5").vk), Some(0x17));
        assert_eq!(key_code(chord("Alt+9").vk), Some(0x19));
        assert_eq!(key_code(chord("Alt+F1").vk), Some(0x7A));
        assert_eq!(key_code(chord("Alt+F12").vk), Some(0x6F));
        assert_eq!(key_code(chord("Alt+F20").vk), Some(0x5A));
        assert_eq!(key_code(chord("Alt+F21").vk), None);
    }

    #[test]
    fn modifiers_map_win_to_command_and_alt_to_option() {
        assert_eq!(carbon_modifiers(chord("Alt+A").modifiers), OPTION_KEY);
        assert_eq!(
            carbon_modifiers(chord("Ctrl+Shift+Win+A").modifiers),
            CONTROL_KEY | SHIFT_KEY | CMD_KEY
        );
    }
}
