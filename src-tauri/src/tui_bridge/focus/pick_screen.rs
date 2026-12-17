//! `focus.pick`：弹宿主小窗选屏幕 / 窗口。从 `pick.rs` 拆出，整个文件只在 `focus-screen`
//! 特性下编译（方案 C 第 2 步）；没开时 `pick.rs` 回 `TUI_BRIDGE_UNSUPPORTED`。

use serde_json::{json, Value};

use super::keys;
use super::limits;
use super::params::parse_client;
use super::self_pids;
use crate::focus::pick_window::{self, PickError, PickInitial, PickOutcome, PickRequest};
use crate::tui_bridge::protocol::{codes, BridgeError, BridgeResult};
use crate::tui_bridge::text::localized;
use crate::tui_bridge::LOG_TARGET;

/// `focus.pick` 结果的 `status`；超时按取消回（`reason` 说明），客户端照取消处理。
const STATUS_OK: &str = "ok";
const STATUS_CANCELLED: &str = "cancelled";
const REASON_TIMEOUT: &str = "timeout";

/// `initial` 可省略；给了就要能解析，屏蔽设置也要在上限内。
fn parse_initial(params: &Value) -> Result<Option<PickInitial>, BridgeError> {
    let initial = match params.get("initial") {
        None | Some(Value::Null) => return Ok(None),
        Some(raw) => serde_json::from_value::<PickInitial>(raw.clone())
            .map_err(|_| localized(codes::BAD_REQUEST, keys::BAD_INITIAL, &[]))?,
    };
    for regions in initial.regions.values() {
        limits::check_regions(regions)?;
    }
    Ok(Some(initial))
}

pub(super) async fn pick(params: &Value) -> BridgeResult {
    let initial = parse_initial(params)?;
    // 小窗里的窗口候选同样排除终端版自己的窗口（按窗口句柄与按进程两种）。
    let exclusion = self_pids::collect(parse_client(params)).await;
    let request = PickRequest {
        initial,
        exclude_pids: exclusion.pids.into_iter().collect(),
        exclude_hwnds: exclusion.hwnds.into_iter().collect(),
    };
    match pick_window::pick(request).await {
        Ok(PickOutcome::Picked { targets, regions }) => Ok(json!({
            "status": STATUS_OK,
            "targets": targets,
            "regions": regions,
        })),
        Ok(PickOutcome::Cancelled) => Ok(json!({ "status": STATUS_CANCELLED })),
        Err(PickError::Timeout) => {
            Ok(json!({ "status": STATUS_CANCELLED, "reason": REASON_TIMEOUT }))
        }
        // 文案用小窗自己给的键（`tui:focus.pick.*`），与选择小窗分支约定一致。
        Err(PickError::Busy) => Err(localized(
            codes::FOCUS_PICK_BUSY,
            pick_window::MESSAGE_KEY_BUSY,
            &[],
        )),
        Err(PickError::Unavailable(detail)) => {
            tracing::warn!(target: LOG_TARGET, %detail, "tui focus picker unavailable");
            Err(localized(
                codes::FOCUS_PICKER_UNAVAILABLE,
                pick_window::MESSAGE_KEY_UNAVAILABLE,
                &[],
            ))
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_missing_initial_selection_is_fine_and_a_broken_one_is_not() {
        assert!(parse_initial(&json!({})).unwrap().is_none());
        let error = parse_initial(&json!({ "initial": 5 })).unwrap_err();
        assert_eq!(error.code, codes::BAD_REQUEST);
    }
}
