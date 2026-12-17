//! 插件平台 7c 起新增的 Worker 宿主方法（`host.kv.*`、`host.agent.*`）分发。`host_calls` 的
//! match 只列 7c 之前的方法，其余整体交到这里；这里也不认的，按未开放方法拒绝（老宿主对这些
//! 方法也是同一个码，插件据此判断宿主是否支持）。

use serde_json::Value;

use crate::plugin::generated_worker_protocol::methods::HOST_AGENT_CONTEXT_GET;
use crate::plugin_worker::types::WorkerCaller;

use super::GlobalWorkerManager;

pub(super) const HOST_METHOD_NOT_ALLOWED: &str = "PLUGIN_WORKER_HOST_METHOD_NOT_ALLOWED";

pub(super) fn dispatch(
    manager: &GlobalWorkerManager,
    caller: &WorkerCaller,
    method: &str,
    params: &Value,
) -> Result<Value, String> {
    match method {
        HOST_AGENT_CONTEXT_GET => super::context_host_calls::get(manager, caller),
        _ if method.starts_with(super::kv_host_calls::KV_METHOD_PREFIX) => {
            super::kv_host_calls::dispatch(manager, caller, method, params)
        }
        _ => Err(HOST_METHOD_NOT_ALLOWED.to_owned()),
    }
}
