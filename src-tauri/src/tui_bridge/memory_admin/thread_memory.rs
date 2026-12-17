//! `thread_memory.list / update / delete`：一条对话的会话级记忆，本体 `memory_core`（同图形版「本对话记忆」面板）。
//! 写成后由 core 发 `thread_memory_changed`，桥的转发再广播给终端（见 [`super::spawn_forwarder`]）。

use serde_json::{json, Value};

use super::{host, raw_str, ready, required_i64};
use crate::memory_core;
use crate::tui_bridge::manage::{require_confirm, to_json, write_guard};
use crate::tui_bridge::protocol::{required_str, BridgeError, BridgeResult};
use crate::tui_bridge::threads::validate_thread_id;

const OP_UPDATE: &str = "tui_thread_memory_update";
const OP_DELETE: &str = "tui_thread_memory_delete";
const PARAM_THREAD_ID: &str = "thread_id";
const PARAM_ID: &str = "id";
const PARAM_EXPECTED_REVISION: &str = "expected_revision";
const PARAM_TEXT: &str = "text";

fn thread_id(params: &Value) -> Result<String, BridgeError> {
    Ok(validate_thread_id(required_str(params, PARAM_THREAD_ID)?)?.to_owned())
}

pub(super) async fn list(params: &Value) -> BridgeResult {
    let thread_id = thread_id(params)?;
    let items = memory_core::thread_list(host()?, thread_id).await?;
    Ok(json!({ "items": to_json(&items) }))
}

pub(super) async fn update(params: &Value) -> BridgeResult {
    let thread_id = thread_id(params)?;
    let id = required_str(params, PARAM_ID)?.to_owned();
    let expected_revision = required_i64(params, PARAM_EXPECTED_REVISION)?;
    let text = raw_str(params, PARAM_TEXT)?.to_owned();
    let ctx = host()?;
    let _guard = write_guard(ready(ctx)?, OP_UPDATE).await?;
    let entry = memory_core::thread_update(ctx, thread_id, id, expected_revision, text).await?;
    Ok(to_json(&entry))
}

pub(super) async fn delete(params: &Value) -> BridgeResult {
    let thread_id = thread_id(params)?;
    let id = required_str(params, PARAM_ID)?.to_owned();
    let expected_revision = required_i64(params, PARAM_EXPECTED_REVISION)?;
    require_confirm(params)?;
    let ctx = host()?;
    let _guard = write_guard(ready(ctx)?, OP_DELETE).await?;
    let entry = memory_core::thread_delete(ctx, thread_id, id, expected_revision).await?;
    Ok(to_json(&entry))
}
