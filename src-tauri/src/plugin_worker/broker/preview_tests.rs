//! broker 的工作室预览分支（`preview.rs`）：只接受界面发起；trusted 与沙箱同样按沙箱启动；
//! unrestricted 没勾本电脑模式就拒绝、不降级；执行的是预览包目录里的代码；本机同 id
//! 正式插件的声明与授权都不继承；整个流程不写 `plugin_worker_grant`。
//!
//! 预览包的 Worker 入口扩展名不受支持（`UNSPAWNABLE_ENTRYPOINT`）：调用走完全部校验后在
//! 选运行时处返回 [`RUNTIME_UNSUPPORTED`]，用例据此判断「能调」，且不真的拉起进程。

use crate::plugin_worker::broker::service_policy::tests::code;
use crate::plugin_worker::broker::tests::{
    open_worker_preview, preview_worker_manifest, preview_worker_request,
    test_broker_with_workspace, PREVIEW_VERSION, RUNTIME_UNSUPPORTED, UNSPAWNABLE_ENTRYPOINT,
};
use crate::plugin_worker::codes::PLUGIN_WORKER_ISOLATION_POLICY_MISMATCH;
use crate::plugin_worker::policy::PLUGIN_WORKER_POLICY_DENIED;
use crate::plugin_worker::types::WorkerExecutionPolicy::{Sandbox, Trusted, Unrestricted};
use crate::storage::db::user_schema::open_user_db;

use super::*;

/// 预览包的真实插件 id；本机同 id 的正式插件也用它。
const REAL_PLUGIN_ID: &str = "com.example.preview-worker";
const OFFICIAL_VERSION: &str = "1.0.0";
const MAIN_WORKER: &str = "main";
/// 预览包没有声明的 Worker。
pub(super) const UNDECLARED_WORKER: &str = "aux";
/// 预览锚点行的版本（`registry_preview_anchor.rs` 里的常量是私有的）。
pub(super) const ANCHOR_VERSION: &str = "0.0.0";
pub(super) const UNKNOWN_INSTANCE_ID: &str = "not-a-preview-instance";
/// 正式插件的 Worker 入口；预览若读了正式插件的声明，spec 里就会是它。
const OFFICIAL_ENTRYPOINT: &str = "payload/workers/official.js";

pub(super) struct Fixture {
    root: tempfile::TempDir,
    broker: HostWorkerBroker,
    pub(super) binding: Arc<PreviewBinding>,
    instance_id: String,
}

/// 开一个预览会话：预览包里唯一的 Worker `main` 用给定的 isolation。
pub(super) fn fixture(isolation: &str) -> Fixture {
    let root = tempfile::tempdir().expect("root");
    let (broker, workspace) = test_broker_with_workspace(root.path());
    let manifest = preview_worker_manifest(REAL_PLUGIN_ID, isolation);
    let (binding, instance_id) = open_worker_preview(&workspace, root.path(), manifest);
    Fixture {
        root,
        broker,
        binding,
        instance_id,
    }
}

/// 正式插件的 manifest：同一个 Worker id，入口与资源都和预览包不同，isolation 为 dev_unrestricted。
fn official_manifest_json() -> String {
    serde_json::json!({
        "schema_version": 3,
        "workers": [{
            "id": MAIN_WORKER,
            "entrypoint": OFFICIAL_ENTRYPOINT,
            "isolation": ISOLATION_DEV_UNRESTRICTED,
            "resource_limits": { "memory_mb": 512, "cpu_percent": 50 }
        }]
    })
    .to_string()
}

impl Fixture {
    pub(super) fn request(&self, policy: WorkerExecutionPolicy) -> WorkerInvokeRequest {
        preview_worker_request(&self.instance_id, policy)
    }

    /// 本机装着同 id 的正式插件并有 unrestricted 授权；保留 id 名下也塞一份同样的行，
    /// 锁住「预览分支不读注册表、不读授权表」，而不只是「保留 id 恰好没有行」。
    fn install_official_with_grants(&self) {
        let conn = open_user_db(self.root.path()).expect("db");
        for (plugin_id, version) in [
            (REAL_PLUGIN_ID, OFFICIAL_VERSION),
            (STUDIO_PREVIEW_PLUGIN_ID, PREVIEW_VERSION),
        ] {
            conn.execute(
                "INSERT INTO plugin_registry (
                    plugin_id, version, source, status, manifest_json, package_hash,
                    signature, permissions_json, installed_at, updated_at
                 ) VALUES (?1, ?2, 'test', 'enabled', ?3, 'hash', 'sig', '[]', 1, 1)",
                rusqlite::params![plugin_id, version, official_manifest_json()],
            )
            .expect("official registry row");
            conn.execute(
                "INSERT INTO plugin_worker_grant (
                    plugin_id, worker_id, permission, scope_id, policy, granted, granted_at,
                    revoked_at
                 ) VALUES (?1, ?2, 'execution_policy', '', ?3, 1, 1, NULL)",
                rusqlite::params![plugin_id, MAIN_WORKER, Unrestricted.as_str()],
            )
            .expect("official grant row");
        }
    }

    fn reserved_grant_rows(&self) -> i64 {
        open_user_db(self.root.path())
            .expect("db")
            .query_row(
                "SELECT COUNT(*) FROM plugin_worker_grant WHERE plugin_id=?1",
                [STUDIO_PREVIEW_PLUGIN_ID],
                |row| row.get(0),
            )
            .expect("grant rows")
    }

    pub(super) async fn invoke_error(&self, request: WorkerInvokeRequest) -> String {
        self.broker.invoke(request).await.unwrap_err()
    }

    async fn has_preview_process(&self) -> bool {
        self.broker
            .has_plugin_process_for_test(STUDIO_PREVIEW_PLUGIN_ID, PREVIEW_VERSION, MAIN_WORKER)
            .await
    }
}

#[tokio::test]
async fn only_the_surface_origin_reaches_the_preview_worker() {
    let fixture = fixture(ISOLATION_SANDBOXED_PLUGIN);
    for origin in [
        WorkerCallerOrigin::Agent,
        WorkerCallerOrigin::Channel,
        WorkerCallerOrigin::Event,
        WorkerCallerOrigin::Trigger,
        WorkerCallerOrigin::Host,
    ] {
        let mut request = fixture.request(Sandbox);
        request.caller.origin = origin;
        assert_eq!(
            fixture.invoke_error(request).await,
            studio_preview_denied(),
            "{origin:?} 发起的预览调用应被拒"
        );
    }
    assert_eq!(
        fixture.invoke_error(fixture.request(Sandbox)).await,
        RUNTIME_UNSUPPORTED
    );
    assert!(!fixture.has_preview_process().await);
}

/// Q-58 乙：trusted 不比沙箱多任何能力，两档都按沙箱启动、都不需要授权。
#[tokio::test]
async fn trusted_starts_exactly_like_sandbox() {
    let fixture = fixture(ISOLATION_SANDBOXED_PLUGIN);
    for policy in [Sandbox, Trusted] {
        let request = fixture.request(policy);
        let spec = fixture.broker.validate_declaration(&request).unwrap();
        assert_eq!(spec.policy, Sandbox, "{policy:?}");
        assert!(fixture.broker.policy_granted(&request).unwrap());
        fixture
            .broker
            .authorize_plugin_policy(&request, &spec.isolation)
            .unwrap();
        assert_eq!(fixture.invoke_error(request).await, RUNTIME_UNSUPPORTED);
    }
}

#[tokio::test]
async fn unrestricted_without_local_mode_is_denied_not_downgraded() {
    let local = fixture(ISOLATION_DEV_UNRESTRICTED);
    assert_eq!(
        local.invoke_error(local.request(Unrestricted)).await,
        PLUGIN_WORKER_POLICY_DENIED
    );
    // dev_unrestricted 的 Worker 也不能改用沙箱档绕过：isolation 不接受。
    for policy in [Sandbox, Trusted] {
        let error = local.invoke_error(local.request(policy)).await;
        assert_eq!(
            code(&error),
            PLUGIN_WORKER_ISOLATION_POLICY_MISMATCH,
            "{error}"
        );
    }
    let sandboxed = fixture(ISOLATION_SANDBOXED_PLUGIN);
    assert_eq!(
        sandboxed
            .invoke_error(sandboxed.request(Unrestricted))
            .await,
        PLUGIN_WORKER_POLICY_DENIED
    );
    assert!(!local.has_preview_process().await);
    assert!(!sandboxed.has_preview_process().await);
}

#[tokio::test]
async fn local_mode_admits_unrestricted_until_the_binding_is_revoked() {
    let fixture = fixture(ISOLATION_DEV_UNRESTRICTED);
    fixture.binding.enable_local_mode(&[MAIN_WORKER.to_owned()]);
    let request = fixture.request(Unrestricted);
    let spec = fixture.broker.validate_declaration(&request).unwrap();
    assert_eq!(spec.policy, Unrestricted);
    assert!(fixture.broker.policy_granted(&request).unwrap());
    assert_eq!(fixture.invoke_error(request).await, RUNTIME_UNSUPPORTED);

    fixture.binding.revoke();
    assert_eq!(
        fixture.invoke_error(fixture.request(Unrestricted)).await,
        PLUGIN_WORKER_BINDING_INVALID
    );
}

#[test]
fn preview_runs_the_preview_package_not_the_official_one() {
    let fixture = fixture(ISOLATION_SANDBOXED_PLUGIN);
    fixture.install_official_with_grants();
    let request = fixture.request(Sandbox);
    let spec = fixture.broker.validate_declaration(&request).unwrap();
    assert_eq!(spec.entrypoint, UNSPAWNABLE_ENTRYPOINT);
    assert_ne!(spec.entrypoint, OFFICIAL_ENTRYPOINT);
    assert_eq!(spec.isolation, ISOLATION_SANDBOXED_PLUGIN);

    let user_root = fixture.root.path();
    let package_root = fixture
        .broker
        .worker_package_root(&request, user_root)
        .expect("package root");
    assert_eq!(package_root.as_path(), fixture.binding.package_root());
    // 已安装包都在 `<user_root>/plugin/<id>/<version>` 下：正式插件的、保留 id 的都不是。
    let installed_root = user_root.join(crate::state::paths::PLUGIN);
    assert!(!package_root.starts_with(&installed_root));
}

#[tokio::test]
async fn official_worker_grants_are_not_inherited() {
    let fixture = fixture(ISOLATION_DEV_UNRESTRICTED);
    fixture.install_official_with_grants();
    // 对照：同样的授权行对正式插件本身是生效的。
    let mut official = fixture.request(Unrestricted);
    official.caller.plugin_id = REAL_PLUGIN_ID.to_owned();
    official.caller.plugin_version = OFFICIAL_VERSION.to_owned();
    assert!(fixture.broker.policy_granted(&official).unwrap());

    let request = fixture.request(Unrestricted);
    assert!(!fixture.broker.policy_granted(&request).unwrap());
    assert_eq!(
        fixture.invoke_error(request).await,
        PLUGIN_WORKER_POLICY_DENIED
    );
    assert!(!fixture.has_preview_process().await);
}

#[tokio::test]
async fn preview_flow_writes_no_worker_grant_rows() {
    let local = fixture(ISOLATION_DEV_UNRESTRICTED);
    local.invoke_error(local.request(Unrestricted)).await;
    local.binding.enable_local_mode(&[MAIN_WORKER.to_owned()]);
    local.invoke_error(local.request(Unrestricted)).await;
    local.binding.revoke();
    local.invoke_error(local.request(Unrestricted)).await;
    assert_eq!(local.reserved_grant_rows(), 0);

    let sandboxed = fixture(ISOLATION_SANDBOXED_PLUGIN);
    for policy in [Sandbox, Trusted, Unrestricted] {
        sandboxed.invoke_error(sandboxed.request(policy)).await;
    }
    assert_eq!(sandboxed.reserved_grant_rows(), 0);
}
