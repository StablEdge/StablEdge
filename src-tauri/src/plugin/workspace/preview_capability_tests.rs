//! 预览放开的 Q-65 四种能力在宿主侧的判定（8-9）。本文件放共用夹具与 `ui.open_external`：
//! 危险链接、非用户点击、未授予、停止、切账号一律被拒；http 只认预览包在 `host` 一侧的声明；
//! 与正式会话共用打开链接的频率限制。`agent.*` 三种在子模块 `preview_agent_tests.rs`。

use std::path::Path;
use std::sync::Arc;

use super::super::external_rate::{check_and_record, MAX_OPEN_EXTERNAL_PER_WINDOW};
use super::*;
use crate::plugin::host_permissions::HOST_WORKER_ID;
use crate::plugin::manifest::{PluginPermissionScope, PluginRequestedPermission};
use crate::plugin::workspace::PluginWorkspaceError::{
    PermissionDenied, RateLimited, SessionExpired, UnsafePath,
};
use crate::plugin::workspace::PluginWorkspaceOpenExternalRequest;
use crate::plugin_worker::broker::tests::preview_worker_manifest;
use crate::state::{AccountScope, AccountScopeSnapshot};

#[path = "preview_agent_tests.rs"]
mod agent;

const PREVIEW_PLUGIN_ID: &str = "com.example.preview-capabilities";
/// [`preview_worker_manifest`] 里唯一的 Worker。
const PREVIEW_WORKER_ID: &str = "main";
const ISOLATION: &str = "sandboxed_plugin";
const PACKAGE_DIR: &str = "preview-package";
const PLUGIN_UI_PORT: u16 = 43_216;
const FIRST_USER: &str = "first";
const SECOND_USER: &str = "second";
const OPEN_EXTERNAL: &str = "ui.open_external";
const HTTPS_URL: &str = "https://example.com/docs";
const HTTP_URL: &str = "http://localhost:3000";
const UNSAFE_URLS: [&str; 3] = [
    "file:///etc/passwd",
    "javascript:alert(1)",
    "https://user:secret@example.com/",
];

struct Fixture {
    root: tempfile::TempDir,
    scope: Arc<AccountScope>,
    service: PluginWorkspaceService,
    binding: Arc<PreviewBinding>,
    instance_id: String,
}

fn snapshot(root: &Path, user: &str) -> AccountScopeSnapshot {
    AccountScopeSnapshot {
        user_id: user.to_owned(),
        user_hash: format!("hash-{user}"),
        user_root: root.to_path_buf(),
        ..Default::default()
    }
}

fn requested(permission: &str, worker: &str, insecure_http: bool) -> PluginRequestedPermission {
    PluginRequestedPermission {
        permission: permission.to_owned(),
        worker: worker.to_owned(),
        optional: false,
        scope: insecure_http.then(|| PluginPermissionScope {
            allow_insecure_http: Some(true),
            ..Default::default()
        }),
    }
}

/// 预览包声明 `declared` 后开预览；登记按 `grants` 授予（同启动时按支持名单授予的效果）。
fn fixture(declared: Vec<PluginRequestedPermission>, grants: &[&str]) -> Fixture {
    let root = tempfile::tempdir().expect("root");
    let scope = Arc::new(AccountScope::new(snapshot(root.path(), FIRST_USER)));
    let service = PluginWorkspaceService::for_account_scope(scope.clone());
    let mut manifest = preview_worker_manifest(PREVIEW_PLUGIN_ID, ISOLATION);
    manifest.requested_permissions = declared;
    let package_root = root.path().join(PACKAGE_DIR);
    let binding = Arc::new(PreviewBinding::new(
        manifest.clone(),
        package_root.clone(),
        root.path().to_path_buf(),
        service.preview_data_root(),
    ));
    binding.grant(grants);
    let session = service
        .open_preview(&manifest, package_root, binding.clone(), PLUGIN_UI_PORT)
        .expect("preview session");
    Fixture {
        root,
        scope,
        service,
        binding,
        instance_id: session.instance_id,
    }
}

impl Fixture {
    fn open(&self, url: &str, user_activated: bool) -> Result<(), PluginWorkspaceError> {
        self.service
            .open_external(&PluginWorkspaceOpenExternalRequest {
                instance_id: self.instance_id.clone(),
                url: url.to_owned(),
                user_activated,
            })
    }

    fn session(&self) -> SessionRecord {
        let sessions = self.service.sessions.read().expect("sessions");
        sessions
            .values()
            .find(|record| record.instance_id == self.instance_id)
            .cloned()
            .expect("preview session record")
    }

    fn switch_account(&self) {
        let next = snapshot(self.root.path(), SECOND_USER);
        self.scope.replace(next);
    }
}

fn open_external_preview(grants: &[&str]) -> Fixture {
    let declared = vec![requested(OPEN_EXTERNAL, HOST_WORKER_ID, false)];
    fixture(declared, grants)
}

#[test]
fn unsafe_links_are_rejected_for_the_preview() {
    let fixture = open_external_preview(&[OPEN_EXTERNAL]);
    for url in UNSAFE_URLS {
        let result = fixture.open(url, true);
        assert!(matches!(result, Err(UnsafePath)), "{url}");
    }
}

#[test]
fn links_without_a_user_click_or_a_grant_are_rejected() {
    let granted = open_external_preview(&[OPEN_EXTERNAL]);
    let unclicked = granted.open(HTTPS_URL, false);
    assert!(matches!(unclicked, Err(PermissionDenied)));
    let ungranted = open_external_preview(&[]);
    let denied = ungranted.open(HTTPS_URL, true);
    assert!(matches!(denied, Err(PermissionDenied)));
}

#[test]
fn http_needs_the_preview_package_to_declare_it_on_host() {
    let plain = open_external_preview(&[OPEN_EXTERNAL]);
    let undeclared = plain.open(HTTP_URL, true);
    assert!(matches!(undeclared, Err(PermissionDenied)));
    let plain_session = plain.session();
    let plain_http = plain.service.allows_insecure_http(&plain_session);
    assert!(!plain_http.expect("plain"));
    let on_worker = requested(OPEN_EXTERNAL, PREVIEW_WORKER_ID, true);
    let worker_only = fixture(vec![on_worker], &[OPEN_EXTERNAL]);
    let not_on_host = worker_only.open(HTTP_URL, true);
    assert!(matches!(not_on_host, Err(PermissionDenied)));
    // 声明了的只核对 http 许可本身：真走 `open_external` 会让系统打开这个链接。
    let on_host = requested(OPEN_EXTERNAL, HOST_WORKER_ID, true);
    let declared = fixture(vec![on_host], &[OPEN_EXTERNAL]);
    let declared_session = declared.session();
    let declared_http = declared.service.allows_insecure_http(&declared_session);
    assert!(declared_http.expect("declared"));
}

#[test]
fn a_stopped_or_switched_preview_cannot_open_links() {
    let stopped = open_external_preview(&[OPEN_EXTERNAL]);
    stopped.binding.revoke();
    let after_stop = stopped.open(HTTPS_URL, true);
    assert!(matches!(after_stop, Err(SessionExpired)));
    let switched = open_external_preview(&[OPEN_EXTERNAL]);
    switched.switch_account();
    let after_switch = switched.open(HTTPS_URL, true);
    assert!(matches!(after_switch, Err(SessionExpired)));
}

#[test]
fn the_preview_shares_the_open_link_rate_limit() {
    let fixture = open_external_preview(&[OPEN_EXTERNAL]);
    for _ in 0..MAX_OPEN_EXTERNAL_PER_WINDOW {
        assert!(check_and_record(&fixture.instance_id));
    }
    let limited = fixture.open(HTTPS_URL, true);
    assert!(matches!(limited, Err(RateLimited)));
}
