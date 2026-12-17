//! 窗口中继的判定规则（纯函数，无状态）：方法 → 能力、时限、入口校验、结论清洗、事件投递目标。
//! 运行时流程见 [`super::relay`]。

use std::collections::BTreeMap;
use std::time::Duration;

use super::codes;
use super::relay_types::{PluginWindowRelayError, PluginWindowRelayOutcome};
use crate::commands::error::SerializableError;
use crate::plugin::generated_workspace_protocol::{events as wire_events, methods};
use crate::plugin::registry_permissions::{
    PERMISSION_ACCOUNT_BALANCE, PERMISSION_ACCOUNT_USAGE, PERMISSION_ACCOUNT_USAGE_MODELS,
    PERMISSION_AGENT_LITE, PERMISSION_AGENT_TRIGGER,
};

/// 主窗口发送引擎等这一轮受理的上限（前端 `PLUGIN_AGENT_LITE_ACCEPT_TIMEOUT_MS`）。
pub(crate) const MAIN_ACCEPT_TIMEOUT_SECS: u64 = 90;
/// 引擎到点给出结论后，还要一次 IPC 才回到宿主。
pub(crate) const RELAY_SLACK_SECS: u64 = 5;
/// `agent.lite.send`、`agent.trigger` 的中继时限；壳页 bridge 时限须大于它（契约第 18 条）。
pub(crate) const SEND_RELAY_TIMEOUT: Duration =
    Duration::from_secs(MAIN_ACCEPT_TIMEOUT_SECS + RELAY_SLACK_SECS);
/// 其余方法的中继时限，小于壳页 bridge 默认时限（30 s）。
pub(crate) const DEFAULT_RELAY_TIMEOUT: Duration = Duration::from_secs(25);

/// 经中继的全部能力；宿主一次核完，随请求带给主窗口。
pub(crate) const RELAY_CAPABILITIES: &[&str] = &[
    PERMISSION_AGENT_LITE,
    PERMISSION_AGENT_TRIGGER,
    PERMISSION_ACCOUNT_BALANCE,
    PERMISSION_ACCOUNT_USAGE_MODELS,
    PERMISSION_ACCOUNT_USAGE,
];
/// 持有任一项就收得到 `account.changed`（契约 §1）。
pub(crate) const ACCOUNT_CAPABILITIES: &[&str] = &[
    PERMISSION_ACCOUNT_BALANCE,
    PERMISSION_ACCOUNT_USAGE_MODELS,
    PERMISSION_ACCOUNT_USAGE,
];
/// 窗口不可截图：带这两个字段的 send / trigger 在中继入口直接拒绝（契约 §3.1）。
pub(crate) const CAPTURE_FIELDS: &[&str] = &["capture_provider_id", "capture_blob_id"];
/// 方法报错时 `details` 只可能有的三个字段（契约第 10 节第 5 条）。
pub(crate) const DETAIL_KEYS: &[&str] = &["reason", "host_error_code", "field"];
/// 错误码与 `details` 值的长度上限；超出或不是代码式字符串就丢弃。
pub(crate) const CODE_MAX_CHARS: usize = 128;

/// 不靠能力、由主窗口按宿主给的 `plugin_id` 核清单声明的中继方法：
/// `profile.set_status` 只能写该插件自己 `profile_items[]` 里声明的项（插件平台 #3）；
/// `chat.insert_chip` 只能放该插件自己 `chat_chips[]` 里声明的包裹（0.4.6 插件包裹，不要权限）。
pub(crate) const DECLARATION_CHECKED_METHODS: &[&str] =
    &[methods::PROFILE_SET_STATUS, methods::CHAT_INSERT_CHIP];

/// 必须来自用户手势的中继方法（壳页按 `window.open` 同一判法核实），没有就拒绝。
pub(crate) const USER_ACTIVATION_METHODS: &[&str] =
    &[methods::AGENT_LITE_REVEAL, methods::CHAT_INSERT_CHIP];

/// 中继成功后要把主窗口带到前台的方法：reveal 切了对话、insert_chip 放进了包裹，
/// 主窗口被挡住时用户看不到。只是显示，不会自动发送。
pub(crate) const FOCUS_MAIN_ON_SUCCESS_METHODS: &[&str] =
    &[methods::AGENT_LITE_REVEAL, methods::CHAT_INSERT_CHIP];

/// 方法所需的能力；不在中继范围内的方法，以及 [`DECLARATION_CHECKED_METHODS`] 返回 `None`。
pub(crate) fn required_capability(method: &str) -> Option<&'static str> {
    match method {
        methods::AGENT_LITE_SEND
        | methods::AGENT_LITE_STOP
        | methods::AGENT_LITE_THREADS_LIST
        | methods::AGENT_LITE_THREADS_GET
        | methods::AGENT_LITE_MODELS_LIST
        | methods::AGENT_LITE_PROJECTS_LIST
        | methods::AGENT_LITE_REVEAL => Some(PERMISSION_AGENT_LITE),
        methods::AGENT_TRIGGER => Some(PERMISSION_AGENT_TRIGGER),
        methods::ACCOUNT_BALANCE_GET => Some(PERMISSION_ACCOUNT_BALANCE),
        methods::ACCOUNT_USAGE_BY_MODEL => Some(PERMISSION_ACCOUNT_USAGE_MODELS),
        methods::ACCOUNT_USAGE_GET => Some(PERMISSION_ACCOUNT_USAGE),
        _ => None,
    }
}

fn starts_run(method: &str) -> bool {
    method == methods::AGENT_LITE_SEND || method == methods::AGENT_TRIGGER
}

pub(crate) fn relay_timeout(method: &str) -> Duration {
    if method == super::chip_drag::CHAT_CHIP_DRAG_METHOD {
        return super::chip_drag::CHIP_DRAG_RELAY_TIMEOUT;
    }
    if starts_run(method) {
        SEND_RELAY_TIMEOUT
    } else {
        DEFAULT_RELAY_TIMEOUT
    }
}

/// 参数里带了非空的截图字段。
fn carries_capture(params: &serde_json::Value) -> bool {
    CAPTURE_FIELDS
        .iter()
        .any(|field| params.get(field).is_some_and(|value| !value.is_null()))
}

/// 入口校验：方法在中继范围内、参数是对象、窗口不截图、[`USER_ACTIVATION_METHODS`] 来自用户手势。
/// 返回所需能力；`None` 表示不核能力，由主窗口核清单声明（[`DECLARATION_CHECKED_METHODS`]）。
pub(crate) fn admit_method(
    method: &str,
    params: &serde_json::Value,
    user_activated: bool,
) -> Result<Option<&'static str>, SerializableError> {
    // 0.4.6 插件包裹跨窗口拖拽：start 要手势、end 由宿主会话把关，规则在 `chip_drag::admit`。
    if method == super::chip_drag::CHAT_CHIP_DRAG_METHOD {
        return super::chip_drag::admit(params, user_activated);
    }
    let capability = required_capability(method);
    if capability.is_none() && !DECLARATION_CHECKED_METHODS.contains(&method) {
        return Err(codes::relay_invalid("method"));
    }
    if !params.is_object() {
        return Err(codes::relay_invalid("params must be an object"));
    }
    if starts_run(method) && carries_capture(params) {
        return Err(codes::relay_denied("capture is not available in windows"));
    }
    if USER_ACTIVATION_METHODS.contains(&method) && !user_activated {
        return Err(codes::activation_required());
    }
    Ok(capability)
}

fn is_token(value: &str, brackets: bool) -> bool {
    !value.is_empty()
        && value.chars().count() <= CODE_MAX_CHARS
        && value.chars().all(|c| {
            c.is_ascii_alphanumeric()
                || matches!(c, '_' | '.' | '-')
                || (brackets && matches!(c, '[' | ']'))
        })
}

/// 错误码：只许字母数字和 `_ . -`。
fn is_code_like(value: &str) -> bool {
    is_token(value, false)
}

/// `details` 的值另许方括号（如 `field = summon.skills[3]`），
/// 与前端 `AGENT_LITE_DETAIL_CODE_PATTERN` 一致。
fn is_detail_like(value: &str) -> bool {
    is_token(value, true)
}

fn sanitize_details(details: Option<BTreeMap<String, String>>) -> Option<BTreeMap<String, String>> {
    let kept: BTreeMap<String, String> = details?
        .into_iter()
        .filter(|(key, value)| DETAIL_KEYS.contains(&key.as_str()) && is_detail_like(value))
        .collect();
    (!kept.is_empty()).then_some(kept)
}

/// 主窗口的结论回窗口前再收一遍：错误码须是代码式字符串，`details` 只留三个字段。
pub(crate) fn sanitize_outcome(outcome: PluginWindowRelayOutcome) -> PluginWindowRelayOutcome {
    if outcome.ok {
        return PluginWindowRelayOutcome {
            ok: true,
            result: Some(outcome.result.unwrap_or(serde_json::Value::Null)),
            error: None,
        };
    }
    let error = match outcome.error.filter(|error| is_code_like(&error.code)) {
        Some(error) => PluginWindowRelayError {
            details: sanitize_details(error.details),
            ..error
        },
        None => {
            let fallback = codes::relay_invalid("malformed relay error");
            PluginWindowRelayError {
                code: fallback.code,
                message: fallback.message,
                retryable: false,
                details: None,
            }
        }
    };
    PluginWindowRelayOutcome {
        ok: false,
        result: None,
        error: Some(error),
    }
}

/// 一个可接收中继事件的插件窗口。
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct RelayWindow {
    pub label: String,
    pub instance_id: String,
}

/// 事件投递目标。`has_grant(instance_id, capabilities)`：该窗口会话持有其中任一项。
///
/// - `agent.lite.run`：只投给那一个实例，且它仍持有 `agent.lite`（契约第 20 条）；
/// - `account.changed`：投给持有任一 `account.*` 的全部窗口。
pub(crate) fn plan_event_targets(
    event: &str,
    instance_id: Option<&str>,
    windows: &[RelayWindow],
    has_grant: impl Fn(&str, &[&str]) -> bool,
) -> Result<Vec<RelayWindow>, SerializableError> {
    let required: &[&str] = match (event, instance_id) {
        (wire_events::AGENT_LITE_RUN, Some(_)) => &[PERMISSION_AGENT_LITE],
        (wire_events::ACCOUNT_CHANGED, None) => ACCOUNT_CAPABILITIES,
        (wire_events::AGENT_LITE_RUN | wire_events::ACCOUNT_CHANGED, _) => {
            return Err(codes::relay_invalid("instance_id"));
        }
        _ => return Err(codes::relay_invalid("event")),
    };
    Ok(windows
        .iter()
        .filter(|window| instance_id.is_none_or(|id| window.instance_id == id))
        .filter(|window| has_grant(&window.instance_id, required))
        .cloned()
        .collect())
}
