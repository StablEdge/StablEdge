//! 预览会话的滑动续期：使用中按正式会话的规则续期；登记作废、切换账号后立即失效；从开始预览起
//! 满绝对上限即失效，续期也救不回来，Worker 与宿主服务用的登记查询同样查不到。
//! 停止、重新预览、关创作模式见 `plugin_studio/preview_renewal_lifecycle_tests.rs`。

use std::path::Path;
use std::sync::Arc;

use super::*;
use crate::plugin::workspace::PREVIEW_MAX_LIFETIME_SECS;
use crate::plugin_worker::broker::tests::preview_worker_manifest;
use crate::state::{AccountScope, AccountScopeSnapshot};

const PREVIEW_PLUGIN_ID: &str = "com.example.preview-renewal";
const ISOLATION: &str = "sandboxed_plugin";
const PACKAGE_DIR: &str = "preview-package";
const PLUGIN_UI_PORT: u16 = 43_214;
const FIRST_USER: &str = "first";
const SECOND_USER: &str = "second";
/// 登记先于会话创建，两者的时间戳最多差这么几秒。
const CLOCK_SLACK_SECS: i64 = 5;

struct Fixture {
    root: tempfile::TempDir,
    scope: Arc<AccountScope>,
    service: PluginWorkspaceService,
    binding: Arc<PreviewBinding>,
    instance_id: String,
    opened_expires_at: i64,
}

fn snapshot(root: &Path, user: &str) -> AccountScopeSnapshot {
    AccountScopeSnapshot {
        user_id: user.to_owned(),
        user_hash: format!("hash-{user}"),
        user_root: root.to_path_buf(),
        ..Default::default()
    }
}

fn fixture() -> Fixture {
    let root = tempfile::tempdir().expect("root");
    let scope = Arc::new(AccountScope::new(snapshot(root.path(), FIRST_USER)));
    let service = PluginWorkspaceService::for_account_scope(scope.clone());
    let manifest = preview_worker_manifest(PREVIEW_PLUGIN_ID, ISOLATION);
    let package_root = root.path().join(PACKAGE_DIR);
    let binding = Arc::new(PreviewBinding::new(
        manifest.clone(),
        package_root.clone(),
        root.path().to_path_buf(),
        service.preview_data_root(),
    ));
    let session = service
        .open_preview(&manifest, package_root, binding.clone(), PLUGIN_UI_PORT)
        .expect("preview session");
    Fixture {
        root,
        scope,
        service,
        binding,
        instance_id: session.instance_id,
        opened_expires_at: session.expires_at,
    }
}

impl Fixture {
    /// 在 `now` 时刻从预览界面调一次（`ui.workspace`），返回判定后的到期时间。
    fn use_at(&self, now: i64) -> Result<i64, PluginWorkspaceError> {
        self.service
            .preview_use_at(&self.instance_id, PREVIEW_SURFACE_CAPABILITY, now)
    }

    fn expired_at(&self, now: i64) -> bool {
        matches!(self.use_at(now), Err(PluginWorkspaceError::SessionExpired))
    }

    fn binding_live_at(&self, now: i64) -> bool {
        self.service
            .preview_binding_for_instance_at(&self.instance_id, now)
            .is_some()
    }
}

#[test]
fn a_call_in_the_second_half_of_the_ttl_renews_the_session() {
    let fixture = fixture();
    let opened_at = fixture.opened_expires_at - SESSION_TTL_SECS;
    let untouched = fixture.use_at(opened_at).expect("early call");
    assert_eq!(untouched, fixture.opened_expires_at);
    let late = fixture.opened_expires_at - 1;
    let renewed = fixture.use_at(late).expect("late call");
    assert_eq!(renewed, late + SESSION_TTL_SECS);
    let past_the_old_expiry = fixture.opened_expires_at + 1;
    assert!(fixture.use_at(past_the_old_expiry).is_ok());
    assert!(fixture.binding_live_at(past_the_old_expiry));
}

#[test]
fn a_revoked_binding_expires_even_after_renewal() {
    let fixture = fixture();
    let late = fixture.opened_expires_at - 1;
    fixture.use_at(late).expect("renewed");
    fixture.binding.revoke();
    assert!(fixture.expired_at(late));
    assert!(!fixture.binding_live_at(late));
}

#[test]
fn switching_accounts_expires_a_renewed_session() {
    let fixture = fixture();
    let late = fixture.opened_expires_at - 1;
    fixture.use_at(late).expect("renewed");
    fixture
        .scope
        .replace(snapshot(fixture.root.path(), SECOND_USER));
    assert!(fixture.expired_at(late));
    assert!(!fixture.binding_live_at(late));
}

#[test]
fn renewal_never_reaches_past_the_absolute_cap() {
    let fixture = fixture();
    let deadline = fixture.binding.deadline();
    let opened_at = fixture.opened_expires_at - SESSION_TTL_SECS;
    let drift = opened_at + PREVIEW_MAX_LIFETIME_SECS - deadline;
    assert!((0..=CLOCK_SLACK_SECS).contains(&drift));
    let mut now = fixture.opened_expires_at - 1;
    loop {
        let expires_at = fixture.use_at(now).expect("within the cap");
        assert!(expires_at <= deadline);
        if expires_at == deadline {
            break;
        }
        now = expires_at - 1;
    }
    assert!(fixture.binding_live_at(deadline - 1));
    assert!(fixture.expired_at(deadline));
    assert!(!fixture.binding_live_at(deadline));
    assert!(fixture.expired_at(deadline + SESSION_TTL_SECS));
}
