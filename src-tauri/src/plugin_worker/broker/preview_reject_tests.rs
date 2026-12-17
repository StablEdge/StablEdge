//! broker 的工作室预览分支（`preview.rs`）的拒绝类用例：预览发起的全局服务调用被拒；
//! 版本是锚点版本、实例 id 不属于预览或缺失、Worker 未声明、方法只限宿主、登记已作废的
//! 请求都被拒。夹具与常量在 `preview_tests.rs`。

use crate::plugin_worker::broker::service_policy::tests::SERVICE_ID;
use crate::plugin_worker::broker::tests::PREVIEW_HOST_ONLY_METHOD;
use crate::plugin_worker::types::WorkerExecutionPolicy::Sandbox;

use super::tests::{fixture, ANCHOR_VERSION, UNDECLARED_WORKER, UNKNOWN_INSTANCE_ID};
use super::*;

#[tokio::test]
async fn service_calls_from_the_preview_are_denied() {
    let fixture = fixture(ISOLATION_SANDBOXED_PLUGIN);
    let mut request = fixture.request(Sandbox);
    request.service_id = Some(SERVICE_ID.to_owned());
    let error = fixture.invoke_error(request).await;
    assert_eq!(error, studio_preview_denied());
}

#[tokio::test]
async fn requests_that_do_not_match_the_live_preview_are_rejected() {
    let fixture = fixture(ISOLATION_SANDBOXED_PLUGIN);
    let mut anchor_version = fixture.request(Sandbox);
    anchor_version.caller.plugin_version = ANCHOR_VERSION.to_owned();
    let mut unknown_instance = fixture.request(Sandbox);
    unknown_instance.caller.workspace_instance_id = Some(UNKNOWN_INSTANCE_ID.to_owned());
    let mut no_instance = fixture.request(Sandbox);
    no_instance.caller.workspace_instance_id = None;
    let mut undeclared_worker = fixture.request(Sandbox);
    undeclared_worker.caller.worker_id = UNDECLARED_WORKER.to_owned();
    for request in [
        anchor_version,
        unknown_instance,
        no_instance,
        undeclared_worker,
    ] {
        assert_eq!(
            fixture.invoke_error(request).await,
            PLUGIN_WORKER_BINDING_INVALID
        );
    }

    let mut host_only = fixture.request(Sandbox);
    host_only.method = PREVIEW_HOST_ONLY_METHOD.to_owned();
    assert_eq!(
        fixture.invoke_error(host_only).await,
        PLUGIN_WORKER_HOST_ONLY_METHOD
    );

    fixture.binding.revoke();
    assert_eq!(
        fixture.invoke_error(fixture.request(Sandbox)).await,
        PLUGIN_WORKER_BINDING_INVALID
    );
}
