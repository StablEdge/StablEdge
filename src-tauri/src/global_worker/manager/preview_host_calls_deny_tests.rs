//! Worker 宿主调用的工作室预览分支（`preview_host_calls.rs`）的拒绝类用例：同 id 正式插件与
//! 保留 id 名下的授权行都不被继承；预览结束（登记作废或会话关闭）后被拒；`host.schedule.*`
//! 三个方法在预览里都被拒，`plugin_schedule` 表不多行。夹具与常量在 `preview_host_calls_tests.rs`。

use serde_json::json;

use crate::plugin::host_permissions::{
    HOST_PERMISSION_NET_FETCH, HOST_PERMISSION_NET_LOCAL, PERMISSION_STORAGE_BLOB,
};
use crate::plugin::layout::STUDIO_PREVIEW_PLUGIN_ID;
use crate::plugin_worker::broker::service_policy::studio_preview_denied;
use crate::plugin_worker::types::WorkerCaller;

use super::super::host_calls::worker_permission_granted;
use super::tests::{
    delete_unknown_blob, dispatch, fixture, PERMISSION_DENIED, REAL_PLUGIN_ID, SCHEDULE_METHODS,
    TRIGGER_ID,
};

#[tokio::test]
async fn official_worker_grants_are_not_inherited() {
    let fixture = fixture();
    for plugin_id in [REAL_PLUGIN_ID, STUDIO_PREVIEW_PLUGIN_ID] {
        fixture.install_registry_row(plugin_id);
        fixture.insert_worker_grants(plugin_id);
    }
    let preview = fixture.preview_caller();
    let official = WorkerCaller {
        plugin_id: REAL_PLUGIN_ID.to_owned(),
        ..fixture.preview_caller()
    };
    // 对照：授权表对正式插件、乃至对保留 id 本身都是放行的。
    assert!(fixture.granted(&official, PERMISSION_STORAGE_BLOB));
    assert!(
        worker_permission_granted(&fixture.manager, &preview, PERMISSION_STORAGE_BLOB)
            .expect("grant table lookup")
    );
    for permission in [
        PERMISSION_STORAGE_BLOB,
        HOST_PERMISSION_NET_FETCH,
        HOST_PERMISSION_NET_LOCAL,
    ] {
        assert!(!fixture.granted(&preview, permission), "{permission}");
    }
    assert_eq!(
        delete_unknown_blob(&fixture, &preview).await,
        PERMISSION_DENIED
    );
}

#[tokio::test]
async fn ended_preview_is_denied() {
    let revoked = fixture();
    revoked.binding.grant(&[PERMISSION_STORAGE_BLOB]);
    assert!(revoked.granted(&revoked.preview_caller(), PERMISSION_STORAGE_BLOB));
    revoked.binding.revoke();
    assert!(!revoked.granted(&revoked.preview_caller(), PERMISSION_STORAGE_BLOB));
    assert!(!revoked.granted(&revoked.caller_without_instance(), PERMISSION_STORAGE_BLOB));
    let error = delete_unknown_blob(&revoked, &revoked.preview_caller()).await;
    assert_eq!(error, PERMISSION_DENIED);

    let closed = fixture();
    closed.binding.grant(&[PERMISSION_STORAGE_BLOB]);
    closed.manager.workspace().close(&closed.instance_id);
    assert!(!closed.granted(&closed.preview_caller(), PERMISSION_STORAGE_BLOB));
    assert!(!closed.granted(&closed.caller_without_instance(), PERMISSION_STORAGE_BLOB));
}

#[tokio::test]
async fn schedule_methods_are_denied_in_preview() {
    let fixture = fixture();
    // 保留 id 有启用的注册行、触发器也声明了：拦住预览的只能是预览分支本身。
    fixture.install_registry_row(STUDIO_PREVIEW_PLUGIN_ID);
    fixture
        .binding
        .grant(&[PERMISSION_STORAGE_BLOB, HOST_PERMISSION_NET_FETCH]);
    let params = json!({ "trigger_id": TRIGGER_ID });
    for caller in [fixture.preview_caller(), fixture.caller_without_instance()] {
        for method in SCHEDULE_METHODS {
            let result = dispatch(&fixture.manager, &caller, method, params.clone()).await;
            assert_eq!(result.expect_err(method), studio_preview_denied());
        }
    }
    assert_eq!(fixture.schedule_rows(), 0);
    // 对照：绕过预览分支直接交给调度器，同样的调用会写入一行。
    let user_root = fixture.manager.user_root();
    crate::plugin_scheduler::upsert_from_worker(&user_root, &fixture.preview_caller(), &params)
        .expect("scheduler accepts the declared trigger");
    assert_eq!(fixture.schedule_rows(), 1);
}
