//! `worker.progress` 的纯判定单测：路由、限频（注入时间，不 sleep）与投递。
//! 帧校验的用例在 `progress/frame_tests.rs`，它引用这里的 `params` 与 `JSONRPC_ID`。
//! 不启动真实进程；rpc 读帧处的接线见 `global_worker/manager/rpc_tests.rs`。

use serde_json::json;

use crate::plugin::generated_worker_protocol::notifications::WORKER_PROGRESS;
use crate::plugin_worker::types::WorkerCallerOrigin;

use super::*;

const BROKER_REQUEST: &str = "broker-request-1";
pub(super) const JSONRPC_ID: &str = "jsonrpc-uuid-1";

fn caller(origin: WorkerCallerOrigin) -> WorkerCaller {
    WorkerCaller {
        plugin_id: "com.example.demo".into(),
        plugin_version: "1.0.0".into(),
        worker_id: "ocr".into(),
        worker_instance_id: "instance-1".into(),
        workspace_id: Some("main".into()),
        workspace_instance_id: Some("instance-1".into()),
        snapshot_version: None,
        skill_name: None,
        thread_id: None,
        stream_id: None,
        user_id: None,
        origin,
    }
}

fn surface_target() -> ProgressTarget {
    for_caller(BROKER_REQUEST, &caller(WorkerCallerOrigin::Surface)).expect("surface target")
}

pub(super) fn params(request_id: Value) -> Value {
    json!({ "request_id": request_id, "progress": 0.4, "message": "half" })
}

#[test]
fn only_surface_calls_with_an_instance_have_a_target() {
    let target = surface_target();
    assert_eq!(target.request_id, BROKER_REQUEST);
    assert_eq!(target.instance_id, "instance-1");
    for origin in [
        WorkerCallerOrigin::Agent,
        WorkerCallerOrigin::Channel,
        WorkerCallerOrigin::Event,
        WorkerCallerOrigin::Trigger,
        WorkerCallerOrigin::Host,
    ] {
        assert!(
            for_caller(BROKER_REQUEST, &caller(origin)).is_none(),
            "{origin:?}",
        );
    }
    // 顶栏：Surface 但没有界面实例。
    let mut topbar = caller(WorkerCallerOrigin::Surface);
    topbar.workspace_instance_id = None;
    assert!(for_caller(BROKER_REQUEST, &topbar).is_none());
    topbar.workspace_instance_id = Some(String::new());
    assert!(for_caller(BROKER_REQUEST, &topbar).is_none());
}

#[test]
fn service_processes_and_foreign_identities_are_dropped() {
    let target = surface_target();
    // 服务进程的调用：allow_service = false，且 caller.worker_id 已被改写成 service:<id>。
    let mut service_caller = caller(WorkerCallerOrigin::Surface);
    service_caller.worker_id = "service:com.example.ocr".into();
    assert_eq!(
        eligible_target(Some(&target), &service_caller, false),
        Err(DropReason::ServiceProcess)
    );
    assert_eq!(
        eligible_target(Some(&target), &service_caller, true),
        Err(DropReason::IdentityMismatch)
    );
    // 没有 scope 目标（Agent 等来源、顶栏、服务分支）时不转发。
    assert_eq!(
        eligible_target(None, &caller(WorkerCallerOrigin::Surface), true),
        Err(DropReason::NoSurfaceTarget)
    );
    let other_plugin = WorkerCaller {
        plugin_id: "com.example.other".into(),
        ..caller(WorkerCallerOrigin::Surface)
    };
    assert_eq!(
        eligible_target(Some(&target), &other_plugin, true),
        Err(DropReason::IdentityMismatch)
    );
    assert_eq!(
        eligible_target(Some(&target), &caller(WorkerCallerOrigin::Surface), true),
        Ok(target)
    );
}

#[test]
fn throttle_drops_within_the_window_and_reports_the_count() {
    let start = Instant::now();
    let (gate, admitted) = ProgressGate::default().admit(start);
    assert_eq!(admitted, Some(0));
    // 100 ms 内第二条被丢；继续丢会累计。
    let (gate, admitted) = gate.admit(start + Duration::from_millis(50));
    assert_eq!(admitted, None);
    let (gate, admitted) = gate.admit(start + Duration::from_millis(99));
    assert_eq!(admitted, None);
    // 过窗放行，并带出两条丢弃计数；再下一条从零开始。
    let (gate, admitted) = gate.admit(start + PROGRESS_INTERVAL);
    assert_eq!(admitted, Some(2));
    let (_gate, admitted) = gate.admit(start + PROGRESS_INTERVAL + Duration::from_millis(1));
    assert_eq!(admitted, None);
}

#[test]
fn scoped_future_carries_the_target_and_clears_it_afterwards() {
    let runtime = tokio::runtime::Builder::new_current_thread()
        .build()
        .expect("runtime");
    runtime.block_on(async {
        assert!(SCOPE.try_with(|_| ()).is_err());
        scoped(Some(surface_target()), async {
            SCOPE
                .try_with(|scope| {
                    assert_eq!(scope.target.as_ref(), Some(&surface_target()));
                })
                .expect("scope inside the call");
            // 空 target 的内层调用不会看到外层的进度目标。
            scoped(None, async {
                SCOPE
                    .try_with(|scope| assert!(scope.target.is_none()))
                    .expect("inner scope");
            })
            .await;
        })
        .await;
        assert!(SCOPE.try_with(|_| ()).is_err());
    });
}

#[test]
fn notifications_forward_only_valid_in_scope_frames() {
    // 出口是进程级 OnceLock：本用例装一次收集器，其它用例都不发通知，互不干扰。
    static COLLECTED: std::sync::Mutex<Vec<WorkerProgress>> = std::sync::Mutex::new(Vec::new());
    static INSTALL: std::sync::Once = std::sync::Once::new();
    INSTALL.call_once(|| {
        attach_sink(|progress| {
            COLLECTED.lock().expect("collector").push(progress);
        });
    });
    let frame = |params: Value| {
        let value = json!({"jsonrpc": "2.0", "method": WORKER_PROGRESS, "params": params});
        (serde_json::to_vec(&value).expect("frame"), value)
    };
    let caller = caller(WorkerCallerOrigin::Surface);
    let valid = params(json!(JSONRPC_ID));
    let runtime = tokio::runtime::Builder::new_current_thread()
        .build()
        .expect("runtime");
    runtime.block_on(scoped(Some(surface_target()), async {
        let before = COLLECTED.lock().expect("collector").len();
        let (line, value) = frame(valid.clone());
        on_notification(&line, &value, JSONRPC_ID, Some((&caller, true)));
        assert_eq!(COLLECTED.lock().expect("collector").len(), before + 1);
        // 窗口内的第二条被限频丢弃（限频本身由注入时间的 gate 用例保证，这里不依赖墙钟；
        // 慢机器上间隔超过 100 ms 时它会放行，所以最后只断言上限）。非法 progress、
        // 无 host_context、服务进程都只丢弃。
        on_notification(&line, &value, JSONRPC_ID, Some((&caller, true)));
        let (line, value) = frame(json!({"request_id": JSONRPC_ID, "progress": 1.5}));
        on_notification(&line, &value, JSONRPC_ID, Some((&caller, true)));
        let (line, value) = frame(valid.clone());
        on_notification(&line, &value, JSONRPC_ID, None);
        let mut service_caller = caller.clone();
        service_caller.worker_id = "service:com.example.ocr".into();
        on_notification(&line, &value, JSONRPC_ID, Some((&service_caller, false)));
        let collected = COLLECTED.lock().expect("collector");
        assert!(collected.len() - before <= 2);
        let forwarded = &collected[before];
        // 载荷用 broker 的 request_id，不是 Worker 看到的 JSON-RPC id。
        assert_eq!(forwarded.request_id, BROKER_REQUEST);
        assert_eq!(forwarded.instance_id, "instance-1");
        assert_eq!(forwarded.worker_id, "ocr");
        assert_eq!(forwarded.progress, 0.4);
        assert_eq!(forwarded.message.as_deref(), Some("half"));
    }));
    // 没有 scope 的调用（例如握手、health 之外的宿主路径）不转发。
    let (line, value) = frame(valid);
    let before = COLLECTED.lock().expect("collector").len();
    on_notification(&line, &value, JSONRPC_ID, Some((&caller, true)));
    assert_eq!(COLLECTED.lock().expect("collector").len(), before);
}

#[test]
fn bridge_payload_uses_broker_request_id_and_null_message() {
    let progress = WorkerProgress {
        request_id: BROKER_REQUEST.into(),
        plugin_id: "com.example.demo".into(),
        worker_id: "ocr".into(),
        instance_id: "instance-1".into(),
        progress: 0.25,
        message: None,
    };
    assert_eq!(
        progress.bridge_payload(),
        json!({
            "request_id": BROKER_REQUEST,
            "worker_id": "ocr",
            "progress": 0.25,
            "message": null,
        })
    );
    assert_ne!(BROKER_REQUEST, JSONRPC_ID);
}
