//! 主窗口把手机投影的输入交给宿主（齐5，`mobile_bridge_input`）：宿主用与纯终端同一套
//! `business::view` 算帧并推给手机，窗口不再自己算、自己推。只收主窗口的输入。
use super::super::business::view::window_state::BridgeAction;
use super::super::business::view::BridgeInput;
use super::super::window_projection;
use crate::commands::error::CommandResult;
use crate::ipc::constants::windows;

/// 送来一份投影输入与这段时间的手机动作。`seq` 每个窗口单调递增，旧的、重复的丢掉；
/// 收下返回 true。动作同步处理完才返回，返回后窗口再回执手机。窗口投影（`ts`）的窗口装桥时
/// 只送一份带 `release` 的：宿主清掉 host_mode，不再替窗口推。返回 false 时窗口下一份要整份送
/// （`segments_unchanged` 留空）。
#[tauri::command]
#[specta::specta]
pub async fn mobile_bridge_input(
    webview: tauri::Webview,
    seq: u64,
    input: BridgeInput,
    actions: Vec<BridgeAction>,
) -> CommandResult<bool> {
    if webview.label() != windows::MAIN {
        tracing::warn!(label = %webview.label(), "mobile bridge input from a non-main window ignored");
        return Ok(false);
    }
    Ok(window_projection::submit(seq, input, actions))
}
