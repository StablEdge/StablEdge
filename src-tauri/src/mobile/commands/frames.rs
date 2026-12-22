//! 窗口经宿主发给手机的业务帧：对话状态推送（`mobile_push`，只放行白名单里的帧类型）与
//! 处理完手机请求后的回执（`mobile_ack`）。握手、吊销这类控制帧只由宿主自己发，不走这里。
use super::super::protocol::Frame;
use super::super::service::SERVICE;
use crate::commands::error::{CommandResult, SerializableError};

const MOBILE_PUSH_TYPE_INVALID: &str = "MOBILE_PUSH_TYPE_INVALID";

/// 前端可以推给手机的帧；握手与吊销类帧只能由宿主自己发。前端会推的类型见
/// `src/features/mobile-companion/bridgePushKinds.ts`，那边的用例静态核对它是这里的子集。
const PUSHABLE_TYPES: &[&str] = &[
    "snapshot",
    "conversation.delta",
    "conversation.removed",
    "conversation.messages",
    "conversation.turn",
    "conversation.append",
    "projects.changed",
    "message.appended",
    "need.opened",
    "need.updated",
    "need.closed",
];

/// 前端把对话状态推给手机；`device_id` 为空表示所有在线设备。返回送达份数。
#[cfg(feature = "gui")]
#[tauri::command]
#[specta::specta]
pub async fn mobile_push(
    device_id: Option<String>,
    kind: String,
    body: serde_json::Value,
) -> CommandResult<u32> {
    if !PUSHABLE_TYPES.contains(&kind.as_str()) {
        return Err(SerializableError::new(
            MOBILE_PUSH_TYPE_INVALID,
            "This frame type cannot be pushed from the window",
        ));
    }
    let sent = SERVICE.push(device_id.as_deref(), &Frame::new(&kind, body));
    Ok(u32::try_from(sent).unwrap_or(u32::MAX))
}

/// 前端处理完一条业务帧后的回执。
#[cfg(feature = "gui")]
#[tauri::command]
#[specta::specta]
pub async fn mobile_ack(
    device_id: String,
    frame_id: String,
    ok: bool,
    code: Option<String>,
    message: Option<String>,
    body: Option<serde_json::Value>,
) -> CommandResult<bool> {
    let frame = if ok {
        Frame::ack_ok(&frame_id, body.unwrap_or_default())
    } else {
        // 失败回执写进日志（正式包也有），否则手机上报错时电脑这边无从查起（mac 分支）。
        tracing::warn!(
            device_id = %device_id,
            frame_id = %frame_id,
            code = code.as_deref().unwrap_or("failed"),
            message = message.as_deref().unwrap_or_default(),
            "mobile companion request failed"
        );
        let mut frame = Frame::ack_err(
            &frame_id,
            code.as_deref().unwrap_or("failed"),
            message.as_deref().unwrap_or_default(),
        );
        // 失败也可附带细节（如 forbidden 的 reason）；ok / code / message / re 不许覆盖。
        if let (Some(target), Some(extra)) = (
            frame.body.as_object_mut(),
            body.as_ref().and_then(|b| b.as_object()),
        ) {
            for (key, value) in extra {
                if !matches!(key.as_str(), "ok" | "code" | "message" | "re") {
                    target.insert(key.clone(), value.clone());
                }
            }
        }
        frame
    };
    Ok(SERVICE.push(Some(&device_id), &frame) > 0)
}
