//! Q-554b 记忆维护调用前读的「单模型生效视图」（只在 Me 构建）：MH 核心节 §3.5
//! `GET /v1/config/effective/models/{model_id}`，从同一个生效快照一次读出版本号、模型、供应商、单价、
//! 启用中的 Key 引用，以及一次非流式调用最多发多少个上游请求（`max_upstream_attempts`）。
//!
//! 记忆框架把 `max_upstream_attempts` 原样放进 flow-llm 请求；为 `None` 时不要发调用（组件也会以
//! `UPSTREAM_ATTEMPTS_UNBOUNDED` 拒发）。`key_refs` 只是引用名，没有顺序含义，也不带密钥原文。
//! 模型不存在（404 `MODEL_CONFIG_NOT_FOUND`）回 `Ok(None)`；别的失败（含不认这条路由的旧包）回 `Err`。只读。

use serde_json::Value;

use super::channel::ChannelError;
use super::config_proxy;
use super::memory_revision::valid_revision;
use super::types::MeCoreConfigRequest;

const VIEW_ROUTE_PREFIX: &str = "/v1/config/effective/models/";
const METHOD_GET: &str = "GET";
/// 视图不带界面文字，语言随便给一个固定值。
const LOCALE: &str = "en-US";
const HTTP_NOT_FOUND: u16 = 404;
const CODE_MODEL_NOT_FOUND: &str = "MODEL_CONFIG_NOT_FOUND";

const ERR_QUERY_FAILED: &str = "ME_MEMORY_MODEL_QUERY_FAILED";
const ERR_BAD_REPLY: &str = "ME_MEMORY_MODEL_BAD_REPLY";

#[derive(Debug, Clone, PartialEq)]
pub(crate) struct MemoryModelSnapshot {
    /// 这个视图所在快照的配置版本，`sha256:` 加 64 位小写十六进制。
    pub active_revision: String,
    pub model_id: String,
    pub provider_model_name: Option<String>,
    pub display_name: String,
    /// 与公共模型列表里该模型的同名字段同形，原样给出。
    pub capabilities: Value,
    /// 只是声明值：网关拿它压 max_tokens，不会因为输入超长在发送前拒绝。
    pub context_window: Option<u64>,
    /// 执行的输出上限（含思考）；实际发出的 max_tokens 不超过它。
    pub effective_max_output_tokens: Option<u64>,
    /// 一次非流式调用最多发出的上游 HTTP 请求数；`None` = 算不出，不要发调用。
    pub max_upstream_attempts: Option<u32>,
    /// 供应商四项：模型引用的供应商在快照里不存在时都是 `None`（这时调用也发不出去）。
    pub provider_id: Option<String>,
    pub provider_type: Option<String>,
    pub effective_base_url: Option<String>,
    pub effective_origin: Option<String>,
    /// 与 config.yaml 里该模型的 pricing 同形；没配是 `None`。
    pub pricing: Option<Value>,
    /// 启用中的 Key 引用；顺序没有含义（实际先用哪把受冷却影响，不在快照里）。
    pub key_refs: Vec<String>,
}

fn view_route(model_id: &str) -> String {
    format!("{VIEW_ROUTE_PREFIX}{}", urlencoding::encode(model_id))
}

/// 读一次模型的生效视图。模型不存在回 `Ok(None)`；组件没就绪、查询被拒、旧包没有这条路由或回包不认得时回 `Err`。
pub(crate) async fn memory_model_snapshot(
    model_id: &str,
) -> Result<Option<MemoryModelSnapshot>, ChannelError> {
    let request = MeCoreConfigRequest {
        method: METHOD_GET.to_owned(),
        path: view_route(model_id),
        query: None,
        body: None,
    };
    let reply = config_proxy::forward(&request, LOCALE).await?;
    if reply.status == HTTP_NOT_FOUND
        && reply.body.get("error_code").and_then(Value::as_str) == Some(CODE_MODEL_NOT_FOUND)
    {
        return Ok(None);
    }
    if !(200..300).contains(&reply.status) {
        return Err(ChannelError::new(
            ERR_QUERY_FAILED,
            format!("effective model view failed with HTTP {}", reply.status),
        ));
    }
    parse_view(&reply.body, model_id).map(Some).ok_or_else(|| {
        ChannelError::new(
            ERR_BAD_REPLY,
            "effective model view returned an unexpected body",
        )
    })
}

fn opt_str(value: Option<&Value>) -> Option<Option<String>> {
    match value {
        None | Some(Value::Null) => Some(None),
        Some(Value::String(text)) => Some(Some(text.clone())),
        Some(_) => None,
    }
}

fn opt_u64(value: Option<&Value>) -> Option<Option<u64>> {
    match value {
        None | Some(Value::Null) => Some(None),
        Some(number) => number.as_u64().filter(|n| *n > 0).map(Some),
    }
}

pub(super) fn parse_view(body: &Value, model_id: &str) -> Option<MemoryModelSnapshot> {
    let active = body.get("active_revision")?.as_str()?;
    if !valid_revision(active) {
        return None;
    }
    let model = body.get("model")?.as_object()?;
    let id = model.get("id")?.as_str()?;
    if id != model_id {
        return None;
    }
    let attempts = match opt_u64(model.get("max_upstream_attempts"))? {
        None => None,
        Some(n) => Some(u32::try_from(n).ok()?),
    };
    let provider = match body.get("provider") {
        None | Some(Value::Null) => None,
        Some(Value::Object(provider)) => Some(provider),
        Some(_) => return None,
    };
    let provider_field = |name: &str| opt_str(provider.and_then(|p| p.get(name)));
    let pricing = match body.get("pricing") {
        None | Some(Value::Null) => None,
        Some(value @ Value::Object(_)) => Some(value.clone()),
        Some(_) => return None,
    };
    let key_refs = body
        .get("key_refs")?
        .as_array()?
        .iter()
        .map(|item| item.get("key_ref")?.as_str().map(str::to_owned))
        .collect::<Option<Vec<_>>>()?;
    Some(MemoryModelSnapshot {
        active_revision: active.to_owned(),
        model_id: id.to_owned(),
        provider_model_name: opt_str(model.get("provider_model_name"))?,
        display_name: model.get("display_name")?.as_str()?.to_owned(),
        capabilities: model.get("capabilities").cloned().unwrap_or(Value::Null),
        context_window: opt_u64(model.get("context_window"))?,
        effective_max_output_tokens: opt_u64(model.get("effective_max_output_tokens"))?,
        max_upstream_attempts: attempts,
        provider_id: provider_field("id")?,
        provider_type: provider_field("type")?,
        effective_base_url: provider_field("effective_base_url")?,
        effective_origin: provider_field("effective_origin")?,
        pricing,
        key_refs,
    })
}

#[cfg(test)]
#[path = "memory_model_tests.rs"]
mod tests;
