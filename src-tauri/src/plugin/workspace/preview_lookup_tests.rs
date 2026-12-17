//! 预览登记的只读查询（`preview_lookup.rs`）：有效预览查得到同一份登记；登记作废、
//! 没有预览、实例 id 不属于预览时都查不到。夹具来自父模块 `preview_storage_tests.rs`。

use super::*;

const UNKNOWN_INSTANCE_ID: &str = "not-a-preview-instance";
const OTHER_USER_HASH: &str = "other-account";

impl Fixture {
    fn tamper_session(&self, edit: impl Fn(&mut SessionRecord)) {
        let mut sessions = self.service.sessions.write().expect("sessions");
        for record in sessions.values_mut() {
            edit(record);
        }
    }

    fn lookup(&self) -> Option<Arc<PreviewBinding>> {
        self.service.preview_binding_for_instance(&self.instance_id)
    }
}

#[test]
fn live_preview_returns_its_own_binding() {
    let fixture = fixture();
    let by_instance = fixture.lookup().expect("binding by instance");
    let current = fixture
        .service
        .current_preview_binding()
        .expect("current binding");
    assert!(Arc::ptr_eq(&by_instance, &fixture.binding));
    assert!(Arc::ptr_eq(&current, &fixture.binding));
}

#[test]
fn revoked_binding_is_not_returned() {
    let fixture = fixture();
    fixture.binding.revoke();
    assert!(fixture.lookup().is_none());
    assert!(fixture.service.current_preview_binding().is_none());
}

#[test]
fn nothing_is_returned_without_a_preview() {
    let empty_root = tempfile::tempdir().expect("root");
    let empty = PluginWorkspaceService::new(
        empty_root.path().join("plugin"),
        empty_root.path().join("plugindata"),
        empty_root.path().to_path_buf(),
    );
    assert!(empty.current_preview_binding().is_none());
    assert!(empty
        .preview_binding_for_instance(UNKNOWN_INSTANCE_ID)
        .is_none());

    let closed = fixture();
    closed.service.close(&closed.instance_id);
    assert!(closed.lookup().is_none());
    assert!(closed.service.current_preview_binding().is_none());
}

#[test]
fn instance_that_is_not_a_preview_is_not_returned() {
    let real_id = fixture();
    assert!(real_id
        .service
        .preview_binding_for_instance(UNKNOWN_INSTANCE_ID)
        .is_none());
    real_id.tamper_session(|record| record.plugin_id = REAL_PLUGIN_ID.to_owned());
    assert!(real_id.lookup().is_none());
    assert!(real_id.service.current_preview_binding().is_none());

    let plain = fixture();
    plain.tamper_session(|record| record.preview_source = None);
    assert!(plain.lookup().is_none());
    assert!(plain.service.current_preview_binding().is_none());
}

#[test]
fn expired_or_foreign_account_preview_is_not_returned() {
    let expired = fixture();
    expired.tamper_session(|record| record.expires_at = 0);
    assert!(expired.lookup().is_none());

    let foreign = fixture();
    foreign.tamper_session(|record| record.scope_user_hash = OTHER_USER_HASH.to_owned());
    assert!(foreign.lookup().is_none());
    assert!(foreign.service.current_preview_binding().is_none());
}
