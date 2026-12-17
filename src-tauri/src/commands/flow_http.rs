//! 任务图 HTTP 节点的受控出站通道（图形版薄命令）。本体在 [`super::flow_http_core`]，
//! 与宿主任务引擎的 http_request 节点共用。

use crate::commands::error::CommandResult;

use super::flow_http_core::{FlowHttpRequestInput, FlowHttpResponse};

#[tauri::command]
#[specta::specta]
pub async fn flow_http_request(input: FlowHttpRequestInput) -> CommandResult<FlowHttpResponse> {
    super::flow_http_core::send(input).await
}
