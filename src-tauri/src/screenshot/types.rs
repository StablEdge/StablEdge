//! 截图命令与事件的线上类型（进 codegen，`src/generated/commands.ts`）。各平台共用，
//! 非 Windows 只用得到其中几样（命令签名照样要生成）。
#![cfg_attr(not(target_os = "windows"), allow(dead_code))]

use serde::{Deserialize, Serialize};
use specta::datatype::DataType;
use specta::function::FunctionArg;
use specta::{Generics, Type, TypeCollection};
use tauri::ipc::{
    CommandArg, CommandItem, InvokeBody, InvokeError, InvokeResponseBody, IpcResponse,
};
use tauri::Runtime;

/// 全局快捷键的注册状态。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "snake_case")]
pub enum ScreenshotHotkeyState {
    Registered,
    /// 已被其他程序占用。
    Conflict,
    /// 存的快捷键不合规则（库里的值被改坏了）。
    Invalid,
    /// 系统注册失败（不是被占用）。
    Failed,
    /// 不用快捷键，或没登录。
    Disabled,
    /// 录制改键期间暂停。
    Suspended,
    /// 当前平台不支持。
    Unsupported,
}

/// 三项设置与快捷键当前的注册状态。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Type)]
pub struct ScreenshotSettings {
    /// 规范化后的快捷键，如 `Alt+A`；`""` = 不用快捷键。
    pub hotkey: String,
    /// 截图时隐藏本应用的窗口。
    pub hide_window: bool,
    /// 截完自动发送。
    pub auto_send: bool,
    pub hotkey_state: ScreenshotHotkeyState,
}

/// 设置的部分修改；没给的项不变。
#[derive(Debug, Clone, Default, PartialEq, Eq, Deserialize, Type)]
pub struct ScreenshotSettingsPatch {
    #[serde(default)]
    #[specta(optional)]
    pub hotkey: Option<String>,
    #[serde(default)]
    #[specta(optional)]
    pub hide_window: Option<bool>,
    #[serde(default)]
    #[specta(optional)]
    pub auto_send: Option<bool>,
}

/// 一块显示器在虚拟桌面上的位置与大小（物理像素）。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Type)]
pub struct ScreenshotPhysicalRect {
    pub x: i32,
    pub y: i32,
    pub width: u32,
    pub height: u32,
}

/// 框选窗口挂载时取的初始数据；宿主按调用方 label 认会话和屏号。
#[derive(Debug, Clone, PartialEq, Serialize, Type)]
pub struct ScreenshotOverlayBootstrap {
    pub session_id: String,
    pub monitor_index: u32,
    pub monitor_count: u32,
    pub physical: ScreenshotPhysicalRect,
    pub scale_factor: f32,
}

/// `screenshot_start` 的返回：本次（或已在进行的）会话 id。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Type)]
pub struct ScreenshotStartResult {
    pub session_id: String,
}

/// 会话怎么结束的。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "snake_case")]
pub enum ScreenshotEndOutcome {
    Committed,
    Cancelled,
    Failed,
}

/// `screenshot_event` 的载荷，按 `kind` 区分（`docs/events.md` §2.72）。
#[derive(Debug, Clone, PartialEq, Serialize, Type)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum ScreenshotEvent {
    /// 结果已暂存，只发给目标窗口；目标窗口用 `screenshot_result_take` 取。
    Captured {
        session_id: String,
        target_label: String,
        width: u32,
        height: u32,
        byte_len: u32,
        auto_send: bool,
    },
    /// 会话结束，发给所有应用窗口；`failed` 时带错误码。
    Ended {
        session_id: String,
        outcome: ScreenshotEndOutcome,
        code: Option<String>,
    },
    /// 快捷键注册结果，发给所有应用窗口。
    HotkeyState {
        hotkey: String,
        state: ScreenshotHotkeyState,
    },
    /// 某块屏开始拉框，只经本会话框选窗口的通道发出。
    OverlayActive {
        session_id: String,
        monitor_index: u32,
    },
}

/// 原始字节响应（PNG / RGBA），走 IPC 二进制通道，前端收到 `ArrayBuffer`。
/// 类型描述委托给 `Vec<u8>`，同 `commands::ui_theme::asset_chunk`。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ScreenshotBytes(pub Vec<u8>);

impl IpcResponse for ScreenshotBytes {
    fn body(self) -> tauri::Result<InvokeResponseBody> {
        Ok(InvokeResponseBody::Raw(self.0))
    }
}

impl Type for ScreenshotBytes {
    fn inline(type_map: &mut TypeCollection, generics: Generics) -> DataType {
        <Vec<u8> as Type>::inline(type_map, generics)
    }
}

/// 请求体是原始字节（前端 `invoke(cmd, Uint8Array)`，`InvokeBody::Raw`），不经 JSON / base64。
///
/// 不实现 `Deserialize` / `Type`，所以不会和 tauri、specta 对这两个 trait 的总括实现冲突；
/// 生成的 TS 签名里不出现这个参数，平台层直接按 `Uint8Array` 调。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ScreenshotRawBody(pub Vec<u8>);

impl<'de, R: Runtime> CommandArg<'de, R> for ScreenshotRawBody {
    fn from_command(command: CommandItem<'de, R>) -> Result<Self, InvokeError> {
        match command.message.payload() {
            InvokeBody::Raw(bytes) => Ok(Self(bytes.clone())),
            InvokeBody::Json(_) => Err(InvokeError::from(super::codes::fail(
                super::codes::SCREENSHOT_RESULT_INVALID,
                "screenshot commit expects a raw byte body",
            ))),
        }
    }
}

impl FunctionArg for ScreenshotRawBody {
    fn to_datatype(_types: &mut TypeCollection) -> Option<DataType> {
        None
    }
}
