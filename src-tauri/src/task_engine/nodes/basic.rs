//! 不含子图的原生节点。

use std::time::Duration;

use serde_json::Value;

use super::mismatch;
use crate::commands::task_storage::types::{AggregatorStrategy, StartFieldDefault, TaskNode};
use crate::task_engine::condition::clauses_match;
use crate::task_engine::constants::{
    ports, ACTIVE_PORTS_KEY, AGGREGATOR_JOIN_SEPARATOR, LOG_LEVEL_INFO,
};
use crate::task_engine::registry::{NodeCall, NodeError, NodeFuture, Outputs};
use crate::task_engine::template::{js_number_value, resolve_string, stringify};
use crate::task_engine::text::{keys, params, RunText};

fn single(port: &str, value: Value) -> Outputs {
    let mut out = Outputs::new();
    out.insert(port.to_string(), value);
    out
}

fn default_value(default: &StartFieldDefault) -> Option<Value> {
    match default {
        StartFieldDefault::Text(text) => Some(Value::String(text.clone())),
        StartFieldDefault::Number(n) => Some(js_number_value(*n)),
        StartFieldDefault::Boolean(b) => Some(Value::Bool(*b)),
        StartFieldDefault::Null => None,
    }
}

/// start：`{...起始输入, trigger: true}`，每个字段取起始输入 ?? 缺省值 ?? 空串。
pub(super) fn start(call: NodeCall<'_>) -> NodeFuture<'_> {
    Box::pin(async move {
        let TaskNode::Start { config, .. } = call.node else {
            return Err(mismatch(&call));
        };
        let mut out = call.start_inputs.clone();
        out.insert(ports::TRIGGER.to_string(), Value::Bool(true));
        for field in &config.fields {
            let value = call
                .start_inputs
                .get(&field.id)
                .filter(|v| !v.is_null())
                .cloned()
                .or_else(|| default_value(&field.default_value))
                .unwrap_or_else(|| Value::String(String::new()));
            out.insert(field.id.clone(), value);
        }
        Ok(out)
    })
}

/// end：`{result: inputs.result ?? inputs}`。
pub(super) fn end(call: NodeCall<'_>) -> NodeFuture<'_> {
    Box::pin(async move {
        let result = match call.inputs.get(ports::RESULT) {
            Some(value) if !value.is_null() => value.clone(),
            _ => Value::Object(call.inputs.clone()),
        };
        Ok(single(ports::RESULT, result))
    })
}

/// 按 UTF-16 码元截断（同 JS `slice`；不拆代理对，宁短一位）。
pub(super) fn truncate_utf16(text: String, max: usize) -> String {
    let mut units = 0;
    for (index, c) in text.char_indices() {
        units += c.len_utf16();
        if units > max {
            return text[..index].to_string();
        }
    }
    text
}

/// text_input：解析变量引用，`maxLength` > 0 时截断。
pub(super) fn text_input(call: NodeCall<'_>) -> NodeFuture<'_> {
    Box::pin(async move {
        let TaskNode::TextInput { config, .. } = call.node else {
            return Err(mismatch(&call));
        };
        let mut text = resolve_string(&config.content, call.outputs).map_err(NodeError::Failed)?;
        if let Some(max) = config.max_length.filter(|max| *max > 0) {
            text = truncate_utf16(text, usize::try_from(max).unwrap_or(usize::MAX));
        }
        Ok(single(ports::TEXT, Value::String(text)))
    })
}

/// delay：等 `delaySecs` 秒后原样透传输入（取消由运行策略打断）。
pub(super) fn delay(call: NodeCall<'_>) -> NodeFuture<'_> {
    Box::pin(async move {
        let TaskNode::Delay { config, .. } = call.node else {
            return Err(mismatch(&call));
        };
        tokio::time::sleep(Duration::from_secs(u64::from(config.delay_secs))).await;
        Ok(call.inputs.clone())
    })
}

/// template：解析变量引用，输出 `{text}`。
pub(super) fn template(call: NodeCall<'_>) -> NodeFuture<'_> {
    Box::pin(async move {
        let TaskNode::Template { config, .. } = call.node else {
            return Err(mismatch(&call));
        };
        let text = resolve_string(&config.template, call.outputs).map_err(NodeError::Failed)?;
        Ok(single(ports::TEXT, Value::String(text)))
    })
}

/// variable_aggregator：`inputs` 入口的若干值按策略合成一个 `output`。
pub(super) fn variable_aggregator(call: NodeCall<'_>) -> NodeFuture<'_> {
    Box::pin(async move {
        let TaskNode::VariableAggregator { config, .. } = call.node else {
            return Err(mismatch(&call));
        };
        let values = match call.inputs.get(ports::INPUTS) {
            Some(Value::Array(items)) => items.clone(),
            Some(value) => vec![value.clone()],
            None => Vec::new(),
        };
        let output = match config.strategy {
            AggregatorStrategy::List => Value::Array(values),
            AggregatorStrategy::Join => {
                let separator = config
                    .separator
                    .as_deref()
                    .unwrap_or(AGGREGATOR_JOIN_SEPARATOR);
                let parts: Vec<String> = values.iter().map(|v| stringify(Some(v))).collect();
                Value::String(parts.join(separator))
            }
            AggregatorStrategy::First => values
                .into_iter()
                .find(|v| !v.is_null())
                .unwrap_or(Value::Null),
        };
        Ok(single(ports::OUTPUT, output))
    })
}

/// condition：按条件组选 `true` / `false` 出口，`data` 从选中的出口透传。
pub(super) fn condition(call: NodeCall<'_>) -> NodeFuture<'_> {
    Box::pin(async move {
        let TaskNode::Condition { config, .. } = call.node else {
            return Err(mismatch(&call));
        };
        let data = call.inputs.get(ports::DATA);
        let matched = clauses_match(
            config.logical_operator,
            &config.conditions,
            data,
            call.outputs,
        )
        .map_err(NodeError::Failed)?;
        let port = if matched {
            ports::BRANCH_TRUE
        } else {
            ports::BRANCH_FALSE
        };
        call.log(
            LOG_LEVEL_INFO,
            &RunText::new(keys::CONDITION_RESULT).with(params::PORT, port),
        );
        let mut out = Outputs::new();
        if let Some(data) = data {
            out.insert(port.to_string(), data.clone());
        }
        let active = Value::Array(vec![Value::String(port.to_string())]);
        out.insert(ACTIVE_PORTS_KEY.to_string(), active);
        Ok(out)
    })
}
