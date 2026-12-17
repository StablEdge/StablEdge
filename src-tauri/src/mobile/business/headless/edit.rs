//! `message.edit`（bridgeSend.ts `handleEdit`）：与桌面点用户气泡编辑后发送相同——从这条消息起截断，
//! 用新正文重跑。校验顺序照图形版：正文 → 对话 → 消息 → 是不是自己发的 → 在不在答 → 模型 / 档位 /
//! 模式 → 原附件 → 新附件 → 拼正文。
//!
//! 截断照 planActions.ts `branchAndResend`（备份、缓存边界、截断写库），主体在
//! `commands::storage::thread_branch_host`；模型不可用时图形版不截断、直接按新消息发，这里同样。
//! 发出走 `send::start`（与 `message.send` 同一条宿主入口）。
use serde_json::{json, Value};

use super::ack::{self, code, fail, internal, Ack, Fail};
use super::attach::{self, remember_sizes};
use super::compose::{self, Parsed, MAX_SEND_CHARS};
use super::extras::catalog_item;
use super::{inputs, send, setting};
use crate::commands::storage::{thread_branch_host, thread_manage};
use crate::tui_bridge::host_api::{self, Catalog};

const SEG_USER: &str = "user";
const MSG_TEXT: &str = "text is empty or too long";
const MSG_MISSING: &str = "message not found";
const MSG_NOT_OWN: &str = "only your own messages can be edited";
const MSG_BUSY: &str = "conversation is still answering";

/// bridgeSend.ts `handleEdit` 的第一道：没字也没附件、或超长都不行。
pub(super) fn text_ok(text: &str, has_files: bool) -> bool {
    (!text.is_empty() || has_files) && compose::utf16_len(text) <= MAX_SEND_CHARS
}

/// bridgeSend.ts `findSegment`：按段 id 找。
pub(super) fn find_message<'a>(segments: &'a [Value], message_id: &str) -> Option<&'a Value> {
    segments
        .iter()
        .find(|segment| ack::str_of(segment, "id") == message_id)
}

fn truthy(value: Option<&Value>) -> bool {
    match value {
        None | Some(Value::Null) | Some(Value::Bool(false)) => false,
        Some(Value::String(text)) => !text.is_empty(),
        Some(Value::Number(number)) => number.as_f64().is_some_and(|n| n != 0.0),
        Some(_) => true,
    }
}

/// bridgeSend.ts `isOwnMessage`：用户段，且不是系统轮、不是来信。
pub(super) fn is_own(segment: &Value) -> bool {
    let metadata = segment.get("metadata");
    ack::str_of(segment, "segType") == SEG_USER
        && !truthy(metadata.and_then(|meta| meta.get("systemOrigin")))
        && !truthy(metadata.and_then(|meta| meta.get("peerMessages")))
}

/// modelCatalog.ts `isAuthorizedModelKey`：目录里有（宿主目录本就不含 `auto`）。
pub(super) fn model_authorized(catalog: &Catalog, key: Option<&str>) -> bool {
    let key = key.map(str::trim).unwrap_or_default();
    !key.is_empty() && catalog_item(catalog, key).is_some()
}

/// 编辑没有引用、没有去重号（同 `composeContent(text, "", …)`）。
pub(super) fn parsed_of(text: String, has_files: bool) -> Parsed {
    Parsed {
        text,
        client_id: String::new(),
        quote: String::new(),
        quotes: 0,
        has_files,
    }
}

/// 截断用的模型：对话记下的（没记过按目录第一个，同 `resolveThreadModelKey` 回落默认模型）。
async fn effective_model(catalog: &Catalog, thread_id: &str) -> Option<String> {
    let recorded = host_api::thread_model(thread_id)
        .await
        .ok()
        .and_then(|(model, _)| model);
    recorded.or_else(|| catalog.keys.first().cloned())
}

/// `message.edit {conversation_id, message_id, text, attachments?, skills?, model_key?, effort?, mode?}`。
pub(super) async fn edit(body: &Value) -> Ack {
    let thread_id = ack::str_of(body, "conversation_id").to_owned();
    let message_id = ack::str_of(body, "message_id");
    let text = ack::str_of(body, "text").trim().to_owned();
    let has_files = body
        .get("attachments")
        .and_then(Value::as_array)
        .is_some_and(|list| !list.is_empty());
    if !text_ok(&text, has_files) {
        return fail(code::BAD_REQUEST, MSG_TEXT);
    }
    let mut core = super::core().await;
    if inputs::thread(&mut core, &thread_id).await.is_none() {
        return fail(code::NOT_FOUND, "");
    }
    let state = crate::host::app_state();
    let segments = thread_manage::load_segments(state, &thread_id)
        .await
        .map_err(|error| Fail::new(code::INTERNAL, error.message))?;
    let Some(segment) = find_message(&segments, message_id) else {
        return fail(code::NOT_FOUND, MSG_MISSING);
    };
    if !is_own(segment) {
        return fail(code::BAD_REQUEST, MSG_NOT_OWN);
    }
    if inputs::busy(&thread_id).await {
        return fail(code::BUSY, MSG_BUSY);
    }
    let setting = setting::parse(&mut core, body, Some(&thread_id)).await?;
    let catalog = core.caches.catalog().await;
    let plugins = core.plugins.get(&thread_id).cloned().unwrap_or_default();
    drop(core);
    let turn_id = ack::str_of(segment, "turnId").to_owned();
    let kept = attach::kept_files(ack::str_of(segment, "content"));
    let sent = async {
        setting::apply(&thread_id, &setting).await?;
        let parsed = parsed_of(text, has_files);
        let mut built = attach::build_keeping(&thread_id, body, &parsed, kept).await?;
        if built.turn.text.is_empty() {
            return Err(Fail::new(code::BAD_REQUEST, MSG_TEXT));
        }
        built.turn.mode = setting.tui_mode();
        built.turn.plugins = plugins;
        let model = effective_model(&catalog, &thread_id).await;
        if model_authorized(&catalog, model.as_deref()) {
            branch(&thread_id, &turn_id).await?;
        }
        send::start(built.turn).await?;
        Ok::<_, Fail>(built.sizes)
    }
    .await;
    let mut core = super::core().await;
    core.caches.invalidate(Some(&thread_id));
    core.dirty = true;
    super::kick();
    let sizes = sent?;
    remember_sizes(&mut core, sizes);
    core.watch(&thread_id);
    Ok(json!({ "conversation_id": thread_id }))
}

/// 截断；没截成（写库出错，或这条用户段已不在）都回 `rejected`（图形版此时 `sendTurn` 落空回 `REJECTED`）。
/// 图形版截断前先停掉这条对话的流（`confirmThreadCancellation`）；手机改发在答时已被拒，这里截断前再核
/// 一次，期间又跑起来了就按在答拒绝、不截断（不在跑着的一轮底下删历史）。
async fn branch(thread_id: &str, turn_id: &str) -> Result<(), Fail> {
    if inputs::busy(thread_id).await {
        return Err(Fail::new(code::BUSY, MSG_BUSY));
    }
    let state = crate::host::app_state();
    match thread_branch_host::branch_from(state, thread_id, turn_id).await {
        Ok(true) => Ok(()),
        Ok(false) => Err(Fail::new(code::REJECTED, "").internal(internal::BRANCH_FAILED)),
        Err(error) => {
            tracing::warn!(code = %error.code, "mobile edit: history not truncated");
            Err(Fail::new(code::REJECTED, "").internal(internal::BRANCH_FAILED))
        }
    }
}

#[cfg(test)]
#[path = "edit_tests.rs"]
mod tests;
