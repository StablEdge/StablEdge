//! 只读查询与插件开关拦截（docs/mode/手机安全档契约.md §7.7、§7.8.2），从 `thread_safety_flow` 拆出。
use super::protocol::Frame;
use super::thread_safety::{code, valid_conversation_id};
use super::thread_safety_flow::{exists, forbidden, load_ledger, refuse, revoked, Origin, Outcome};
use crate::thread_safety::{self as host, plugin_guard, Source, StateView};

/// 安全档回执的公共字段（`get` 与 set / global_set 的 ack 共用；1c 从 `thread_safety_flow` 挪来）。
pub(super) fn state_body(view: &StateView) -> serde_json::Value {
    serde_json::json!({
        "level": view.level,
        "source": view.source,
        "expires_at": view.expires_at,
        "revision": view.revision,
    })
}

// ── get（§7.7） ───────────────────────────────────────────

pub(super) async fn get(origin: &Origin, frame: &Frame) -> Outcome {
    let conv = match frame.body.get("conversation_id") {
        None | Some(serde_json::Value::Null) => None,
        Some(_) => match frame.str_field("conversation_id") {
            Some(c) if valid_conversation_id(c) => Some(c.to_owned()),
            _ => return refuse(frame, code::BAD_REQUEST, "conversation_id is invalid"),
        },
    };
    if load_ledger(&origin.device_id).await.is_none() {
        return revoked(&origin.device_id);
    }
    let Some(conv) = conv else {
        let snapshot = host::snapshot(crate::host::app_state());
        return Outcome::Reply(Frame::ack_ok(
            &frame.id,
            serde_json::to_value(snapshot).unwrap_or_default(),
        ));
    };
    match exists(&conv) {
        Ok(true) => {}
        Ok(false) => return refuse(frame, code::NOT_FOUND, "conversation not found"),
        Err(code) => return refuse(frame, code, "could not read conversations"),
    }
    let state = crate::host::app_state();
    let (view, global) = host::with_cache(state, |c| (c.view(&conv), c.global()));
    let mut body = state_body(&view);
    body["conversation_id"] = conv.into();
    body["global_level"] = serde_json::to_value(global).unwrap_or_default();
    Outcome::Reply(Frame::ack_ok(&frame.id, body))
}

// ── plugin.toggle 第 2 层拦截（§7.8.2） ─────────────────────

/// 手机点亮 U 插件且对话处于手机放宽：返回 `forbidden` 回执，不转前端；其余返回 `None` 照常转发。
pub(super) async fn intercept_plugin_toggle(frame: &Frame) -> Option<Frame> {
    let on = frame.body.get("on").and_then(serde_json::Value::as_bool) == Some(true);
    let (Some(conv), Some(plugin)) = (frame.str_field("conversation_id"), frame.str_field("id"))
    else {
        return None;
    };
    let state = crate::host::app_state();
    if !on || host::view(state, conv).source != Source::Mobile {
        return None;
    }
    let root = state.user_root();
    match plugin_guard::is_unrestricted(&root, plugin) {
        Ok(true) => {
            tracing::info!(target: "mobile_safety", conversation_id = conv, plugin, "plugin.toggle blocked");
            Some(forbidden(&frame.id))
        }
        Ok(false) => None,
        Err(error) => {
            // 读不到授权按拦截处理：宁可让用户回电脑上点。
            tracing::warn!(target: "mobile_safety", %error, "plugin grant query failed");
            Some(Frame::ack_err(
                &frame.id,
                code::INTERNAL,
                "could not read plugin grants",
            ))
        }
    }
}
