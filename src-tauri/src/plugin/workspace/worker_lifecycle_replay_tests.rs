//! 握手补发（`worker_lifecycle_replay`）：Worker 已被隔离后新开的面板与插件窗口都拿到
//! `quarantined`；只给当前启用版本，旧版本、停用插件、预览与过期会话不给。

use super::super::agent_surface_fixture::*;
use super::super::surface_capability::WORKSPACE_SURFACE_KIND;
use super::super::window_surface::WINDOW_SURFACE_KIND;
use super::super::PluginWorkspaceError;
use crate::global_worker::codes::PLUGIN_WORKER_QUARANTINED;
use crate::plugin_worker::lifecycle_notify::{
    Coalescer, WorkerLifecycleChange, STATE_QUARANTINED, STATE_READY,
};

const OLD_VERSION: &str = "0.9.0";
const PLUGIN_STATUS_DISABLED: &str = "disabled";

fn change(version: &str, worker_id: &str, state: &str) -> WorkerLifecycleChange {
    WorkerLifecycleChange {
        plugin_id: PLUGIN_ID.to_owned(),
        plugin_version: version.to_owned(),
        worker_id: worker_id.to_owned(),
        state: state.to_owned(),
        error_code: (state == STATE_QUARANTINED).then(|| PLUGIN_WORKER_QUARANTINED.to_owned()),
    }
}

/// 已推过：当前版本 `ocr` 被隔离、`main` 正常；旧版本 `main` 被隔离。
fn delivered() -> Coalescer {
    let pending = Coalescer::new();
    pending.push(change(PLUGIN_VERSION, "main", STATE_READY));
    pending.push(change(PLUGIN_VERSION, "ocr", STATE_QUARANTINED));
    pending.push(change(OLD_VERSION, "main", STATE_QUARANTINED));
    pending.drain();
    pending
}

#[test]
fn new_panel_and_new_window_both_receive_quarantined() {
    let fixture = fixture(&DECLARED);
    let pending = delivered();
    let expected = vec![
        change(PLUGIN_VERSION, "main", STATE_READY),
        change(PLUGIN_VERSION, "ocr", STATE_QUARANTINED),
    ];
    for kind in [WORKSPACE_SURFACE_KIND, WINDOW_SURFACE_KIND] {
        let instance = fixture.open(kind);
        let replay = fixture
            .service
            .worker_lifecycle_replay_from(&instance, |plugin, version| {
                pending.delivered_for(plugin, version)
            })
            .expect("replay");
        assert_eq!(replay, expected, "surface kind {kind}");
    }
}

#[test]
fn session_of_an_old_version_gets_nothing() {
    let fixture = fixture(&DECLARED);
    let pending = delivered();
    let instance = fixture.open(WORKSPACE_SURFACE_KIND);
    for record in fixture
        .service
        .sessions
        .write()
        .expect("sessions")
        .values_mut()
    {
        record.version = OLD_VERSION.to_owned();
    }
    let replay = fixture
        .service
        .worker_lifecycle_replay_from(&instance, |plugin, version| {
            pending.delivered_for(plugin, version)
        })
        .expect("replay");
    assert!(replay.is_empty());
}

#[test]
fn disabled_plugin_gets_nothing() {
    let fixture = fixture(&DECLARED);
    let pending = delivered();
    let instance = fixture.open(WINDOW_SURFACE_KIND);
    fixture
        .service
        .registry
        .set_status(PLUGIN_ID, PLUGIN_STATUS_DISABLED)
        .expect("disable");
    let replay = fixture
        .service
        .worker_lifecycle_replay_from(&instance, |plugin, version| {
            pending.delivered_for(plugin, version)
        })
        .expect("replay");
    assert!(replay.is_empty());
}

#[test]
fn unknown_or_expired_instance_reports_session_expired() {
    let fixture = fixture(&DECLARED);
    let instance = fixture.open(WORKSPACE_SURFACE_KIND);
    for record in fixture
        .service
        .sessions
        .write()
        .expect("sessions")
        .values_mut()
    {
        record.expires_at = 0;
    }
    for id in [instance.as_str(), "missing"] {
        let result = fixture
            .service
            .worker_lifecycle_replay_from(id, |_, _| Vec::new());
        assert!(matches!(result, Err(PluginWorkspaceError::SessionExpired)));
    }
}
