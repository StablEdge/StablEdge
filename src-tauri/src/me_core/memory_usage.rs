//! Q-554 记忆维护的用量对账（只在 Me 构建）：按宿主生成的调用编号拉回本地核心记下的用量行。
//!
//! 记忆维护调用经 sidecar 的 `call_context` 把 `extra.caller`（调用编号）记成用量行的
//! `conversation_id`，用途是 `memory_maintenance`；这里按这两个条件把所有页拉完。只读：不发推理请求、
//! 不判断能不能结算，结算规则归记忆框架。
//!
//! - 唯一结算引用是行 `id`；`request_id` 会重复（同一服务商换 Key 时多行），不用。
//! - `usage` 是核心归一化后的列，不是上游原始用量。
//! - `pages_complete` 只说明查完了且每行都认得，不说明调用已经结束，更不说明没被受理。

use std::collections::{BTreeMap, HashSet};

use serde_json::Value;

use super::channel::ChannelError;
use super::config_proxy;
use super::types::MeCoreConfigRequest;

pub(crate) const PURPOSE_MEMORY_MAINTENANCE: &str = "memory_maintenance";
/// 调用编号上限：本地核心用量查询 `conversation_id` 参数的长度上限。
pub(crate) const MAX_CALL_ID_BYTES: usize = 128;

const RECORDS_ROUTE: &str = "/v1/usage/records";
const METHOD_GET: &str = "GET";
const PAGE_LIMIT: &str = "1000";
/// 一次调用正常只有一两行（换 Key 重试才多），翻到这么多页还没完就当查不全。
const MAX_PAGES: usize = 5;
const QUERY_CALLER: &str = "conversation_id";
const QUERY_PURPOSE: &str = "purpose";
const QUERY_LIMIT: &str = "limit";
const QUERY_CURSOR: &str = "cursor";
const OUTCOME_SUCCESS: &str = "success";
const PRICING_PRICED: &str = "priced";
/// 用量查询不带界面文字，语言随便给一个固定值。
const LOCALE: &str = "en-US";
const CALL_ID_EXTRA_BYTES: &[u8] = b"._:-";

const ERR_BAD_CALL_ID: &str = "ME_MEMORY_USAGE_BAD_CALL_ID";
const ERR_QUERY_FAILED: &str = "ME_MEMORY_USAGE_QUERY_FAILED";
const ERR_BAD_REPLY: &str = "ME_MEMORY_USAGE_BAD_REPLY";

/// 核心归一化后的用量列；缺的列（老行）按 0。
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub(crate) struct MemoryUsageTokens {
    pub input: u64,
    pub output: u64,
    pub reasoning: u64,
    pub cache_creation: u64,
    pub cache_read: u64,
    pub total: u64,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct MemoryUsageRow {
    /// 核心的行 id，唯一结算引用。
    pub id: String,
    /// 用量行的 `conversation_id`，记忆维护时就是调用编号。
    pub caller: String,
    pub purpose: String,
    /// 请求时的模型（`model_id`），即固定去向。
    pub destination: String,
    pub provider_id: Option<String>,
    pub success: bool,
    pub partial: bool,
    pub error_code: Option<String>,
    pub priced: bool,
    /// 十进制字符串，原样给出，不按浮点换算。
    pub amount: Option<String>,
    pub currency: Option<String>,
    pub usage: MemoryUsageTokens,
    pub created_at: String,
    /// 写这行时生效的配置版本（Q-554b）；调用带了期望版本时就是钉住的那一版。老行为 `None`。
    pub config_revision: Option<String>,
    /// 写这行时这次调用已经发出的上游请求数（含重试、换 Key）。老行和任务行为 `None`。
    pub upstream_attempts: Option<u32>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub(crate) struct MemoryCallUsage {
    pub rows: Vec<MemoryUsageRow>,
    /// 所有页都查完（没有下一页）且每一行都认得、都属于这次调用。
    pub pages_complete: bool,
}

/// 调用编号：1～128 字节，只许 `[A-Za-z0-9._:-]`（和 sidecar `MEMORY_CALLER_PATTERN` 一致）。
pub(crate) fn valid_call_id(call_id: &str) -> bool {
    (1..=MAX_CALL_ID_BYTES).contains(&call_id.len())
        && call_id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || CALL_ID_EXTRA_BYTES.contains(&b))
}

/// 拉回这次记忆维护调用的全部用量行。组件没就绪、查询被拒或回包不认得时回 `Err`（当作没查成）。
pub(crate) async fn memory_call_usage(call_id: &str) -> Result<MemoryCallUsage, ChannelError> {
    if !valid_call_id(call_id) {
        return Err(ChannelError::new(
            ERR_BAD_CALL_ID,
            "call id is not a valid usage reference",
        ));
    }
    let mut collector = Collector::new(call_id);
    let mut cursor: Option<String> = None;
    for _ in 0..MAX_PAGES {
        let body = fetch_page(call_id, cursor.as_deref()).await?;
        cursor = collector.take_page(&body)?;
        if cursor.is_none() {
            return Ok(collector.finish(true));
        }
    }
    Ok(collector.finish(false))
}

async fn fetch_page(call_id: &str, cursor: Option<&str>) -> Result<Value, ChannelError> {
    let mut query = BTreeMap::from([
        (QUERY_CALLER.to_owned(), call_id.to_owned()),
        (
            QUERY_PURPOSE.to_owned(),
            PURPOSE_MEMORY_MAINTENANCE.to_owned(),
        ),
        (QUERY_LIMIT.to_owned(), PAGE_LIMIT.to_owned()),
    ]);
    if let Some(cursor) = cursor {
        query.insert(QUERY_CURSOR.to_owned(), cursor.to_owned());
    }
    let request = MeCoreConfigRequest {
        method: METHOD_GET.to_owned(),
        path: RECORDS_ROUTE.to_owned(),
        query: Some(query),
        body: None,
    };
    let reply = config_proxy::forward(&request, LOCALE).await?;
    if !(200..300).contains(&reply.status) {
        return Err(ChannelError::new(
            ERR_QUERY_FAILED,
            format!("usage query failed with HTTP {}", reply.status),
        ));
    }
    Ok(reply.body)
}

/// 逐页收行：认不得的行、别的调用的行、重复的行都不收，并记下「不完整」。
pub(super) struct Collector<'a> {
    call_id: &'a str,
    seen: HashSet<String>,
    rows: Vec<MemoryUsageRow>,
    clean: bool,
}

impl<'a> Collector<'a> {
    pub(super) fn new(call_id: &'a str) -> Self {
        Self {
            call_id,
            seen: HashSet::new(),
            rows: Vec::new(),
            clean: true,
        }
    }

    /// 收一页 `{items, next_cursor}`，回下一页的游标。
    pub(super) fn take_page(&mut self, body: &Value) -> Result<Option<String>, ChannelError> {
        let bad = || ChannelError::new(ERR_BAD_REPLY, "usage query returned an unexpected body");
        let items = body
            .get("items")
            .and_then(Value::as_array)
            .ok_or_else(bad)?;
        let next = match body.get("next_cursor") {
            None | Some(Value::Null) => None,
            Some(Value::String(cursor)) if !cursor.is_empty() => Some(cursor.clone()),
            Some(_) => return Err(bad()),
        };
        for item in items {
            match parse_row(item) {
                Some(row) if self.belongs(&row) && self.seen.insert(row.id.clone()) => {
                    self.rows.push(row);
                }
                _ => self.clean = false,
            }
        }
        Ok(next)
    }

    fn belongs(&self, row: &MemoryUsageRow) -> bool {
        row.caller == self.call_id && row.purpose == PURPOSE_MEMORY_MAINTENANCE
    }

    pub(super) fn finish(self, all_pages: bool) -> MemoryCallUsage {
        MemoryCallUsage {
            rows: self.rows,
            pages_complete: all_pages && self.clean,
        }
    }
}

fn text(item: &Value, key: &str) -> Option<String> {
    item.get(key)
        .and_then(Value::as_str)
        .filter(|value| !value.is_empty())
        .map(str::to_owned)
}

/// 可空的文本列：没有或 null 为 `None`；不是字符串就认不得（回 `Err`）。
fn optional_text(item: &Value, key: &str) -> Result<Option<String>, ()> {
    match item.get(key) {
        None | Some(Value::Null) => Ok(None),
        Some(Value::String(value)) if value.is_empty() => Ok(None),
        Some(Value::String(value)) => Ok(Some(value.clone())),
        Some(_) => Err(()),
    }
}

/// 可空的计数列：没有或 null 为 `None`；负数、小数、超出 u32 或不是数字就认不得。
fn optional_count(item: &Value, key: &str) -> Result<Option<u32>, ()> {
    match item.get(key) {
        None | Some(Value::Null) => Ok(None),
        Some(value) => value
            .as_u64()
            .and_then(|n| u32::try_from(n).ok())
            .map(Some)
            .ok_or(()),
    }
}

/// 用量列：没有或 null 按 0；负数、小数、不是数字就认不得。
fn tokens(item: &Value, key: &str) -> Result<u64, ()> {
    match item.get(key) {
        None | Some(Value::Null) => Ok(0),
        Some(value) => value.as_u64().ok_or(()),
    }
}

pub(super) fn parse_row(item: &Value) -> Option<MemoryUsageRow> {
    let usage = MemoryUsageTokens {
        input: tokens(item, "input_tokens").ok()?,
        output: tokens(item, "output_tokens").ok()?,
        reasoning: tokens(item, "reasoning_tokens").ok()?,
        cache_creation: tokens(item, "cache_creation_input_tokens").ok()?,
        cache_read: tokens(item, "cache_read_input_tokens").ok()?,
        total: tokens(item, "total_tokens").ok()?,
    };
    let partial = match item.get("partial") {
        None | Some(Value::Null) => false,
        Some(value) => value.as_bool()?,
    };
    Some(MemoryUsageRow {
        id: text(item, "id")?,
        caller: text(item, "conversation_id")?,
        purpose: text(item, "purpose")?,
        destination: text(item, "model_id")?,
        provider_id: optional_text(item, "provider_id").ok()?,
        success: text(item, "outcome")? == OUTCOME_SUCCESS,
        partial,
        error_code: optional_text(item, "error_code").ok()?,
        priced: text(item, "pricing_status")? == PRICING_PRICED,
        amount: optional_text(item, "amount").ok()?,
        currency: optional_text(item, "currency").ok()?,
        usage,
        created_at: text(item, "created_at")?,
        config_revision: optional_text(item, "config_revision").ok()?,
        upstream_attempts: optional_count(item, "upstream_attempts").ok()?,
    })
}

#[cfg(test)]
#[path = "memory_usage_tests.rs"]
mod tests;
