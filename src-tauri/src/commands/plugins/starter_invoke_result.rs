//! `plugin_starter_card_invoke` 调 Worker 之后的收尾：Worker 错误映射成示例卡错误码，
//! 返回值解析成 `opens` / `insert`（二者互斥）。

use crate::commands::error::{CommandResult, SerializableError};
use crate::global_worker::codes::{PLUGIN_WORKER_TIMEOUT, PLUGIN_WORKER_UNRESPONSIVE};
use crate::plugin::chat_chip::request::declared_insert;
use crate::plugin::manifest::PluginContributions;
use crate::plugin::registry::PluginRecord;
use crate::plugin::starter::request::declared_opens;
use crate::plugin::starter::view::PluginStarterInvokeResult;
use crate::plugin_worker::lifecycle_notify::bare_error_code;

const STARTER_INVOKE_TIMEOUT: &str = "PLUGIN_STARTER_INVOKE_TIMEOUT";
const STARTER_INVOKE_FAILED: &str = "PLUGIN_STARTER_INVOKE_FAILED";

pub(super) fn invoke_error(error: String) -> SerializableError {
    let timed_out = matches!(
        bare_error_code(&error).as_deref(),
        Some(PLUGIN_WORKER_TIMEOUT | PLUGIN_WORKER_UNRESPONSIVE)
    );
    let code = if timed_out {
        STARTER_INVOKE_TIMEOUT
    } else {
        STARTER_INVOKE_FAILED
    };
    SerializableError::new(code, format!("starter invoke failed: {error}"))
}

/// invoke 卡的 Worker 返回值：`opens` 与 `insert` 二选一；`insert` 不合规或两者都给都算失败。
pub(super) fn invoke_result(
    record: &PluginRecord,
    contributions: &PluginContributions,
    result_json: &str,
) -> CommandResult<PluginStarterInvokeResult> {
    let value: serde_json::Value = serde_json::from_str(result_json).unwrap_or_default();
    let insert = declared_insert(&record.manifest, &value).map_err(invoke_error)?;
    let opens = declared_opens(contributions, result_json);
    if insert.is_some() && value.get("opens").is_some() {
        return Err(invoke_error("opens and insert are exclusive".to_owned()));
    }
    Ok(PluginStarterInvokeResult {
        opens,
        send_prompt: None,
        insert,
    })
}
