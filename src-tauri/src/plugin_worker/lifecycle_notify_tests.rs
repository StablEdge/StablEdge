use super::*;

fn change(worker_id: &str, state: &str) -> WorkerLifecycleChange {
    WorkerLifecycleChange {
        plugin_id: "com.example.demo".into(),
        plugin_version: "1.0.0".into(),
        worker_id: worker_id.into(),
        state: state.into(),
        error_code: None,
    }
}

#[test]
fn error_code_keeps_only_the_code() {
    assert_eq!(
        bare_error_code("PLUGIN_WORKER_START_FAILED: spawn C:\\Users\\me\\worker.js"),
        Some("PLUGIN_WORKER_START_FAILED".to_owned())
    );
    assert_eq!(
        bare_error_code("PLUGIN_WORKER_QUARANTINED"),
        Some("PLUGIN_WORKER_QUARANTINED".to_owned())
    );
    assert_eq!(bare_error_code("  : detail"), None);
    assert_eq!(bare_error_code(""), None);
}

#[test]
fn quarantine_with_stderr_detail_is_recorded_as_quarantined() {
    // record_crash 返回 `PLUGIN_WORKER_QUARANTINED:<stderr 尾部>`；以前按全串比对，落成 failed_transient。
    let quarantined = Err("PLUGIN_WORKER_QUARANTINED:Error: boom | at main.mjs:1".to_owned());
    assert_eq!(runtime_state_after(&quarantined), "quarantined");
    let bare = Err("PLUGIN_WORKER_QUARANTINED".to_owned());
    assert_eq!(runtime_state_after(&bare), "quarantined");
    let cancelled = Err(PLUGIN_WORKER_CANCELLED.to_owned());
    assert_eq!(runtime_state_after(&cancelled), "failed_transient");
    assert_eq!(runtime_state_after(&Ok(serde_json::json!({}))), "ready");
}

#[test]
fn startup_path_maps_error_codes_like_invocations() {
    assert_eq!(runtime_state_for(None), "ready");
    assert_eq!(
        runtime_state_for(Some("PLUGIN_WORKER_QUARANTINED:Error: boom")),
        "quarantined"
    );
    assert_eq!(
        runtime_state_for(Some("PLUGIN_WORKER_HEALTH_INVALID:busy")),
        "failed_transient"
    );
}

#[test]
fn same_worker_keeps_only_the_last_state_within_a_round() {
    let pending = Coalescer::new();
    assert!(pending.push(change("main", "starting")));
    assert!(!pending.push(change("main", "ready")));
    assert!(!pending.push(change("ocr", "failed_transient")));
    let drained = pending.drain();
    assert_eq!(drained.len(), 2);
    assert!(drained.contains(&change("main", "ready")));
    assert!(drained.contains(&change("ocr", "failed_transient")));
    // 新一轮重新开始计时。
    assert!(pending.drain().is_empty());
    assert!(pending.push(change("main", "stopping")));
}

#[test]
fn calls_on_a_running_worker_push_nothing() {
    let pending = Coalescer::new();
    pending.push(change("main", STATE_STARTING));
    pending.push(change("main", STATE_READY));
    assert_eq!(pending.drain(), vec![change("main", STATE_READY)]);
    // 500 ms 内结束的调用：starting 被 ready 盖掉，和上次相同。
    pending.push(change("main", STATE_STARTING));
    pending.push(change("main", STATE_READY));
    assert!(pending.drain().is_empty());
    // 跨过合并窗口的长调用：starting、ready 分两轮到，都不推。
    pending.push(change("main", STATE_STARTING));
    assert!(pending.drain().is_empty());
    pending.push(change("main", STATE_READY));
    assert!(pending.drain().is_empty());
}

#[test]
fn only_a_different_state_or_error_code_is_pushed_again() {
    let pending = Coalescer::new();
    let mut timeout = change("main", STATE_FAILED_TRANSIENT);
    timeout.error_code = Some("PLUGIN_WORKER_TIMEOUT".into());
    pending.push(timeout.clone());
    assert_eq!(pending.drain().len(), 1);
    pending.push(timeout.clone());
    assert!(pending.drain().is_empty());
    let mut cancelled = timeout;
    cancelled.error_code = Some(PLUGIN_WORKER_CANCELLED.into());
    pending.push(cancelled.clone());
    assert_eq!(pending.drain(), vec![cancelled]);
    // 失败之后再拉起，界面要看到 starting。
    pending.push(change("main", STATE_STARTING));
    assert_eq!(pending.drain(), vec![change("main", STATE_STARTING)]);
    pending.push(change("main", "stopping"));
    assert_eq!(pending.drain().len(), 1);
}

#[test]
fn forgetting_delivered_states_pushes_the_next_ready_again() {
    let pending = Coalescer::new();
    pending.push(change("main", STATE_READY));
    assert_eq!(pending.drain().len(), 1);
    pending.forget_delivered();
    // 切换账号后新进程起来：没人推过，界面要能看到 starting 和 ready。
    pending.push(change("main", STATE_STARTING));
    assert_eq!(pending.drain(), vec![change("main", STATE_STARTING)]);
    pending.push(change("main", STATE_READY));
    assert_eq!(pending.drain(), vec![change("main", STATE_READY)]);
    // 停掉时还有一轮没推：一并丢掉，不会在清空之后写回已推表。
    pending.push(change("main", STATE_FAILED_TRANSIENT));
    pending.forget_delivered();
    assert!(pending.drain().is_empty());
    pending.push(change("main", STATE_READY));
    assert_eq!(pending.drain(), vec![change("main", STATE_READY)]);
}

#[test]
fn replay_lists_only_delivered_states_of_that_plugin_version() {
    let pending = Coalescer::new();
    let mut quarantined = change("ocr", STATE_QUARANTINED);
    quarantined.error_code = Some(PLUGIN_WORKER_QUARANTINED.into());
    pending.push(change("main", STATE_READY));
    pending.push(quarantined.clone());
    let mut old_version = change("main", STATE_QUARANTINED);
    old_version.plugin_version = "0.9.0".into();
    pending.push(old_version);
    let mut other_plugin = change("main", STATE_READY);
    other_plugin.plugin_id = "com.example.other".into();
    pending.push(other_plugin);
    pending.drain();
    // 还在合并窗口里、没推出去的不算。
    pending.push(change("idle", STATE_STARTING));
    assert_eq!(
        pending.delivered_for("com.example.demo", "1.0.0"),
        vec![change("main", STATE_READY), quarantined]
    );
    assert!(pending
        .delivered_for("com.example.demo", "2.0.0")
        .is_empty());
}

#[test]
fn versions_of_the_same_worker_are_kept_apart() {
    let pending = Coalescer::new();
    pending.push(change("main", "stopping"));
    let mut upgraded = change("main", "ready");
    upgraded.plugin_version = "1.1.0".into();
    pending.push(upgraded);
    assert_eq!(pending.drain().len(), 2);
}

#[test]
fn bridge_payload_carries_no_plugin_identity_or_detail() {
    let mut failed = change("main", "failed_transient");
    failed.error_code = bare_error_code("PLUGIN_WORKER_TIMEOUT: after 30000ms");
    let payload = failed.bridge_payload();
    assert_eq!(
        payload,
        serde_json::json!({
            "worker_id": "main",
            "state": "failed_transient",
            "error_code": "PLUGIN_WORKER_TIMEOUT",
        })
    );
}

#[test]
fn notify_without_sink_is_a_no_op() {
    notify("com.example.demo", "1.0.0", "main", "ready", None);
    assert!(PENDING.drain().is_empty());
}
