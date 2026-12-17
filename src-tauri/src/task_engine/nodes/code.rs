//! code：经宿主 [`code_run`] 执行片段（同 `flow/nodes/runners/code.ts`：Python 走 code-worker，
//! JavaScript 走随包 node；输入是 `input ?? inputs`，输出 `{output}`）。
//!
//! 片段超时（`CODE_RUN_TIMEOUT`）同图形版记成节点失败，不是节点超时；取消即丢弃 future，进程树随之结束。

use serde_json::Value;

use super::{mismatch, outputs};
use crate::commands::task_storage::types::{CodeLanguage, TaskNode};
use crate::security::code_run::{self, LANGUAGE_JAVASCRIPT, LANGUAGE_PYTHON};
use crate::task_engine::constants::ports;
use crate::task_engine::registry::{NodeCall, NodeError, NodeFuture};
use crate::task_engine::text::{keys, params, RunText};

fn language_name(language: CodeLanguage) -> &'static str {
    match language {
        CodeLanguage::Javascript => LANGUAGE_JAVASCRIPT,
        CodeLanguage::Python => LANGUAGE_PYTHON,
    }
}

pub(crate) fn run(call: NodeCall<'_>) -> NodeFuture<'_> {
    Box::pin(async move {
        let TaskNode::Code { config, .. } = call.node else {
            return Err(mismatch(&call));
        };
        let input = match call.inputs.get(ports::INPUT) {
            Some(value) if !value.is_null() => value.clone(),
            _ => Value::Object(call.inputs.clone()),
        };
        let language = language_name(config.language);
        let output = code_run::run(language, &config.code, input, code_run::LANGUAGES_CODE_NODE)
            .await
            .map_err(|error| {
                NodeError::Failed(
                    RunText::new(keys::NODE_ERROR)
                        .with(params::DETAIL, error.message)
                        .code(error.code),
                )
            })?;
        Ok(outputs([(ports::OUTPUT, output)]))
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn languages_map_to_the_code_node_whitelist() {
        for language in [CodeLanguage::Javascript, CodeLanguage::Python] {
            assert!(code_run::LANGUAGES_CODE_NODE.contains(&language_name(language)));
        }
    }
}
