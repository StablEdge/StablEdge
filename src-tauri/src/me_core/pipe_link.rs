//! 把 Me 接到 sidecar 私有管道（对齐稿 v0.1 §9.2）。
//!
//! - [`PipeChannel`]：[`channel::CoreChannel`] 的真实现，转给这一代 sidecar 的 `SidecarRpc::call`。
//! - [`subscribe`]：订阅管道生命周期。`Ready` 时装上这一代的通道并按 `components.me_core` 的报告给状态；
//!   组件 start 超时（`COMPONENT_START_TIMEOUT`）先报「启动中」，等 `ComponentReady` 补报；
//!   `Restarting` / `Stopped` 撤下通道。只认当前装上的那一代，旧代际迟到的事件忽略。
//!
//! 观察者在发事件的任务里同步调用，这里只换通道、改状态，不做 IO。

use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Arc;
use std::time::Duration;

use futures_util::future::BoxFuture;
use serde_json::{json, Map, Value};

use super::channel::{self, ChannelBlob, ChannelError, CoreChannel};
use super::lifecycle;
use crate::ipc::sidecar_pipe_codes as codes;
use crate::sidecar::pipe::lifecycle::{self as pipe_lifecycle, LifecycleEvent};
use crate::sidecar::pipe::rpc::SidecarRpc;

/// sidecar 里 MH 组件登记的名字（Python `mh_boot.COMPONENT_NAME`）。
pub(crate) const COMPONENT: &str = "me_core";
/// `ready` 里没有 Me 组件的报告（sidecar 没登记组件，多半是包打错了）。
const ERR_COMPONENT_MISSING: &str = "ME_CORE_COMPONENT_MISSING";

/// 当前装上的通道属于哪一代 sidecar；0 表示没装。
static ATTACHED: AtomicU64 = AtomicU64::new(0);

struct PipeChannel(SidecarRpc);

impl CoreChannel for PipeChannel {
    fn call(
        &self,
        method: &'static str,
        params: Value,
        blob: Option<ChannelBlob>,
        timeout: Duration,
    ) -> BoxFuture<'_, Result<Value, ChannelError>> {
        Box::pin(async move {
            self.0
                .call(method, params, blob, timeout)
                .await
                .map_err(|err| ChannelError::new(err.code, err.message))
        })
    }
}

/// `ready` 帧里 Me 组件的报告；没有时给一个失败报告。
fn component_report(components: &Map<String, Value>) -> Value {
    components.get(COMPONENT).cloned().unwrap_or_else(|| {
        json!({"ok": false, "code": ERR_COMPONENT_MISSING, "message": "sidecar did not report the model core component"})
    })
}

fn is_start_timeout(report: &Value) -> bool {
    report.get("code").and_then(Value::as_str) == Some(codes::COMPONENT_START_TIMEOUT)
}

/// 组件报告 → 状态。start 还没跑完时只报「启动中」。
fn apply_report(report: &Value) {
    if is_start_timeout(report) {
        lifecycle::on_starting();
    } else {
        lifecycle::on_ready(report);
    }
}

fn on_event(event: &LifecycleEvent) {
    match event {
        LifecycleEvent::Ready {
            generation,
            components,
        } => {
            // 组件初始化失败也装上通道：界面「重试」要走 `me.core.reinit`。
            match pipe_lifecycle::current().filter(|rpc| rpc.generation() == *generation) {
                Some(rpc) => {
                    channel::install(Arc::new(PipeChannel(rpc)));
                    ATTACHED.store(*generation, Ordering::SeqCst);
                }
                None => {
                    tracing::warn!(generation, "[me-core] ready event without a live pipe");
                    return;
                }
            }
            apply_report(&component_report(components));
        }
        LifecycleEvent::ComponentReady {
            generation,
            name,
            report,
        } if name == COMPONENT && ATTACHED.load(Ordering::SeqCst) == *generation => {
            apply_report(report);
        }
        LifecycleEvent::ComponentReady { .. } => {}
        LifecycleEvent::Restarting { attempt } => {
            ATTACHED.store(0, Ordering::SeqCst);
            lifecycle::on_sidecar_restarting(*attempt as usize);
        }
        LifecycleEvent::Stopped {
            generation,
            code,
            message,
        } => {
            if ATTACHED
                .compare_exchange(*generation, 0, Ordering::SeqCst, Ordering::SeqCst)
                .is_ok()
            {
                lifecycle::on_sidecar_stopped(code, message);
            }
        }
    }
}

/// 订阅管道生命周期；要在 sidecar 启动前调用一次。
pub(crate) fn subscribe() {
    pipe_lifecycle::subscribe(Arc::new(on_event));
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn missing_component_and_start_timeout_are_recognised() {
        let report = component_report(&Map::new());
        assert_eq!(report["ok"], json!(false));
        assert_eq!(report["code"], json!(ERR_COMPONENT_MISSING));
        let mut components = Map::new();
        components.insert(COMPONENT.into(), json!({"ok": true, "version": "v"}));
        assert_eq!(component_report(&components)["version"], json!("v"));
        assert!(is_start_timeout(
            &json!({"ok": false, "code": codes::COMPONENT_START_TIMEOUT})
        ));
        assert!(!is_start_timeout(&json!({"ok": true})));
    }
}
