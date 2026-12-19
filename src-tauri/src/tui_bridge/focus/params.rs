//! 专注桥方法的参数解析（纯函数）：目标列表、屏蔽设置、watch_id 列表、客户端身份。

use serde_json::Value;

use super::keys;
use super::limits::{self, MAX_REQUIREMENT_CHARS};
use super::self_pids::ClientInfo;
use crate::focus::capture::FocusTarget;
use crate::focus::region::FocusRegions;
use crate::tui_bridge::protocol::{codes, BridgeError};
use crate::tui_bridge::text::localized;

/// 目标种类的线上名。
pub(super) const KIND_TERMINAL: &str = "terminal";
pub(super) const KIND_DISPLAY: &str = "display";
pub(super) const KIND_WINDOW: &str = "window";
/// 目标里最长收多少字符的名字（与终端名同一上限，够放「应用名 · 窗口标题」）。
const MAX_LABEL_CHARS: usize = limits::MAX_TERMINAL_LABEL_CHARS;

/// `focus.start` / `focus.add` 里的一个目标。
#[derive(Debug, Clone, PartialEq)]
pub(super) enum TargetSpec {
    Terminal {
        shell_id: String,
    },
    Visual {
        target: FocusTarget,
        /// 客户端给的名字（一般是小窗里显示的那个）；没给由宿主按目标起名。
        label: Option<String>,
        regions: FocusRegions,
    },
}

fn bad(key: &str) -> BridgeError {
    localized(codes::BAD_REQUEST, key, &[])
}

/// 屏蔽设置：缺省为不屏蔽；格式不对 `BAD_REQUEST`，蒙版太多 `FOCUS_LIMIT`。
pub(super) fn parse_regions(value: Option<&Value>) -> Result<FocusRegions, BridgeError> {
    let regions = match value {
        None | Some(Value::Null) => FocusRegions::default(),
        Some(raw) => serde_json::from_value::<FocusRegions>(raw.clone())
            .map_err(|_| bad(keys::BAD_REGIONS))?,
    };
    limits::check_regions(&regions)?;
    Ok(regions)
}

fn parse_target(item: &Value) -> Result<TargetSpec, BridgeError> {
    let kind = item.get("kind").and_then(Value::as_str).unwrap_or_default();
    if kind == KIND_TERMINAL {
        let shell_id = item
            .get("shell_id")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|id| !id.is_empty())
            .ok_or_else(|| bad(keys::BAD_TARGET))?;
        return Ok(TargetSpec::Terminal {
            shell_id: shell_id.to_owned(),
        });
    }
    if kind != KIND_DISPLAY && kind != KIND_WINDOW {
        return Err(bad(keys::BAD_TARGET));
    }
    let target = item
        .get("target")
        .cloned()
        .and_then(|raw| serde_json::from_value::<FocusTarget>(raw).ok())
        .ok_or_else(|| bad(keys::BAD_TARGET))?;
    let matches_kind = match target {
        FocusTarget::Display { .. } => kind == KIND_DISPLAY,
        FocusTarget::Window { .. } => kind == KIND_WINDOW,
        // 终端版还没有系统弹框选法，不收这种目标。
        FocusTarget::Portal { .. } => false,
    };
    if !matches_kind {
        return Err(bad(keys::BAD_TARGET));
    }
    let label = item
        .get("label")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|label| !label.is_empty())
        .map(|label| limits::clip_chars(label, MAX_LABEL_CHARS));
    Ok(TargetSpec::Visual {
        target,
        label,
        regions: parse_regions(item.get("regions"))?,
    })
}

/// `targets: [...]`，至少一个。
pub(super) fn parse_targets(params: &Value) -> Result<Vec<TargetSpec>, BridgeError> {
    let items = params
        .get("targets")
        .and_then(Value::as_array)
        .ok_or_else(|| bad(keys::NO_TARGETS))?;
    if items.is_empty() {
        return Err(bad(keys::NO_TARGETS));
    }
    items.iter().map(parse_target).collect()
}

/// 这批里终端、视觉目标各几个。
pub(super) fn count_kinds(specs: &[TargetSpec]) -> (usize, usize) {
    let terminals = specs
        .iter()
        .filter(|spec| matches!(spec, TargetSpec::Terminal { .. }))
        .count();
    (terminals, specs.len() - terminals)
}

/// 工作要求：可省略（按空处理），超长 `FOCUS_LIMIT`。
pub(super) fn parse_requirement(params: &Value) -> Result<String, BridgeError> {
    let requirement = params
        .get("requirement")
        .and_then(Value::as_str)
        .unwrap_or_default()
        .trim()
        .to_owned();
    limits::check_requirement(&requirement)?;
    debug_assert!(requirement.chars().count() <= MAX_REQUIREMENT_CHARS);
    Ok(requirement)
}

/// `watch_ids: [...]`：非空字符串数组。
pub(super) fn parse_watch_ids(params: &Value) -> Result<Vec<String>, BridgeError> {
    let ids: Option<Vec<String>> = params
        .get("watch_ids")
        .and_then(Value::as_array)
        .map(|items| {
            items
                .iter()
                .filter_map(Value::as_str)
                .map(str::trim)
                .filter(|id| !id.is_empty())
                .map(str::to_owned)
                .collect()
        });
    ids.filter(|ids| !ids.is_empty())
        .ok_or_else(|| bad(keys::BAD_WATCH_IDS))
}

/// 可选的 `client_pid` / `console_hwnd`；类型不对按没给处理（只是少排除几个窗口）。
pub(super) fn parse_client(params: &Value) -> ClientInfo {
    ClientInfo {
        pid: params
            .get("client_pid")
            .and_then(Value::as_u64)
            .and_then(|pid| u32::try_from(pid).ok())
            .filter(|pid| *pid != 0),
        console_hwnd: params
            .get("console_hwnd")
            .and_then(Value::as_i64)
            .filter(|hwnd| *hwnd != 0),
    }
}

#[cfg(test)]
#[path = "params_tests.rs"]
mod tests;
